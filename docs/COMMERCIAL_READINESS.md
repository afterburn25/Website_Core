# Commercial Readiness

## SBOM / provenance

A CycloneDX 1.5 SBOM is emitted as `SBOM.json` with every release build
(`tools/sbom.php`, generated from `composer.lock` runtime packages only —
dev deps never ship) and is checksum-protected inside `SHA256SUMS.txt`.
The CI artifacts job asserts its format and contents.

Runtime dependencies (bundled into COMPLETE-UPLOAD via
`composer install --no-dev`):

| Package | License | Used for |
|---------|---------|----------|
| ezyang/htmlpurifier | LGPL-2.1+ | input-boundary rich-text sanitization |
| phpmailer/phpmailer | LGPL-2.1 | SMTP transport for queued system mail |
| paragonie/sodium_compat | ISC | Ed25519 verify/sign polyfill on hosts without ext-sodium |

Update signing uses PHP's `ext-sodium` when present and sodium_compat
otherwise; the verifier fails closed only when NEITHER is available.

The release dependency audit on 2026-12-18 flagged the prior locked
`sodium_compat` 2.5.2 (`PKSA-pwjg-54xx-2tdv`, GHSA-w8p5-4444-rwh5).
The candidate raises the compatible floor to 2.6.5 and locks the upstream
verified tag commit `06c7a9a2c9e7e00ddbb62163b295b63902e23cc9`.
The existing locked production dependency audit remains mandatory; do not
waive it or count the candidate as accepted until it passes.

Dev-only: phpunit/phpunit ^12 (BSD-3) plus its transitive tree — never
shipped (excluded from artifacts; verified by artifact contents check in
`tools/build-packages.php` output).

## Licensed-bundle signing acceptance (production gate)

The licensed-bundle builder requires `WC_BUNDLE_SIGN_KEY` and signs the
customer's final license-bearing `addon.json` plus complete per-file
SHA-256 inventory; missing/invalid signing material fails closed. CI uses
only ephemeral Ed25519 keys to test this contract, signature verification,
wrong-key/tampered-license rejection, and archive contents. No key or mock
customer license is published as a commercial asset.

**Still owner-controlled and unverified on production hosting:** provision
the protected production signer and trusted public key, provide an actual
authorized customer/domain license issued by Cajun Web Pro, verify the
purchase/payment/license authorization lifecycle against the live
nonproduction provider, and have counsel/owner approve legal terms.
Never turn on live merchant transactions merely to satisfy tests.

## Independent offline verification of commercial downloads

Before installing a private licensed BUNDLE, obtain the expected exact
whole-ZIP SHA-256, independently authenticated signer public key (base64
Ed25519), and expected customer license from a trusted fulfillment record.
Do not trust a checksum or public key supplied only by the same unverified
download. Store the license in a private local text file, not on the command
line, in shared logs or in a public issue. Native PHP sodium and ZIP extensions
are required.

```bash
php tools/verify-signed-bundle-offline.php \
    Website-Core-catering-2.6.2-BUNDLE.zip \
    /private/trusted-public.txt /private/expected-license.txt \
    --industry catering --core-version 2.6.2 --module-version 2.1.2 \
    --expected-sha256 INDEPENDENT_AUTHENTICATED_64_HEX_DIGEST
```

The read-only verifier rejects unsigned or wrong-customer downloads, wrong
versions/signers, changed or unlisted module members, unsafe ZIP trees, and
unexpected runtime/private files. It requires the exact commercial BUNDLE
filename, site wrapper and installer dependencies, and checks every signed
module file. Its JSON result contains only the selected product/version,
file counts, whole-archive digest and bounded verification scope. The module
signature authenticates the module and embedded license **only**; the
independently authenticated whole-ZIP checksum is essential to protect the
surrounding Core/vendor payload. It never extracts or runs downloaded code,
checks live license activation, proves hosted compatibility, or authorizes
deployment. CI uses ephemeral keys and synthetic licenses, including actual
builder-generated Catering and Landscaping bundles, not real customer assets.

## Open owner/legal decisions (engineering continues regardless)

- Product license terms + legal entity name for copyright notices
  (currently `UNLICENSED-INTERNAL` placeholders — deliberately not MIT/GPL).
- Pricing/support promises/compliance claims — none asserted anywhere.
- Production update-signing trust root (see UPGRADES): signing key exists
  only when `WC_UPDATE_SIGN_KEY` is provided at build time; no key
  material is committed. Hard dependency: installed sites ship
  `trust.allow_unsigned=false`, so unsigned draft/dev artifacts refuse at
  stage time — production releases MUST be built with the sign key and
  target installs configured with `trust.public_keys`.
- Marketplace/agency products — explicitly out of 1.0 scope.

## Rules honored

- Public repo: no customer data, credentials, or signing material.
- Redistribution rights verified per bundled dependency before release —
  tracked here, not assumed.

