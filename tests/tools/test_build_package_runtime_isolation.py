"""Real package-builder regression using a disposable synthetic checkout."""
from pathlib import Path
import hashlib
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

            for name in ("build-packages.php", "sbom.php", "build-web-installer.php",
                         "web-installer.php.stub"):
                dest = root / "tools" / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / "tools" / name, dest)
            signer = root / "site/core/Update/SignatureVerifier.php"
            signer.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / "site/core/Update/SignatureVerifier.php", signer)
            put(root / "site/assets/images/cajunwebpro-logo.png", "synthetic logo bytes")
            put(root / "composer.lock", '{"packages":[]}')
            put(root / "site/includes/bootstrap.php", "<?php define('WC_VERSION', '2.6.2');")
            put(vendor / "autoload.php", "<?php")
            put(vendor / "composer/installed.php", "<?php return [];")
            allowed = [
                "index.php", "install.php", "install/index.php",
                "core/Install/Installer.php", "core/Install/views/installer.php",
                "config/.htaccess", "config/config.example.php",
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
            env.pop("WC_BUNDLE_SIGN_KEY", None)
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


            # Exercise the real keyless and licensed builder branches against
            # the same deliberately contaminated synthetic site tree.
            bundle_out = work / "bundles"
            builder = str(root / "tools/build-packages.php")
            result = subprocess.run(["php", builder, "test-bundle", "demo", str(bundle_out)],
                                    env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            keygen = subprocess.run(
                ["php", "-r", 'require $argv[1]; echo json_encode(Core\\Update\\SignatureVerifier::generateKeypair());', str(signer)],
                capture_output=True, text=True)
            self.assertEqual(keygen.returncode, 0, keygen.stderr)
            keys = json.loads(keygen.stdout)
            license_key = "CI-SYNTHETIC-LICENSE-NOT-FOR-PRODUCTION"
            signed_env = dict(env, WC_BUNDLE_SIGN_KEY=keys["secret"])
            result = subprocess.run(["php", builder, "bundle", "demo", license_key, str(bundle_out)],
                                    env=signed_env, capture_output=True, text=True)
            self.assertNotIn(keys["secret"], result.stdout + result.stderr)
            self.assertNotIn(license_key, result.stdout + result.stderr)
            self.assertEqual(result.returncode, 0, result.stderr)

            for filename, prefix, licensed in [
                ("Website-Core-demo-2.6.2-TEST-BUNDLE.zip", "", False),
                ("Website-Core-demo-2.6.2-BUNDLE.zip", "site/", True),
            ]:
                with self.subTest(archive=filename), zipfile.ZipFile(bundle_out / filename) as z:
                    members = set(z.namelist())
                    for name in allowed:
                        self.assertIn(prefix + name, members)
                    for name in forbidden:
                        self.assertNotIn(prefix + name, members)
                    self.assertIn(prefix + "vendor/autoload.php", members)
                    self.assertFalse(any(n.lower().endswith(".zip") for n in members))
                    module_root = prefix + "modules/industries/industry-demo/"
                    manifest = json.loads(z.read(module_root + "addon.json"))
                    self.assertEqual(manifest["id"], "fixture/demo")
                    if licensed:
                        self.assertEqual(manifest["license_key"], license_key)
                        inventory = manifest["integrity"]["files"]
                        expected = {n[len(module_root):] for n in members
                                    if n.startswith(module_root) and n != module_root + "addon.json"}
                        self.assertEqual(set(inventory), expected)
                        for name, digest in inventory.items():
                            self.assertEqual(hashlib.sha256(z.read(module_root + name)).hexdigest(), digest)
                        verifier = subprocess.run(
                            ["php", "-r",
                             'require $argv[1]; $m=json_decode(stream_get_contents(STDIN),true,512,JSON_THROW_ON_ERROR); [$ok]=(new Core\\Update\\SignatureVerifier([$argv[2]],false))->verify($m); exit($ok?0:1);',
                             str(signer), keys["public"]],
                            input=json.dumps(manifest), capture_output=True, text=True)
                        self.assertEqual(verifier.returncode, 0, verifier.stderr)
                    else:
                        self.assertNotIn("license_key", manifest)
                        self.assertNotIn("signature", manifest)

            installer = bundle_out / "CajunWebPro-Demo-2.6.2-Web-Installer.php"
            test_zip = bundle_out / "Website-Core-demo-2.6.2-TEST-BUNDLE.zip"
            self.assertTrue(installer.read_bytes().endswith(test_zip.read_bytes()))


if __name__ == "__main__":
    unittest.main()
