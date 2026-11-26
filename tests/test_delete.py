"""Tests for workspace file and folder deletion."""

import builtins
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from backend.app.bridge import Bridge
from backend.app.workspace import load_workspace_settings, save_workspace_settings
from backend.services.filesystem import _send_to_recycle_bin


class DeleteEntryTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "ws"
        self.root.mkdir()
        self.bridge = Bridge()
        snap = self.bridge.open_workspace(str(self.root))
        self.workspace_id = snap["workspace_id"]

    def tearDown(self) -> None:
        self.bridge._close()
        self._tmp.cleanup()

    def test_recycle_bin_uses_safe_helper_without_fallback(self) -> None:
        note = self.root / "note.md"
        note.write_text("# Hello\n", encoding="utf-8")

        def fake_trash(target: Path) -> None:
            target.unlink()

        with mock.patch("backend.services.filesystem._send_to_recycle_bin", side_effect=fake_trash) as patched:
            result = self.bridge.delete_entry(self.workspace_id, "note.md", "recycle_bin")

        self.assertEqual(result, {"path": "note.md", "is_directory": False, "mode": "recycle_bin", "warning": None})
        self.assertFalse(note.exists())
        patched.assert_called_once_with(note.resolve())

    def test_recycle_bin_failure_does_not_permanently_delete(self) -> None:
        note = self.root / "keep.md"
        note.write_text("# Keep\n", encoding="utf-8")

        with mock.patch("backend.services.filesystem._send_to_recycle_bin", side_effect=OSError("Recycle bin unavailable")):
            with self.assertRaises(OSError):
                self.bridge.delete_entry(self.workspace_id, "keep.md", "recycle_bin")

        self.assertTrue(note.exists())

    def test_mode_mismatch_stops_without_deleting(self) -> None:
        note = self.root / "safe.md"
        note.write_text("# Safe\n", encoding="utf-8")
        self.bridge.set_deletion_mode(self.workspace_id, "permanent")

        with self.assertRaisesRegex(ValueError, "Deletion mode changed"):
            self.bridge.delete_entry(self.workspace_id, "safe.md", "recycle_bin")

        self.assertTrue(note.exists())

    @unittest.skipUnless(sys.platform == "win32", "Windows recycle bin backend guard test")
    def test_windows_recycle_bin_refuses_without_modern_backend(self) -> None:
        note = self.root / "no_legacy.md"
        note.write_text("# Keep\n", encoding="utf-8")
        real_import = builtins.__import__

        def block_modern(name: str, *args: object, **kwargs: object) -> object:
            if name == "send2trash.win.modern":
                raise ImportError("pywin32 missing")
            return real_import(name, *args, **kwargs)

        with mock.patch.dict(sys.modules, {"send2trash.win.modern": None}):
            with mock.patch("builtins.__import__", side_effect=block_modern):
                with self.assertRaisesRegex(RuntimeError, "pywin32"):
                    _send_to_recycle_bin(note)

        self.assertTrue(note.exists())

    def test_permanent_delete_removes_readonly_nested_folder(self) -> None:
        self.bridge.set_deletion_mode(self.workspace_id, "permanent")
        folder = self.root / "archive"
        nested = folder / "sub"
        nested.mkdir(parents=True)
        readonly_file = nested / "locked.txt"
        readonly_file.write_text("data", encoding="utf-8")
        os.chmod(readonly_file, stat.S_IREAD)

        result = self.bridge.delete_entry(self.workspace_id, "archive", "permanent")

        self.assertEqual(result["is_directory"], True)
        self.assertEqual(result["mode"], "permanent")
        self.assertIsNone(result["warning"])
        self.assertFalse(folder.exists())

    def test_protected_paths_cannot_be_deleted(self) -> None:
        self.bridge.set_deletion_mode(self.workspace_id, "permanent")
        for bad in ("", ".", ".acornwiki", ".ACORNWIKI", ".acornwiki/settings.json", "../outside"):
            with self.subTest(path=bad):
                with self.assertRaises(ValueError):
                    self.bridge.delete_entry(self.workspace_id, bad, "permanent")
        self.assertTrue((self.root / ".acornwiki" / "settings.json").exists())

    def test_unsupported_custom_folder_mode_stops_delete(self) -> None:
        note = self.root / "note.md"
        note.write_text("# Safe\n", encoding="utf-8")
        settings = load_workspace_settings(self.root)
        settings["deletion_mode"] = "custom_folder"
        settings["trash_bin_folder"] = ".trash"
        save_workspace_settings(self.root, settings)

        with self.assertRaisesRegex(ValueError, "Unsupported deletion mode"):
            self.bridge.delete_entry(self.workspace_id, "note.md", "recycle_bin")
        self.assertTrue(note.exists())

    def test_deleting_new_notes_folder_resets_setting(self) -> None:
        folder = self.root / "inbox"
        folder.mkdir()
        self.bridge.set_new_items_folder(self.workspace_id, "inbox")
        self.bridge.set_deletion_mode(self.workspace_id, "permanent")

        result = self.bridge.delete_entry(self.workspace_id, "inbox", "permanent")

        self.assertIsNone(result["warning"])
        self.assertFalse(folder.exists())
        self.assertEqual(load_workspace_settings(self.root)["new_notes_folder"], ".")

    def test_new_notes_folder_reset_failure_returns_partial_warning(self) -> None:
        folder = self.root / "inbox"
        folder.mkdir()
        self.bridge.set_new_items_folder(self.workspace_id, "inbox")
        self.bridge.set_deletion_mode(self.workspace_id, "permanent")

        with mock.patch("backend.app.bridge.save_workspace_settings", side_effect=OSError("disk full")):
            result = self.bridge.delete_entry(self.workspace_id, "inbox", "permanent")

        self.assertFalse(folder.exists())
        self.assertIsNotNone(result["warning"])
        self.assertIn("default new notes folder", result["warning"] or "")

    @unittest.skipUnless(os.name == "nt", "Windows junction test")
    def test_permanent_delete_removes_junction_without_touching_target(self) -> None:
        self.bridge.set_deletion_mode(self.workspace_id, "permanent")
        outside = Path(self._tmp.name) / "outside_target"
        outside.mkdir()
        precious = outside / "precious.md"
        precious.write_text("do not delete", encoding="utf-8")

        junction = self.root / "linked_dir"
        subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(junction), str(outside)],
            check=True,
            capture_output=True,
        )

        result = self.bridge.delete_entry(self.workspace_id, "linked_dir", "permanent")

        self.assertEqual(result["is_directory"], True)
        self.assertFalse(junction.exists())
        self.assertTrue(precious.exists())


if __name__ == "__main__":
    unittest.main()
