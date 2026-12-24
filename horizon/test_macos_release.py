"""Offline release gate tests. No account, keychain or submission required."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("release", Path(__file__).with_name("macos-release.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class GateTests(unittest.TestCase):
    def test_invalid_identity_selection(self):
        with patch.object(release, "run", return_value="0 valid identities found"):
            with self.assertRaises(SystemExit):
                release.identity()

    def test_unsigned_and_incomplete(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            main = root / "Contents/MacOS/Horizon Studio"
            main.parent.mkdir(parents=True)
            main.write_bytes(bytes.fromhex("cffaedfe"))
            valid = ["Authority=Developer ID Application: Test", "Timestamp=now",
                     "TeamIdentifier=TEST", "flags=0x10000(runtime)"]
            for missing in valid:
                with patch.object(release, "run", return_value="\n".join(v for v in valid if v != missing)):
                    with self.assertRaises(SystemExit):
                        release.verify(root, "TEST")

    def test_apple_rejection_and_resume(self):
        with tempfile.TemporaryDirectory() as folder:
            previous = Path.cwd()
            self.addCleanup(release.os.chdir, previous)
            release.os.chdir(folder)
            manifest = release.app / "Contents/Resources/app/package.json"
            manifest.parent.mkdir(parents=True)
            manifest.write_text('{"version":"test"}')
            def fake(*args):
                if args[0] == "codesign":
                    return "CDHash=sample"
                if "submit" in args:
                    return json.dumps({"id": "sample-id"})
                if "wait" in args:
                    return json.dumps({"status": "Invalid"})
                return ""
            with patch.object(release, "run", side_effect=fake) as calls:
                for _ in range(2):
                    with self.assertRaises(SystemExit):
                        release.notarize("TEST")
                self.assertEqual(1, sum("submit" in call.args for call in calls.call_args_list))
                self.assertFalse(any("staple" in call.args for call in calls.call_args_list))
                self.assertFalse(list(Path(".").glob("*.zip")))
            release.os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
