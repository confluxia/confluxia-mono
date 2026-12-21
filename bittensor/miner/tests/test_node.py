import subprocess
import unittest
from unittest.mock import patch

from confluxia_cli.api import Error
from confluxia_cli.pools import require_node


class TestNodeVersion(unittest.TestCase):
    def check(self, version):
        done = subprocess.CompletedProcess([], 0, stdout=version + "\n")
        with patch("confluxia_cli.pools.subprocess.run", return_value=done):
            require_node()

    def test_supported(self):
        for version in ("v22.13.0", "v24.1.0", "v26.15.0"):
            self.check(version)

    def test_too_old_or_missing(self):
        for version in ("v18.20.0", "v22.12.0"):
            with self.assertRaisesRegex(Error, f"22.13 or newer.*{version}"):
                self.check(version)
        with patch("confluxia_cli.pools.subprocess.run", side_effect=FileNotFoundError):
            with self.assertRaisesRegex(Error, "not found on PATH"):
                require_node()
