"""Real package-builder regression using a disposable synthetic checkout."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]


class PackageRuntimeIsolationTests(unittest.TestCase):
    def test_builds_exclude_runtime_files_and_keep_scaffolding(self):
        with tempfile.TemporaryDirectory(prefix="wc-build-isolation-") as tmp:
            work = Path(tmp)
            root = work / "source"
            out = work / "output"
            vendor = work / "vendor"
            def put(path, body="fixture"):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(body, encoding="utf-8")

            for name in ("build-packages.php", "sbom.php"):
                dest = root / "tools" / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / "tools" / name, dest)
            put(root / "composer.lock", '{"packages":[]}')
            put(root / "site/includes/bootstrap.php", "<?php define('WC_VERSION', '2.6.2');")
            put(vendor / "autoload.php", "<?php")
            put(vendor / "composer/installed.php", "<?php return [];")
            allowed = [
                "index.php", "config/.htaccess", "config/config.example.php",
                "storage/.htaccess", "storage/cache/.gitkeep",
                "upload/.htaccess", "upload/.gitkeep", "upload/.html",
                "modules/industries/.gitkeep", "modules/addons/.gitkeep",
            ]
            forbidden = [
                "config/config.php", "config/setup.token", "config/installed.lock",
                "storage/customer.sql", "storage/cache/private.ser",
                "upload/.htaccess.bak", "upload/.gitkeep.secret", "upload/.html.private",
                "upload/customer.png", "modules/industries/local/addon.json",
                "modules/addons/local/customer.txt", "CONFIG/private.txt",
            ]
            for name in allowed + forbidden:
                put(root / "site" / name)
            manifest = {"id": "fixture/demo", "type": "industry", "version": "1.0.0"}
            put(root / "examples/industry-demo/addon.json", json.dumps(manifest))
            put(root / "examples/industry-demo/src/Provider.php", "<?php")
            env = dict(os.environ, WC_BUILD_VENDOR_DIR=str(vendor))
            env.pop("WC_UPDATE_SIGN_KEY", None)
            result = subprocess.run(["php", str(root / "tools/build-packages.php"), str(out)],
                                    env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            for filename, prefix in [
                ("Website-Core-2.6.2-COMPLETE-UPLOAD.zip", ""),
                ("Website-Core-2.6.2-UPDATE.zip", ""),
                ("Website-Core-demo-2.6.2-REPAIR-UPLOAD.zip", ""),
                ("Website-Core-2.6.2-FULL-PROJECT.zip", "Website-Core/site/"),
            ]:
                with self.subTest(archive=filename), zipfile.ZipFile(out / filename) as z:
                    members = set(z.namelist())
                    for name in allowed:
                        self.assertIn(prefix + name, members)
                    for name in forbidden:
                        self.assertNotIn(prefix + name, members)
                    if "REPAIR-UPLOAD" in filename:
                        self.assertIn("modules/industries/industry-demo/addon.json", members)
                    elif not prefix:
                        self.assertNotIn("modules/industries/industry-demo/addon.json", members)


if __name__ == "__main__":
    unittest.main()
