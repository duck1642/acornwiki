"""Read workspace directories and manage the cached file tree."""

import ntpath
import os
import shutil
import stat
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, TypedDict
from uuid import uuid4

from send2trash import send2trash
from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer


def _send_to_recycle_bin(target: Path) -> None:
    """Send a path to the OS recycle bin without falling back to legacy Windows APIs."""
    if sys.platform == "win32":
        try:
            from send2trash.win.modern import send2trash as win_modern_send2trash
        except ImportError as error:
            raise RuntimeError(
                "Safe Windows Recycle Bin requires pywin32."
            ) from error
        win_modern_send2trash(str(target))
        return
    send2trash(str(target))


class FileTreeItem(TypedDict):
    name: str
    is_directory: bool
    modified_time: float | None
    created_time: float | None


def scan_dir(folder: Path, include_date_metadata: bool = False) -> list[FileTreeItem]:
    """Read one directory without recursively scanning its children."""
    # Read metadata only for date sorting: stat calls can add substantial I/O in large directories. Children are scanned separately when opened.
    items = []
    with os.scandir(folder) as entries:
        for entry in entries:
            stat = entry.stat(follow_symlinks=False) if include_date_metadata else None
            created = getattr(stat, "st_birthtime", None) if stat else None
            if stat and created is None and os.name == "nt":
                created = stat.st_ctime
            items.append({
                "name": entry.name,
                "is_directory": entry.is_dir(follow_symlinks=False),
                "modified_time": stat.st_mtime if stat else None,
                "created_time": created,
            })
    return items


def sort_items(items: list[FileTreeItem], sort_mode: str) -> list[FileTreeItem]:
    if sort_mode in ("alphabetic", "alphabetic_desc"):
        # Sort names first, then group directories without reversing their group order.
        by_name = sorted(
            items,
            key=lambda item: item["name"].casefold(),
            reverse=sort_mode == "alphabetic_desc",
        )
        return sorted(by_name, key=lambda item: not item["is_directory"])
    if sort_mode in ("modified", "modified_asc", "created", "created_asc"):
        key = "created_time" if sort_mode.startswith("created") else "modified_time"
        by_date = sorted(
            items,
            key=lambda item: item.get(key) or 0,
            reverse=not sort_mode.endswith("_asc"),
        )
        return sorted(by_date, key=lambda item: not item["is_directory"])
    raise ValueError(f"Unknown sort mode: {sort_mode}")


OPEN_DELAY = 0.2
CLOSED_DELAY = 5.0
SCAN_WORKERS = 2


class DirectorySnapshot(TypedDict):
    workspace_id: str
    path: str
    items: list[FileTreeItem] | None
    loading: bool
    stale: bool
    error: str | None


class TreeSnapshot(TypedDict):
    workspace_id: str
    revision: int
    directories: list[DirectorySnapshot]
    watcher_error: str | None


@dataclass
class Directory:
    # A cached list stays available while stale or loading. version tracks invalidations so an in-flight scan cannot overwrite newer changes.
    items: list[FileTreeItem] | None = None
    stale: bool = True
    visible: bool = False
    loading: bool = False
    version: int = 0
    deadline: float | None = None
    error: str | None = None
    has_date_metadata: bool = False


class ChangeHandler(FileSystemEventHandler):
    def __init__(self, tree: "FileTree") -> None:
        self.tree = tree

    def on_any_event(self, event: FileSystemEvent) -> None:
        if event.event_type in ("opened", "closed", "closed_no_write"):
            return
        # Overflow support differs between watchdog releases and platforms.
        if "overflow" in event.event_type or "lost" in event.event_type:
            self.tree.invalidate_all("File watcher lost events; refresh required")
            return
        # Notify the note separately so content edits do not fetch the whole tree.
        if not event.is_directory:
            for path in (event.src_path, event.dest_path):
                if path:
                    self.tree._note_changed(Path(os.fsdecode(path)))
        if event.event_type == "modified" and not event.is_directory:
            if not self.tree.uses_modified_sort():
                return
        for path in (event.src_path, event.dest_path):
            if path:
                self.tree.path_changed(
                    Path(os.fsdecode(path)),
                    invalidate_descendants=event.event_type in ("moved", "deleted"),
                )


