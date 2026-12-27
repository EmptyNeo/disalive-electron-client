<?php

declare(strict_types=1);

/**
 * Автоматическая загрузка Desktop-релиза (DLInstall.exe, disalive.zip, version.json)
 * в Cloud.ru S3 (https://disalive.s3-website.cloud.ru/release/).
 *
 * Использование:
 *   php desktop/build/upload-release.php
 *   php desktop/build/upload-release.php --dry-run
 */

$rootDir = dirname(__DIR__, 2);
require_once $rootDir . '/vendor/autoload.php';

use Aws\S3\MultipartUploader;
use Aws\S3\S3Client;
use Dotenv\Dotenv;

if (PHP_SAPI !== 'cli') {
    fwrite(STDERR, "This script must be run from CLI.\n");
    exit(1);
}

$dryRun = in_array('--dry-run', $argv, true);

$dotenv = Dotenv::createImmutable($rootDir);
$dotenv->safeLoad();

$keyId = (string) ($_ENV['API_CLOUD_ID'] ?? getenv('API_CLOUD_ID') ?: '');
$keySecret = (string) ($_ENV['API_CLOUD_KEY'] ?? getenv('API_CLOUD_KEY') ?: '');
$tenantId = (string) ($_ENV['TENANT_ID'] ?? getenv('TENANT_ID') ?: '');
$bucket = (string) ($_ENV['S3_BUCKET'] ?? getenv('S3_BUCKET') ?: 'bucket-c7006b');

if ($keyId === '' || $keySecret === '' || $tenantId === '') {
    fwrite(STDERR, "Error: API_CLOUD_ID, API_CLOUD_KEY, and TENANT_ID must be set in .env\n");
    exit(1);
}

$releaseDir = $rootDir . DIRECTORY_SEPARATOR . 'release';
$files = [
    [
        'local' => $releaseDir . DIRECTORY_SEPARATOR . 'DLInstall.exe',
        'key' => 'release/DLInstall.exe',
        'contentType' => 'application/vnd.microsoft.portable-executable',
        'cacheControl' => 'no-cache, must-revalidate',
    ],
    [
        'local' => $releaseDir . DIRECTORY_SEPARATOR . 'disalive.zip',
        'key' => 'release/disalive.zip',
        'contentType' => 'application/zip',
        'cacheControl' => 'no-cache, must-revalidate',
    ],
    [
        'local' => $releaseDir . DIRECTORY_SEPARATOR . 'version.json',
        'key' => 'release/version.json',
        'contentType' => 'application/json; charset=utf-8',
        'cacheControl' => 'no-cache, must-revalidate',
    ],
];

foreach ($files as $item) {
    if (!is_file($item['local'])) {
        fwrite(STDERR, "Error: file not found: {$item['local']}\n");
        exit(1);
    }
}

$versionMeta = json_decode((string) file_get_contents($releaseDir . DIRECTORY_SEPARATOR . 'version.json'), true);
$versionLabel = is_array($versionMeta) ? (string) ($versionMeta['value'] ?? 'unknown') : 'unknown';

echo "Uploading Disalive Desktop release {$versionLabel} to s3://{$bucket}/release/ ...\n";

if ($dryRun) {
    foreach ($files as $item) {
        $mb = round(filesize($item['local']) / 1048576, 2);
        echo "  [dry-run] {$item['local']} ({$mb} MB) -> {$item['key']}\n";
    }
    exit(0);
}

$s3 = new S3Client([
    'version' => 'latest',
    'region' => 'ru-central-1',
    'endpoint' => 'https://s3.cloud.ru',
    'use_path_style_endpoint' => true,
    'credentials' => [
        'key' => $tenantId . ':' . $keyId,
        'secret' => $keySecret,
    ],
    'http' => [
        'timeout' => 300,
        'connect_timeout' => 15,
    ],
]);

foreach ($files as $item) {
    $sizeBytes = filesize($item['local']);
    $sizeMb = round($sizeBytes / 1048576, 2);
    echo "-> Uploading {$item['key']} ({$sizeMb} MB)... ";
    $startedAt = microtime(true);

    try {
        if ($sizeBytes >= 10 * 1024 * 1024) {
            $uploader = new MultipartUploader($s3, $item['local'], [
                'bucket' => $bucket,
                'key' => $item['key'],
                'part_size' => 10 * 1024 * 1024,
                'concurrency' => 3,
                'acl' => 'public-read',
                'params' => [
                    'ContentType' => $item['contentType'],
                    'CacheControl' => $item['cacheControl'],
                ],
            ]);
            $uploader->upload();
        } else {
            $s3->putObject([
                'Bucket' => $bucket,
                'Key' => $item['key'],
                'SourceFile' => $item['local'],
                'ACL' => 'public-read',
                'ContentType' => $item['contentType'],
                'CacheControl' => $item['cacheControl'],
            ]);
        }
        $elapsed = round(microtime(true) - $startedAt, 1);
        echo "OK ({$elapsed}s)\n";
    } catch (Throwable $e) {
        echo "FAILED\n";
        fwrite(STDERR, "Upload error for {$item['key']}: " . $e->getMessage() . "\n");
        exit(1);
    }
}

echo "\nDone! Public URLs:\n";
echo "  https://disalive.s3-website.cloud.ru/release/DLInstall.exe\n";
echo "  https://disalive.s3-website.cloud.ru/release/disalive.zip\n";
echo "  https://disalive.s3-website.cloud.ru/release/version.json\n";
