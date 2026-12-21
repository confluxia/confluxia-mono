import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CODE = "from confluxia_validator.__main__ import parser; a = parser().parse_args([]); print(a.wallet, a.hotkey)"


class TestKeyNames(unittest.TestCase):
    def parse(self, dotenv="", **env):
        with tempfile.TemporaryDirectory() as cwd:
            Path(cwd, ".env").write_text(dotenv)
            return subprocess.run([sys.executable, "-c", CODE], cwd=cwd, text=True, capture_output=True,
                                  env={"PATH": os.environ["PATH"], "HOME": cwd, "PYTHONPATH": str(ROOT), **env})

    def test_defaults_and_overrides(self):
        self.assertEqual(self.parse().stdout, "validator default\n")
        dotenv = "CONFLUXIA_WALLET=cold\nCONFLUXIA_HOTKEY=hot # mine\n"
        self.assertEqual(self.parse(dotenv).stdout, "cold hot\n")
        self.assertEqual(self.parse(dotenv, CONFLUXIA_HOTKEY="other").stdout, "cold other\n")

    def test_rejects_paths(self):
        result = self.parse("CONFLUXIA_WALLET=../x")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Error: CONFLUXIA_WALLET", result.stderr)