class FileTree:
    """Own a workspace cache and serialize updates from watcher and scans."""

    def __init__(
        self,
        root: Path,
        notify: Callable[[], None],
        notify_note: Callable[[Path], None] | None = None,
    ) -> None:
        self.root = root.resolve(strict=True)
        if not self.root.is_dir():
            raise NotADirectoryError(str(root))
        self.workspace_id = uuid4().hex
        self._notify = notify
        self._note_changed: Callable[[Path], None] = notify_note or (lambda _path: None)
        self._condition = threading.Condition(threading.RLock())
        self._directories: dict[str, Directory] = {}
        self._revision = 0
        self._sort_mode = "alphabetic"
        self._closed = False
        self._watcher_error: str | None = None
        self._observer = Observer()
        self._workers: list[threading.Thread] = []
        try:
            self._observer.schedule(ChangeHandler(self), str(self.root), recursive=True)
            self._observer.start()
        except OSError as error:
            self._watcher_error = str(error)
        for index in range(SCAN_WORKERS):
            worker = threading.Thread(
                target=self._work, name=f"file-tree-{index}", daemon=True
            )
            worker.start()
            self._workers.append(worker)

    def _path(self, relative: str) -> tuple[str, Path]:
        if not isinstance(relative, str):
            raise TypeError("Directory path must be a string")
        path = Path(relative)
        if path.anchor or ".." in path.parts:
            raise ValueError("Directory must stay inside the workspace")
        # Resolving also catches symlinks that lead outside the workspace.
        resolved = (self.root / path).resolve()
        try:
            resolved.relative_to(self.root)
        except ValueError as error:
            raise ValueError("Directory must stay inside the workspace") from error
        return path.as_posix() if path.parts else "", resolved

    @staticmethod
    def _validate_name(name: str) -> None:
        if not isinstance(name, str) or not name or name in (".", ".."):
            raise ValueError("A file or folder name is required")
        if (
            any(char in name for char in '/\\<>:"|?*')
            or any(ord(char) < 32 for char in name)
            or name.endswith((" ", "."))
            or ntpath.isreserved(name)
        ):
            raise ValueError("Invalid file or folder name")

    def create_entry(self, directory: str, name: str, is_directory: bool) -> str:
        """Create one child without replacing an existing file or directory."""
        self._validate_name(name)
        if not isinstance(is_directory, bool):
            raise TypeError("is_directory must be a boolean")
        key, parent = self._path(directory)
        target = parent / name
        # Exclusive creation makes an existing name an error instead of overwriting it.
        if is_directory:
            target.mkdir()
        else:
            with target.open("x", encoding="utf-8"):
                pass
        self.refresh(key)
        return f"{key}/{name}" if key else name

    def validate_move_entry(
        self, source: str, destination: str
    ) -> tuple[Path, Path, bool]:
        """Check the paths and return the Windows rename operands."""
        if os.name != "nt":
            raise NotImplementedError("Safe moves are currently supported on Windows")
        # Check the entry and every parent without following links or junctions.
        for key in (source, destination):
            if not isinstance(key, str) or not key or Path(key).as_posix() != key:
                raise ValueError("Expected a canonical workspace-relative move path")
            current = self.root
            for part in key.split("/"):
                self._validate_name(part)
                current = current / part
                if current.is_symlink() or current.is_junction():
                    raise ValueError("Cannot move through a link or junction")
        _, source_path = self._path(source)
        _, destination_parent = self._path(Path(destination).parent.as_posix())
        if not source_path.exists():
            raise FileNotFoundError(f"Move source does not exist: {source}")
        if not destination_parent.is_dir():
            raise NotADirectoryError(f"Destination folder is unavailable: {destination}")
        destination_path = destination_parent / Path(destination).name
        is_directory = source_path.is_dir()
        if destination_path != source_path:
            if is_directory and destination_path.is_relative_to(source_path):
                raise ValueError("A folder cannot be moved inside itself")
            if destination_path.exists():
                raise FileExistsError(f"The destination already exists: {destination}")
        return source_path, destination_path, is_directory

    def move_entry(self, source: str, destination: str) -> str:
        """Move an entry without replacing an existing destination on Windows."""
        source_path, destination_path, is_directory = self.validate_move_entry(
            source, destination
        )
        if source == destination:
            return destination
        # The Windows rename also fails if another process creates the destination.
        source_path.rename(destination_path)
        if is_directory:
            with self._condition:
                # Drop old cache entries so in-flight scans cannot repopulate them.
                prefix = os.path.normcase(source).replace("\\", "/")
                for key in list(self._directories):
                    normalized = os.path.normcase(key).replace("\\", "/")
                    if normalized == prefix or normalized.startswith(prefix + "/"):
                        del self._directories[key]
                self._changed()
            self._signal()
        self.path_changed(source_path, invalidate_descendants=True)
        self.path_changed(destination_path, invalidate_descendants=True)
        return destination

    @staticmethod
    def _remove_readonly(func: Callable[[str], object], path: str, exc: BaseException) -> None:
        if not isinstance(exc, PermissionError):
            raise exc
        os.chmod(path, stat.S_IWRITE)
        func(path)

    def _drop_cached_subtree(self, relative: str) -> None:
        with self._condition:
            prefix = os.path.normcase(relative).replace("\\", "/")
            for key in list(self._directories):
                normalized = os.path.normcase(key).replace("\\", "/")
                if normalized == prefix or normalized.startswith(prefix + "/"):
                    del self._directories[key]
            self._changed()
        self._signal()

    def delete_entry(self, relative: str, mode: str) -> bool:
        """Delete a file, folder, symlink, or junction inside the workspace."""
        if mode not in ("recycle_bin", "permanent"):
            raise ValueError("Unsupported deletion mode")
        if not isinstance(relative, str) or not relative or Path(relative).as_posix() != relative:
            raise ValueError("Expected a canonical workspace-relative delete path")
        parts = relative.split("/")
        for part in parts:
            self._validate_name(part)
        if parts[0].casefold() == ".acornwiki":
            raise ValueError("Workspace settings folder cannot be deleted")

        current = self.root
        for part in parts[:-1]:
            current = current / part
            if current.is_symlink() or current.is_junction():
                raise ValueError("Cannot delete through a link or junction")
        parent_resolved = current.resolve()
        if not parent_resolved.is_relative_to(self.root):
            raise ValueError("Target must stay inside the workspace")

        target = current / parts[-1]
        is_link = target.is_symlink() or target.is_junction()
        if not is_link and not target.exists():
            raise FileNotFoundError(f"Delete target does not exist: {relative}")
        is_dir_like = target.is_dir()
        is_directory = (not is_link) and is_dir_like

        try:
            if is_link:
                if mode == "recycle_bin":
                    _send_to_recycle_bin(target)
                elif os.name == "nt" and target.is_junction():
                    os.rmdir(target)
                else:
                    try:
                        target.unlink()
                    except PermissionError:
                        if os.name == "nt" and target.is_dir():
                            os.rmdir(target)
                        else:
                            raise
            elif mode == "recycle_bin":
                _send_to_recycle_bin(target)
            elif is_directory:
                shutil.rmtree(target, onexc=self._remove_readonly)
            else:
                try:
                    target.unlink()
                except PermissionError:
                    os.chmod(target, stat.S_IWRITE)
                    target.unlink()
        except Exception:
            # Refresh in case a permanent folder delete partially removed files before failing.
            self.path_changed(target, invalidate_descendants=True)
            raise

        if is_dir_like:
            self._drop_cached_subtree(relative)
        self.path_changed(target, invalidate_descendants=True)
        return is_dir_like

    def _changed(self) -> None:
        self._revision += 1
        self._condition.notify_all()

    def _signal(self) -> None:
        try:
            self._notify()
        except Exception:
            # A notification is only a wake-up; snapshots remain authoritative.
            pass

    def uses_modified_sort(self) -> bool:
        with self._condition:
            return self._sort_mode in ("modified", "modified_asc")

    def set_sort(self, sort_mode: str) -> None:
        if sort_mode not in ("alphabetic", "alphabetic_desc", "modified", "modified_asc", "created", "created_asc"):
            raise ValueError(f"Unknown sort mode: {sort_mode}")
        with self._condition:
            self._sort_mode = sort_mode
            for directory in self._directories.values():
                if sort_mode in ("modified", "modified_asc", "created", "created_asc") and not directory.has_date_metadata:
                    directory.stale = True
                    directory.version += 1
                    directory.deadline = (
                        time.monotonic()
                        if directory.visible
                        else time.monotonic() + CLOSED_DELAY
                    )
            self._changed()
        self._signal()

    def set_visible(self, relative: str, visible: bool) -> None:
        key, _ = self._path(relative)
        if not isinstance(visible, bool):
            raise TypeError("visible must be a boolean")
        with self._condition:
            directory = self._directories.get(key)
            if directory is None:
                if not visible:
                    return
                directory = self._directories[key] = Directory()
            directory.visible = visible
            if visible and directory.stale and not directory.loading:
                directory.error = None
                directory.deadline = time.monotonic()
            self._changed()
        self._signal()

    def refresh(self, relative: str | None = None) -> None:
        key = self._path(relative)[0] if relative is not None else None
        with self._condition:
            targets = (
                self._directories.items()
                if key is None
                else [(key, self._directories.setdefault(key, Directory()))]
            )
            for _, directory in targets:
                directory.stale = True
                directory.error = None
                directory.version += 1
                directory.deadline = (
                    time.monotonic()
                    if directory.visible
                    else time.monotonic() + CLOSED_DELAY
                )
            self._changed()
        self._signal()

    def invalidate_all(self, error: str) -> None:
        with self._condition:
            self._watcher_error = error
        self.refresh()

    def path_changed(self, path: Path, invalidate_descendants: bool = False) -> None:
        try:
            relative = path.relative_to(self.root)
        except ValueError:
            return
        parent = relative.parent.as_posix()
        key = "" if parent == "." else parent
        with self._condition:
            if self._closed:
                return
            changed_path = relative.as_posix()
            # Only cached directories need work. A moved or deleted folder can also invalidate cached lists anywhere beneath its old path.
            targets = [key]
            if invalidate_descendants:
                targets.extend(
                    name
                    for name in self._directories
                    if name == changed_path or name.startswith(changed_path + "/")
                )
            changed = False
            status_changed = False
            for name in set(targets):
                directory = self._directories.get(name)
                if directory is None:
                    continue
                changed = True
                status_changed = (
                    status_changed or not directory.stale or directory.error is not None
                )
                directory.version += 1
                directory.stale = True
                directory.error = None
                deadline = time.monotonic() + (
                    OPEN_DELAY if directory.visible else CLOSED_DELAY
                )
                # Keep the earliest deadline: a stream of events cannot postpone refresh indefinitely. Visible folders wait less.
                directory.deadline = (
                    min(directory.deadline, deadline)
                    if directory.deadline is not None
                    else deadline
                )
            if not changed:
                return
            if status_changed:
                self._changed()
            else:
                self._condition.notify_all()
        if status_changed:
            self._signal()

    def snapshot(self) -> TreeSnapshot:
        # Snapshots contain all loaded directories, sorted on each request. This keeps the cache independent of sort order, at the cost of repeated sorting and larger bridge payloads as the tree grows.
        with self._condition:
            directories: list[DirectorySnapshot] = []
            for path, directory in self._directories.items():
                items = directory.items
                if items is not None:
                    items = sort_items(items, self._sort_mode)
                directories.append(
                    {
                        "workspace_id": self.workspace_id,
                        "path": path,
                        "items": items,
                        "loading": directory.loading or directory.deadline is not None,
                        "stale": directory.stale,
                        "error": directory.error,
                    }
                )
            return {
                "workspace_id": self.workspace_id,
                "revision": self._revision,
                "directories": directories,
                "watcher_error": self._watcher_error,
            }

    def _work(self) -> None:
        # Workers claim one directory under the condition lock, then scan without holding it so watcher events and other calls can proceed.
        while True:
            with self._condition:
                while True:
                    if self._closed:
                        return
                    now = time.monotonic()
                    ready = [
                        (key, directory)
                        for key, directory in self._directories.items()
                        if directory.deadline is not None
                        and directory.deadline <= now
                        and not directory.loading
                    ]
                    if ready:
                        # Among scans whose deadlines have passed, prefer visible directories and then the earliest deadline.
                        key, directory = min(
                            ready,
                            key=lambda pair: (
                                not pair[1].visible,
                                pair[1].deadline or 0,
                            ),
                        )
                        directory.deadline = None
                        directory.loading = True
                        version = directory.version
                        include_date_metadata = self._sort_mode in ("modified", "modified_asc", "created", "created_asc")
                        self._changed()
                        break
                    deadlines = [
                        d.deadline
                        for d in self._directories.values()
                        if d.deadline is not None and not d.loading
                    ]
                    timeout = max(0, min(deadlines) - now) if deadlines else 1.0
                    self._condition.wait(min(timeout, 1.0))
                    if (
                        self._observer.ident is not None
                        and (
                            not self._observer.is_alive()
                            or any(
                                not emitter.is_alive()
                                for emitter in self._observer.emitters
                            )
                        )
                        and self._watcher_error is None
                    ):
                        self._watcher_error = "File watcher stopped unexpectedly"
                        for d in self._directories.values():
                            d.stale = True
                            d.version += 1
                        self._changed()
                        self._signal()
            self._signal()
            try:
                _, path = self._path(key)
                items = scan_dir(path, include_date_metadata)
                error = None
            except (OSError, ValueError) as exc:
                items = None
                error = str(exc)
            with self._condition:
                if self._closed:
                    return
                if self._directories.get(key) is not directory:
                    continue
                directory.loading = False
                # A change during the scan, or a switch to date sorting, makes its result unreliable. Schedule another scan instead.
                if version != directory.version or (
                    self._sort_mode in ("modified", "modified_asc", "created", "created_asc") and not include_date_metadata
                ):
                    directory.deadline = time.monotonic() + OPEN_DELAY
                elif error is not None:
                    directory.error = error
                    directory.stale = True
                else:
                    directory.items = items
                    directory.has_date_metadata = include_date_metadata
                    directory.stale = False
                    directory.error = None
                self._changed()
            self._signal()

    def close(self) -> None:
        with self._condition:
            self._closed = True
            self._condition.notify_all()
        if self._observer.ident is not None:
            self._observer.stop()
            self._observer.join(timeout=3)
        for worker in self._workers:
            worker.join(timeout=3)
