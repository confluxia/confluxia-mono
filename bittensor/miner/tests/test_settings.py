import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHOW = "from confluxia_cli.api import CHAIN, NETUID, NETWORK; print(CHAIN, NETUID, NETWORK)"


class TestSettings(unittest.TestCase):
    def load(self, dotenv="", **env):
        with tempfile.TemporaryDirectory() as cwd:
            Path(cwd, ".env").write_text(dotenv)
            return subprocess.run([sys.executable, "-c", SHOW], cwd=cwd, text=True, capture_output=True,
                                  env={"PATH": os.environ["PATH"], "HOME": cwd, "PYTHONPATH": str(ROOT), **env})

    def test_sources(self):
        mainnet = "# comment\nCONFLUXIA_CHAIN_ID=964\nCONFLUXIA_NETUID=42 # subnet\n"
        self.assertEqual(self.load().stdout, "945 727 test\n")
        self.assertEqual(self.load(mainnet).stdout, "964 42 finney\n")
        self.assertEqual(self.load(mainnet, CONFLUXIA_NETUID="7").stdout, "964 7 finney\n")

    def test_invalid(self):
        for dotenv in ("CONFLUXIA_NETUID=0", "CONFLUXIA_NETUID=65536", "CONFLUXIA_NETUID=x", "CONFLUXIA_CHAIN_ID=1"):
            result = self.load(dotenv)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Error: CONFLUXIA_", result.stderr)


class TestKeyNames(unittest.TestCase):
    def parse(self, dotenv="", **env):
        code = ("from confluxia_cli import parser; a = parser().parse_args(['link', '--evm', '0x1']); "
                "print(a.wallet, a.hotkey)")
        with tempfile.TemporaryDirectory() as cwd:
            Path(cwd, ".env").write_text(dotenv)
            return subprocess.run([sys.executable, "-c", code], cwd=cwd, text=True, capture_output=True,
                                  env={"PATH": os.environ["PATH"], "HOME": cwd, "PYTHONPATH": str(ROOT), **env})

    def test_defaults_and_overrides(self):
        self.assertEqual(self.parse().stdout, "miner default\n")
        dotenv = "CONFLUXIA_WALLET=cold\nCONFLUXIA_HOTKEY=hot # mine\n"
        self.assertEqual(self.parse(dotenv).stdout, "cold hot\n")
        self.assertEqual(self.parse(dotenv, CONFLUXIA_HOTKEY="other").stdout, "cold other\n")

    def test_rejects_paths(self):
        result = self.parse("CONFLUXIA_WALLET=../x")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Error: CONFLUXIA_WALLET", result.stderr)