## DRM / licensing (new)

Website Core supports a DRM licensing model for bundled products:

- **License keys**: Unique per purchase, embedded in module manifests,
  validated before install and periodically thereafter.
- **Domain binding**: Keys are tied to domains registered in the licensing
  portal; changes deactivate the old site.
- **Two-instance support**: Same server (IP) can host public + test sites
  on the same license key.
- **Build tool**: `php tools/build-packages.php bundle <industry>
  <license_key>` creates bundled ZIPs.

**Status (2026-11-03)**: The licensing API contract is documented in
`docs/LICENSING_API.md`. Merged [Website Core PR #7](https://github.com/afterburn25/Website_Core/pull/7)
reports that the companion service on `Cajun_Web` `main` has a validation
endpoint, license/domain/bundle storage, paid-invoice fulfilment, and portal
domain/download management. Core's MySQL/MariaDB installer and periodic
authorization-denial-reactivation cycle passed against a **mock license
service** in CI. **No real purchase → licensed download → installed host →
production API validation has been verified for this Core release.** Recheck
the current companion-service revision and configure the real server, keys,
and trusted domain registration before publication. See
`docs/2.6.2_RELEASE_READINESS.md` for the live acceptance steps.

## Performance posture

Website Core is intentionally simple for shared hosting constraints:

- **In-request caching**: SettingsRepository maintains an in-request cache
  (no persistent cache required). HTMLPurifier uses a serializer cache
  (`storage/cache/htmlpurifier`) to avoid re-parsing config on every
  sanitize call.
- **No complex caching layers**: No Redis, memcached, or daemons — by design.
  Platform performs adequately for ordinary business websites on shared
  hosting without external dependencies.
- **OPcache integration**: opcache is reset after core updates
  (`opcache_reset()` in SystemToolsController) to ensure new code is loaded.
- **Database indexes**: Migration 0005 adds hot-path indexes on jobs,
  system_messages, page_revisions, menu_items, and media_usage.
- **No N+1 queries**: All database access uses prepared statements with
  bounded queries; admin list views paginate.

Performance testing (load tests, profiling) is not claimed — the platform
targets ordinary business sites on shared hosting, not high-traffic
applications.

## Evidence status (as of M5)

| Requirement | Status | Where |
|-------------|--------|-------|
| Core-only install/operation | implemented | installer + core-only boot test |
| Package lifecycle | implemented + tested | PackageManager, /admin/modules, package tests |
| Two reference sites, identical core + unchanged shared add-on | implemented + tested | ReferenceSitesParityTest |
| Theme switch preserves data | implemented + tested | ReferenceSitesParityTest |
| Uninstall preserves / purge removes | implemented + tested | ReferenceSitesParityTest |
| Backup/restore | implemented + tested | BackupService tests, /admin/backups |
| Signed updates | implemented (fail-closed: installs refuse unsigned manifests by default) | SignatureVerifier, CoreUpdater, /admin/updates |
| Failure recovery | implemented | recovery-mode flag, quarantine, update backups |
| Accessibility floor | tested | AccessibilityTest — landmarks/labels/lang on all themes |
| Reproducible artifacts | implemented | tools/build-packages.php + SHA256SUMS |
| Security model | documented | docs/THREAT_MODEL.md |
| Accessibility | implemented | aria-label on nav, for labels on inputs, alt text on images, focus-visible outlines, prefers-reduced-motion support (admin layout, base theme, noir theme, terra theme) — documented in docs/SECURITY.md |
| Performance posture | documented | intentionally simple for shared hosting: in-request settings cache, HTMLPurifier serializer cache, opcache reset after updates, no complex caching layers (by design) — documented in docs/COMMERCIAL_READINESS.md |


## Actual commercial archive installer acceptance (candidate)

The native MySQL 8.4 and MariaDB 11.4 jobs now build the exact signed
Catering 2.1.2 and Landscaping 1.0.1 commercial BUNDLE archives with
disposable keys, independently verify the whole archive and signed module,
and extract the real production-vendor packages into private temporary
directories. Both install through the actual browser-facing installer
against a loopback mock licensing service. A wrong independently supplied
signer must reject locally without transmitting a license or creating
database tables/configuration. A trusted archive with an explicitly
unregistered domain must also leave the database empty. With the registered
synthetic domain, the same downloaded artifact must install with a valid
license, enabled exact module, owner, real migration tables, strict stored
trust and public HTTP 200; installer entry points must be physically removed.
Only the two trusted setup requests may reach the mock API.

The installer now validates the local form and module trust before any
license-service request, so a remote denial cannot obscure a local signature
failure. All archives, keys, logs and cookies are private CI fixtures, not
published artifacts. The existing periodic mock deactivation/reactivation
tests remain mandatory. No actual paid purchase, production signer, external
service or hosted install is exercised. Credit this candidate only after
exact-head CI passes.
