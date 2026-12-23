<?php
declare(strict_types=1);

function frontend_config(): array
{
    $mode = getenv('REP_MODE');
    $release = getenv('REP_RELEASE');
    $url = getenv('REP_BACKEND_URL');
    $secret = getenv('REP_FRONTEND_SECRET');
    $file = getenv('REP_FRONTEND_SECRET_FILE');
    if ($mode !== 'development' && $mode !== 'test') {
        throw new RuntimeException('Invalid frontend mode');
    }
    if (!is_string($release) || !preg_match('/^[A-Za-z0-9._+\-]{1,64}$/D', $release)) {
        throw new RuntimeException('Invalid frontend release');
    }
    // Fixed, configured internal HTTP destination; no query, credentials or redirects.
    if (!is_string($url) || !preg_match('#^http://[a-zA-Z0-9.\-]+:[0-9]{1,5}$#D', $url)) {
        throw new RuntimeException('Invalid backend URL');
    }
    if (($secret === false) === ($file === false)) {
        throw new RuntimeException('Specify exactly one secret source');
    }
    if ($file !== false) {
        $contents = @file_get_contents($file);
        $secret = is_string($contents) ? rtrim($contents) : false;
    }
    if (!is_string($secret) || !preg_match('/^[0-9a-f]{64}$/D', $secret)) {
        throw new RuntimeException('Invalid frontend service secret');
    }
    return ['release' => $release, 'url' => $url, 'secret' => $secret];
}
