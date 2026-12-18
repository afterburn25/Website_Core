"""Offline licensed BUNDLE acceptance with only ephemeral keys and synthetic data."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import warnings
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "tools" / "verify-signed-bundle-offline.php"
SIGNER = ROOT / "site" / "core" / "Update" / "SignatureVerifier.php"
LICENSE = "CI-PRIVATE-BUNDLE-LICENSE-ONLY-2026"
MODULE = "site/modules/industries/industry-catering/"
MANIFEST = MODULE + "addon.json"
CORE = {
    "site/index.php": b"<?php echo 'synthetic';",
    "site/.htaccess": b"Options -Indexes",
    "site/install.php": b"<?php echo 'synthetic';",
    "site/install/index.php": b"<?php echo 'synthetic';",
    "site/includes/bootstrap.php": b"<?php define('WC_VERSION', '2.6.2');",
    "site/core/Install/Installer.php": b"<?php echo 'synthetic';",
    "site/core/Install/views/installer.php": b"<?php echo 'synthetic';",
    "site/vendor/autoload.php": b"<?php echo 'synthetic';",
    "site/vendor/.htaccess": b"Require all denied",
}
MODULE_FILES = {
    "src/Provider.php": b"<?php echo 'NEVER EXECUTE ARCHIVE';",
    "assets/css/catering.css": b"body{color:green}",
    "migrations/0001_catering.php": b"<?php echo 'synthetic';",
}
GENERATOR = r"""<?php
declare(strict_types=1);
require $argv[1];
$base=$argv[2];
$manifest=json_decode(file_get_contents($base.'/unsigned.json'),true,512,JSON_THROW_ON_ERROR);
$keys=Core\Update\SignatureVerifier::generateKeypair();
file_put_contents($base.'/trusted-public.txt',$keys['public']."\n");
file_put_contents($base.'/wrong-public.txt',Core\Update\SignatureVerifier::generateKeypair()['public']."\n");
file_put_contents($base.'/signed.json',json_encode(Core\Update\SignatureVerifier::signManifest($manifest,$keys['secret']),JSON_THROW_ON_ERROR));
"""


class OfflineSignedBundleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="wc-private-bundle-proof-")
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.archive = self.directory / "Website-Core-catering-2.6.2-BUNDLE.zip"
        self.public_key = self.directory / "trusted-public.txt"
        self.license = self.directory / "private-license.txt"
        self.license.write_text(LICENSE + "\n", encoding="utf-8")
        unsigned = {
            "schema": 1, "id": "cajunwebpro/catering",
            "type": "industry", "version": "2.1.2", "license_key": LICENSE,
            "integrity": {"files": {
                name: hashlib.sha256(content).hexdigest()
                for name, content in MODULE_FILES.items()
            }},
        }
        (self.directory / "unsigned.json").write_text(json.dumps(unsigned), encoding="utf-8")
        script = self.directory / "fixture.php"
        script.write_text(GENERATOR, encoding="utf-8")
        result = subprocess.run(["php", str(script), str(SIGNER), str(self.directory)],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.items = list(CORE.items()) + [(MODULE + k, v) for k, v in MODULE_FILES.items()]
        self.items.append((MANIFEST, (self.directory / "signed.json").read_bytes()))
        self.write_zip()
        self.original_digest = self.digest()

    def digest(self):
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def write_zip(self, items=None):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(self.archive, "w", zipfile.ZIP_DEFLATED) as bundle:
                for member, payload in (self.items if items is None else items):
                    bundle.writestr(member, payload)

    def invoke(self, *, digest=None, public_key=None, license_file=None, module_version="2.1.2",
               extra=True, archive=None):
        args = ["php", str(SCRIPT), str(archive or self.archive), str(public_key or self.public_key),
                str(license_file or self.license), "--industry", "catering",
                "--core-version", "2.6.2", "--module-version", module_version]
        if extra:
            args += ["--expected-sha256", digest if digest is not None else self.digest()]
        result = subprocess.run(args, capture_output=True, text=True)
        output = result.stdout + result.stderr
        for secret in (LICENSE, str(self.directory), self.public_key.read_text().strip()):
            self.assertNotIn(secret, output)
        return result

    def fail_with(self, code, **kwargs):
        result = self.invoke(**kwargs)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr.strip(), "FAIL: " + code)

    def change_member(self, name, payload):
        self.write_zip([(member, payload if member == name else body) for member, body in self.items])

    def change_manifest(self, mutate):
        metadata = json.loads(dict(self.items)[MANIFEST])
        mutate(metadata)
        self.change_member(MANIFEST, json.dumps(metadata).encode())

    def test_real_signature_and_exact_download(self):
        result = self.invoke(digest=self.original_digest)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertTrue(report["verified"])
        self.assertEqual(report["archive_files"], len(self.items))
        self.assertEqual(report["signed_module_files"], len(MODULE_FILES))
        self.assertEqual(report["sha256"], self.original_digest)
        self.assertEqual(report["scope"], "offline_module_signature_and_independent_whole_archive_digest")

    def test_digest_required(self):
        self.fail_with("invalid_invocation", extra=False)

    def test_changed_core_payload_rejected_by_independent_digest(self):
        self.change_member("site/index.php", b"tampered")
        self.fail_with("independent_sha256_mismatch", digest=self.original_digest)

    def test_changed_signed_module_rejected_even_if_digest_recomputed(self):
        self.change_member(MODULE + "src/Provider.php", b"tampered")
        self.fail_with("signed_module_payload_sha256_mismatch")

    def test_extra_module_payload(self):
        self.write_zip(self.items + [(MODULE + "extra.php", b"tampered")])
        self.fail_with("signed_module_inventory_mismatch")

    def test_missing_module_payload(self):
        self.write_zip([(name, body) for name, body in self.items if name != MODULE + "assets/css/catering.css"])
        self.fail_with("signed_module_inventory_mismatch")

    def test_wrong_signer(self):
        self.fail_with("untrusted_bundle_signature", public_key=self.directory / "wrong-public.txt")

    def test_wrong_expected_license(self):
        self.license.write_text("CI-WRONG-CUSTOMER-LICENSE\n")
        self.fail_with("expected_license_mismatch")

    def test_tampered_embedded_license(self):
        self.change_manifest(lambda manifest: manifest.update(license_key="CI-TAMPERED-LICENSE"))
        self.fail_with("untrusted_bundle_signature")

    def test_unsigned_manifest(self):
        self.change_manifest(lambda manifest: manifest.pop("signature"))
        self.fail_with("bundle_manifest_identity_or_signature_invalid")

    def test_wrong_version(self):
        self.fail_with("bundle_manifest_identity_or_signature_invalid", module_version="2.0.2")

    def test_test_bundle_name(self):
        renamed = self.directory / "Website-Core-catering-2.6.2-TEST-BUNDLE.zip"
        renamed.write_bytes(self.archive.read_bytes())
        self.fail_with("commercial_bundle_unavailable", archive=renamed)

    def test_missing_core_required_member(self):
        self.write_zip([(name, body) for name, body in self.items if name != "site/vendor/autoload.php"])
        self.fail_with("required_bundle_member_missing")

    def test_conflicting_core_marker(self):
        self.change_member("site/includes/bootstrap.php", b"<?php define('WC_VERSION', '9.9.9');")
        self.fail_with("core_version_marker_mismatch")

    def test_duplicate_members(self):
        self.write_zip(self.items + [("site/index.php", b"duplicate")])
        self.fail_with("duplicate_or_colliding_zip_member")

    def test_case_collision(self):
        self.write_zip(self.items + [("site/INDEX.php", b"duplicate")])
        self.fail_with("duplicate_or_colliding_zip_member")

    def test_conflicting_ancestor(self):
        self.write_zip(self.items + [("site/INDEX.php/child.php", b"collision")])
        self.fail_with("conflicting_zip_tree")

    def test_traversal(self):
        self.write_zip(self.items + [("site/../outside.php", b"bad")])
        self.fail_with("unsafe_zip_member_path")

    def test_unexpected_industry(self):
        self.write_zip(self.items + [("site/modules/industries/industry-other/addon.json", b"{}")])
        self.fail_with("unexpected_runtime_or_private_member")

    def test_private_runtime_config(self):
        self.write_zip(self.items + [("site/config/config.php", b"private")])
        self.fail_with("unexpected_runtime_or_private_member")

    def test_symlink(self):
        link = zipfile.ZipInfo("site/link")
        link.create_system = 3
        link.external_attr = 0o120777 << 16
        self.write_zip(self.items + [(link, b"/etc/passwd")])
        self.fail_with("linked_or_special_zip_member")


if __name__ == "__main__":
    unittest.main()
