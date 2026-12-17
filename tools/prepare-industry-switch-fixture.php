<?php
declare(strict_types=1);

/**
 * CI-only, disposable package upload fixture. It is intentionally separate
 * from commercial bundle signing. Never point this tool at a real site.
 */
use Core\Update\SignatureVerifier;

require __DIR__ . '/../site/core/Update/SignatureVerifier.php';
require __DIR__ . '/../site/core/Modules/Manifest.php';

if (PHP_SAPI !== 'cli' || $argc !== 2) {
    fwrite(STDERR, "Expected disposable subfolder workspace\n");
    exit(2);
}
$workspace = realpath($argv[1]);
if (!is_string($workspace) || !preg_match('#^/tmp/wc-subfolder-[A-Za-z0-9]+$#D', $workspace)) {
    throw new RuntimeException('Not a disposable CI workspace');
}
$configPath = $workspace . '/www/landscaping/config/config.php';
if (!is_file($configPath) || is_link($configPath)
    || realpath($configPath) !== $configPath
    || !is_file(dirname($configPath) . '/installed.lock')) {
    throw new RuntimeException('Expected disposable installed configuration');
}
$config = require $configPath;
if (($config['app']['url'] ?? null) !== 'https://127.0.0.1:8103/landscaping'
    || ($config['database']['name'] ?? null) !== 'wc_landscaping_browser'
    || ($config['database']['host'] ?? null) !== '127.0.0.1'
    || ($config['paths']['storage'] ?? null) !== $workspace . '/www/landscaping/storage'
    || ($config['trust']['allow_unsigned'] ?? null) !== false
    || ($config['trust']['public_keys'] ?? null) !== []) {
    throw new RuntimeException('Expected isolated strict-trust fixture');
}

$source = realpath(__DIR__ . '/../examples/industry-catering');
if ($source === false) {
    throw new RuntimeException('Missing reference module');
}
$manifest = json_decode((string) file_get_contents($source . '/addon.json'), true, 512, JSON_THROW_ON_ERROR);
if (($manifest['id'] ?? null) !== 'cajunwebpro/catering'
    || ($manifest['version'] ?? null) !== '2.1.2'
    || isset($manifest['signature']) || isset($manifest['license_key'])
    || isset($manifest['integrity'])) {
    throw new RuntimeException('Expected exact unsigned keyless reference module');
}
$paths = [];
$hashes = [];
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($source, FilesystemIterator::SKIP_DOTS)) as $item) {
    if (!$item->isFile() || $item->isLink()) {
        throw new RuntimeException('Unexpected non-regular module member');
    }
    $relative = str_replace('\\', '/', substr($item->getPathname(), strlen($source) + 1));
    if (!\Core\Modules\Manifest::relativePathOk($relative) || preg_match('/\.zip$/i', $relative)) {
        throw new RuntimeException('Unexpected archive member');
    }
    if ($relative === 'addon.json') {
        continue;
    }
    $hash = hash_file('sha256', $item->getPathname());
    if ($hash === false) {
        throw new RuntimeException('Cannot hash fixture member');
    }
    $paths[$relative] = $item->getPathname();
    $hashes[$relative] = $hash;
}
ksort($paths, SORT_STRING);
ksort($hashes, SORT_STRING);
$keys = SignatureVerifier::generateKeypair();
$unsigned = $manifest;
$manifest['integrity'] = ['files' => $hashes];
$signed = SignatureVerifier::signManifest($manifest, $keys['secret']);
unset($keys['secret']);
if (!(new SignatureVerifier([$keys['public']], false))->verify($signed)[0]) {
    throw new RuntimeException('Fixture signing failed');
}
foreach (['unsigned' => $unsigned, 'signed' => $signed] as $kind => $contents) {
    $archive = new ZipArchive();
    if ($archive->open($workspace . '/catering-' . $kind . '.zip', ZipArchive::CREATE | ZipArchive::EXCL) !== true) {
        throw new RuntimeException('Cannot create disposable fixture');
    }
    if (!$archive->addFromString('addon.json', json_encode($contents, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR))) {
        throw new RuntimeException('Cannot add manifest');
    }
    foreach ($paths as $relative => $path) {
        if (!$archive->addFile($path, $relative)) {
            throw new RuntimeException('Cannot add fixture member');
        }
    }
    if (!$archive->close()) {
        throw new RuntimeException('Cannot finalize fixture');
    }
}

// This test provisions just its own temporary public key. The strict
// allow_unsigned=false policy remains untouched; no private key hits disk.
$config['trust']['public_keys'] = [$keys['public']];
$replacement = '<?php declare(strict_types=1); return ' . var_export($config, true) . ";\n";
if (file_put_contents($configPath, $replacement, LOCK_EX) !== strlen($replacement)) {
    throw new RuntimeException('Cannot provision fixture trust root');
}
echo "Prepared disposable unsigned and strictly signed industry upload fixtures\n";
