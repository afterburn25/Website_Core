<?php
declare(strict_types=1);

/**
 * Offline commercial BUNDLE verification; never extract or execute the archive.
 * The operator independently obtains the trusted public key, expected private
 * license, and exact whole-ZIP digest from an authenticated fulfillment record.
 * A module signature does NOT authenticate the surrounding Core/vendor code.
 */
require_once dirname(__DIR__) . '/site/core/Update/SignatureVerifier.php';

use Core\Update\SignatureVerifier;

final class WcOfflineBundleRefusal extends RuntimeException {}

function wc_bundle_refuse(string $reason): never
{
    throw new WcOfflineBundleRefusal($reason);
}

function wc_bundle_read_private(string $path, int $limit): string
{
    if (!is_file($path) || is_link($path) || !is_readable($path)) {
        wc_bundle_refuse('independent_input_unavailable');
    }
    $bytes = @file_get_contents($path, false, null, 0, $limit + 1);
    if (!is_string($bytes) || strlen($bytes) > $limit) {
        wc_bundle_refuse('independent_input_invalid');
    }
    return rtrim($bytes, "\r\n");
}

function wc_verify_signed_bundle_offline(
    string $archive,
    string $keyPath,
    string $licensePath,
    string $industry,
    string $coreVersion,
    string $moduleVersion,
    string $expectedSha256
): array {
    if (preg_match('/^[a-z][a-z0-9-]{0,63}$/D', $industry) !== 1
        || preg_match('/^\d+\.\d+\.\d+$/D', $coreVersion) !== 1
        || preg_match('/^\d+\.\d+\.\d+$/D', $moduleVersion) !== 1) {
        wc_bundle_refuse('invalid_expected_identity');
    }
    if (!is_file($archive) || is_link($archive)
        || basename($archive) !== "Website-Core-{$industry}-{$coreVersion}-BUNDLE.zip") {
        wc_bundle_refuse('commercial_bundle_unavailable');
    }
    $public = wc_bundle_read_private($keyPath, 512);
    $decoded = base64_decode($public, true);
    if ($decoded === false || strlen($decoded) !== 32 || base64_encode($decoded) !== $public) {
        wc_bundle_refuse('invalid_trusted_public_key');
    }
    if (!extension_loaded('sodium') || !function_exists('sodium_crypto_sign_verify_detached')) {
        wc_bundle_refuse('native_ed25519_unavailable');
    }
    $license = wc_bundle_read_private($licensePath, 4096);
    if (strlen($license) < 8 || preg_match('/[\x00-\x1f\x7f]/', $license)) {
        wc_bundle_refuse('invalid_expected_license');
    }
    if (preg_match('/^[a-fA-F0-9]{64}$/D', $expectedSha256) !== 1) {
        wc_bundle_refuse('invalid_expected_sha256');
    }
    $digest = @hash_file('sha256', $archive);
    if (!is_string($digest) || !hash_equals(strtolower($expectedSha256), $digest)) {
        wc_bundle_refuse('independent_sha256_mismatch');
    }
    $zip = new ZipArchive();
    if ($zip->open($archive, ZipArchive::RDONLY) !== true) {
        wc_bundle_refuse('bundle_zip_invalid');
    }

    $moduleRoot = 'site/modules/industries/industry-' . $industry . '/';
    $manifestPath = $moduleRoot . 'addon.json';
    try {
        if ($zip->numFiles < 10 || $zip->numFiles > 5000) {
            wc_bundle_refuse('bundle_member_count_invalid');
        }
        $seen = [];
        $tree = [];
        $files = [];
        $moduleMembers = [];
        $total = 0;
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $info = $zip->statIndex($i);
            if (!is_array($info) || !is_string($info['name'] ?? null)) {
                wc_bundle_refuse('bundle_member_invalid');
            }
            $name = $info['name'];
            $directory = str_ends_with($name, '/');
            $normalized = $directory ? substr($name, 0, -1) : $name;
            $parts = explode('/', $normalized);
            if (($normalized !== 'site' && !str_starts_with($normalized, 'site/'))
                || ($normalized === 'site' && !$directory)
                || str_contains($name, '\\') || str_contains($name, ':')
                || preg_match('/[\x00-\x1f\x7f]/', $name)
                || array_intersect($parts, ['', '.', '..']) !== []) {
                wc_bundle_refuse('unsafe_zip_member_path');
            }
            $key = strtolower($normalized);
            if (isset($seen[$key])) {
                wc_bundle_refuse('duplicate_or_colliding_zip_member');
            }
            $seen[$key] = true;
            $prefix = '';
            foreach ($parts as $depth => $part) {
                $prefix = $prefix === '' ? $part : $prefix . '/' . $part;
                $kind = [$prefix, $depth < count($parts) - 1 || $directory];
                $treeKey = strtolower($prefix);
                if (isset($tree[$treeKey]) && $tree[$treeKey] !== $kind) {
                    wc_bundle_refuse('conflicting_zip_tree');
                }
                $tree[$treeKey] = $kind;
            }
            if (($info['encryption_method'] ?? 0) !== 0) {
                wc_bundle_refuse('encrypted_zip_member');
            }
            $opsys = 0;
            $attrs = 0;
            if (!$zip->getExternalAttributesIndex($i, $opsys, $attrs)) {
                wc_bundle_refuse('zip_member_type_unreadable');
            }
            if ($opsys === ZipArchive::OPSYS_UNIX) {
                $type = ($attrs >> 16) & 0170000;
                if (!in_array($type, [0, 0100000, 0040000], true)
                    || ($directory && $type === 0100000) || (!$directory && $type === 0040000)) {
                    wc_bundle_refuse('linked_or_special_zip_member');
                }
            }
            if ($directory) {
                continue;
            }
            $size = (int) ($info['size'] ?? -1);
            $total += $size;
            if ($size < 0 || $size > 20 * 1024 * 1024 || $total > 100 * 1024 * 1024) {
                wc_bundle_refuse('bundle_uncompressed_size_excessive');
            }
            $relative = substr($name, 5);
            $lower = strtolower($relative);
            if (str_ends_with($lower, '.zip') || str_ends_with($lower, '.key')
                || str_ends_with($lower, '.pem') || str_ends_with($lower, '.env')
                || in_array('.git', explode('/', $lower), true)
                || (str_starts_with($lower, 'config/')
                    && !in_array($lower, ['config/.htaccess', 'config/config.example.php'], true))
                || (str_starts_with($lower, 'storage/')
                    && preg_match('#^storage/(?:[a-z0-9_-]+/)?\.(?:htaccess|gitkeep)$#D', $lower) !== 1)
                || (str_starts_with($lower, 'upload/')
                    && !in_array($lower, ['upload/.htaccess', 'upload/.gitkeep', 'upload/.html'], true))
                || (str_starts_with($lower, 'modules/addons/') && $lower !== 'modules/addons/.gitkeep')
                || (str_starts_with($lower, 'modules/industries/')
                    && $lower !== 'modules/industries/.gitkeep' && !str_starts_with($name, $moduleRoot))) {
                wc_bundle_refuse('unexpected_runtime_or_private_member');
            }
            $files[$name] = true;
            if (str_starts_with($name, $moduleRoot) && $name !== $manifestPath) {
                $moduleMembers[substr($name, strlen($moduleRoot))] = true;
            }
        }

        foreach (['site/index.php', 'site/.htaccess', 'site/install.php',
            'site/install/index.php', 'site/includes/bootstrap.php',
            'site/core/Install/Installer.php', 'site/core/Install/views/installer.php',
            'site/vendor/autoload.php', 'site/vendor/.htaccess',
            $manifestPath, $moduleRoot . 'src/Provider.php'] as $required) {
            if (!isset($files[$required])) {
                wc_bundle_refuse('required_bundle_member_missing');
            }
        }
        $metadata = $zip->statName($manifestPath);
        if (!is_array($metadata) || ($metadata['size'] ?? 2097153) > 2097152) {
            wc_bundle_refuse('bundle_manifest_unreadable');
        }
        $raw = $zip->getFromName($manifestPath, 2097153);
        if (!is_string($raw) || strlen($raw) > 2097152) {
            wc_bundle_refuse('bundle_manifest_unreadable');
        }
        $manifest = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        if (!is_array($manifest) || ($manifest['id'] ?? null) !== 'cajunwebpro/' . $industry
            || ($manifest['type'] ?? null) !== 'industry' || ($manifest['version'] ?? null) !== $moduleVersion
            || !is_string($manifest['signature'] ?? null)) {
            wc_bundle_refuse('bundle_manifest_identity_or_signature_invalid');
        }
        $signature = base64_decode($manifest['signature'], true);
        if ($signature === false || strlen($signature) !== 64 || base64_encode($signature) !== $manifest['signature']
            || !(new SignatureVerifier([$public], false))->verify($manifest)[0]) {
            wc_bundle_refuse('untrusted_bundle_signature');
        }
        if (!is_string($manifest['license_key'] ?? null) || !hash_equals($license, $manifest['license_key'])) {
            wc_bundle_refuse('expected_license_mismatch');
        }
        unset($license, $raw);
        $hashes = $manifest['integrity']['files'] ?? null;
        if (!is_array($hashes) || count($hashes) !== count($moduleMembers) || $hashes === []) {
            wc_bundle_refuse('signed_module_inventory_mismatch');
        }
        foreach ($moduleMembers as $relative => $_) {
            $expected = $hashes[$relative] ?? null;
            if (!is_string($expected) || preg_match('/^[a-f0-9]{64}$/D', $expected) !== 1) {
                wc_bundle_refuse('signed_module_inventory_mismatch');
            }
            $stream = $zip->getStream($moduleRoot . $relative);
            if (!is_resource($stream)) {
                wc_bundle_refuse('signed_module_member_unreadable');
            }
            $ctx = hash_init('sha256');
            try {
                if (hash_update_stream($ctx, $stream) === false) {
                    wc_bundle_refuse('signed_module_member_unreadable');
                }
            } finally {
                fclose($stream);
            }
            if (!hash_equals($expected, hash_final($ctx))) {
                wc_bundle_refuse('signed_module_payload_sha256_mismatch');
            }
        }
        $bootstrap = $zip->getFromName('site/includes/bootstrap.php', 16384);
        if (!is_string($bootstrap) || !str_contains($bootstrap, "define('WC_VERSION', '" . $coreVersion . "')")) {
            wc_bundle_refuse('core_version_marker_mismatch');
        }
    } finally {
        $zip->close();
    }
    // Ensure the archive remains identical after inspection as well.
    $endDigest = @hash_file('sha256', $archive);
    if (!is_string($endDigest) || !hash_equals($digest, $endDigest)) {
        wc_bundle_refuse('bundle_changed_during_verification');
    }
    return [
        'verified' => true,
        'industry' => $industry,
        'core_version' => $coreVersion,
        'module_version' => $moduleVersion,
        'signed_module_files' => count($moduleMembers),
        'archive_files' => count($files),
        'sha256' => $digest,
        'scope' => 'offline_module_signature_and_independent_whole_archive_digest',
    ];
}

if (PHP_SAPI === 'cli' && realpath((string) ($_SERVER['SCRIPT_FILENAME'] ?? '')) === __FILE__) {
    // Never expose private local paths or customer license contents via PHP warnings.
    ini_set('display_errors', '0');
    ini_set('log_errors', '0');
    try {
        if ($argc !== 12 || $argv[4] !== '--industry' || $argv[6] !== '--core-version'
            || $argv[8] !== '--module-version' || $argv[10] !== '--expected-sha256') {
            wc_bundle_refuse('invalid_invocation');
        }
        $report = wc_verify_signed_bundle_offline(
            $argv[1], $argv[2], $argv[3], $argv[5], $argv[7], $argv[9], $argv[11]
        );
        echo json_encode($report, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n";
    } catch (Throwable $e) {
        $code = $e instanceof WcOfflineBundleRefusal ? $e->getMessage() : 'offline_bundle_verification_failed';
        fwrite(STDERR, 'FAIL: ' . $code . "\n");
        exit(1);
    }
}
