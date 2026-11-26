"""Tests for registration of workspace paths without changing workspace files."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.settings import load_settings


class WorkspaceListTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.settings = self.root / "settings.json"
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        (self.workspace / "keep.txt").write_text("keep", encoding="utf-8")
        self.patcher = patch("backend.app.bridge.SETTINGS_PATH", self.settings)
        self.patcher.start()
        self.bridge = Bridge()

    def tearDown(self) -> None:
        self.bridge._close()
        self.patcher.stop()
        self.temp.cleanup()

    def test_add_remove_and_duplicate(self) -> None:
        root = str(self.workspace.resolve())
        self.assertEqual(self.bridge.add_workspace(root), [root])
        with self.assertRaises(ValueError):
            self.bridge.add_workspace(root)
        self.assertEqual(self.bridge.remove_workspace(root), [])
        self.assertTrue((self.workspace / "keep.txt").is_file())

    def test_relocate_and_reject_duplicates(self) -> None:
        other = self.root / "other"
        other.mkdir()
        old = str(self.workspace.resolve())
        new = str(other.resolve())
        self.bridge.add_workspace(old)
        self.assertEqual(self.bridge.relocate_workspace(old, new), [new])
        self.bridge.add_workspace(old)
        with self.assertRaises(ValueError):
            self.bridge.relocate_workspace(old, new)
        self.assertEqual(load_settings(self.settings)["workspaces"], [new, old])

    def test_invalid_directory_does_not_change_list(self) -> None:
        self.bridge.add_workspace(str(self.workspace))
        with self.assertRaises(FileNotFoundError):
            self.bridge.add_workspace(str(self.root / "missing"))
        self.assertEqual(len(load_settings(self.settings)["workspaces"]), 1)

    def test_active_workspace_relocate_blocked_while_open_but_remove_keeps_session(self) -> None:
        other = self.root / "other"
        other.mkdir()
        root = str(self.workspace.resolve())
        other_resolved = str(other.resolve())
        self.bridge.add_workspace(root)
        snap = self.bridge.open_workspace(root)
        with self.assertRaisesRegex(ValueError, "Close or switch"):
            self.bridge.relocate_workspace(root, other_resolved)
        self.assertEqual(self.bridge.remove_workspace(root), [])
        self.bridge.add_workspace(root)
        self.bridge.close_workspace(snap["workspace_id"])
        self.assertEqual(self.bridge.relocate_workspace(root, other_resolved), [other_resolved])
        self.assertEqual(self.bridge.remove_workspace(other_resolved), [])


if __name__ == "__main__":
    unittest.main()
