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

$current = realpath(__DIR__ . '/../examples/industry-catering');
$legacy = realpath(__DIR__ . '/../../historical-catering/modules/industry-catering');
if ($current === false || $legacy === false) {
    throw new RuntimeException('Missing current or pinned historical module');
}

/** Read the exact runtime members, excluding source-only materials. */
function runtimeMembers(string $source, string $version): array
{
    $manifest = json_decode((string) file_get_contents($source . '/addon.json'), true, 512, JSON_THROW_ON_ERROR);
    if (($manifest['id'] ?? null) !== 'cajunwebpro/catering'
        || ($manifest['version'] ?? null) !== $version
        || isset($manifest['signature']) || isset($manifest['license_key'])
        || isset($manifest['integrity'])) {
        throw new RuntimeException('Unexpected keyless reference module');
    }
    $members = [];
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($source, FilesystemIterator::SKIP_DOTS)) as $item) {
        if (!$item->isFile() || $item->isLink()) {
            throw new RuntimeException('Unexpected non-regular module member');
        }
        $relative = str_replace('\\', '/', substr($item->getPathname(), strlen($source) + 1));
        if (in_array(explode('/', $relative, 2)[0], ['docs', 'tests', 'tools', 'releases'], true)) {
            continue;
        }
        if (!\Core\Modules\Manifest::relativePathOk($relative) || preg_match('/\.zip$/i', $relative)) {
            throw new RuntimeException('Unexpected archive member');
        }
        if ($relative === 'addon.json') {
            continue;
        }
        $bytes = file_get_contents($item->getPathname());
        if ($bytes === false) {
            throw new RuntimeException('Cannot read fixture member');
        }
        $members[$relative] = $bytes;
    }
    ksort($members, SORT_STRING);
    return [$manifest, $members];
}

function writeFixture(string $workspace, string $kind, array $manifest, array $members, ?array $keys): void
{
    if ($keys !== null) {
        $hashes = [];
        foreach ($members as $relative => $bytes) {
            $hashes[$relative] = hash('sha256', $bytes);
        }
        ksort($hashes, SORT_STRING);
        $manifest['integrity'] = ['files' => $hashes];
        $manifest = SignatureVerifier::signManifest($manifest, $keys['secret']);
        if (!(new SignatureVerifier([$keys['public']], false))->verify($manifest)[0]) {
            throw new RuntimeException('Fixture signing failed');
        }
    }
    $archive = new ZipArchive();
    if ($archive->open($workspace . '/catering-' . $kind . '.zip', ZipArchive::CREATE | ZipArchive::EXCL) !== true) {
        throw new RuntimeException('Cannot create disposable fixture');
    }
    if (!$archive->addFromString('addon.json', json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR))) {
        throw new RuntimeException('Cannot add manifest');
    }
    foreach ($members as $relative => $bytes) {
        if (!$archive->addFromString($relative, $bytes)) {
            throw new RuntimeException('Cannot add fixture member');
        }
    }
    if (!$archive->close()) {
        throw new RuntimeException('Cannot finalize fixture');
    }
}

[$manifest, $members] = runtimeMembers($current, '2.1.2');
[$legacyManifest, $legacyMembers] = runtimeMembers($legacy, '2.0.2');
$keys = SignatureVerifier::generateKeypair();
writeFixture($workspace, 'unsigned', $manifest, $members, null);
writeFixture($workspace, 'legacy-signed', $legacyManifest, $legacyMembers, $keys);
writeFixture($workspace, 'signed', $manifest, $members, $keys);

// Only a disposable ZIP contains this deliberately failing migration.
// It performs no database writes; this checks package-file/state rollback,
// not a claim that arbitrary partial database migrations are reversible.
$manifest['version'] = '2.1.3';
$members['migrations/9999_browser_rehearsal_failure.php'] = <<<'MIGRATION'
<?php
return new class extends \Core\Database\Migration {
    public function id(): string { return 'catering_9999_browser_rehearsal_failure'; }
    public function description(): string { return 'Intentional browser-only upgrade failure'; }
    public function up(\Core\Database\Connection $db): void {
        throw new \RuntimeException('intentional browser rehearsal failure');
    }
};
MIGRATION;
writeFixture($workspace, 'failure-signed', $manifest, $members, $keys);
unset($keys['secret']);

// This test provisions just its own temporary public key. The strict
// allow_unsigned=false policy remains untouched; no private key hits disk.
$config['trust']['public_keys'] = [$keys['public']];
$replacement = '<?php declare(strict_types=1); return ' . var_export($config, true) . ";\n";
if (file_put_contents($configPath, $replacement, LOCK_EX) !== strlen($replacement)) {
    throw new RuntimeException('Cannot provision fixture trust root');
}
echo "Prepared disposable unsigned, historical, current and failure-signed industry upload fixtures\n";
