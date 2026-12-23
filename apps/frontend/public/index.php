<?php
declare(strict_types=1);
require __DIR__ . '/../src/config.php';
require __DIR__ . '/../src/trace.php';
require __DIR__ . '/../src/api.php';

$trace = rep_trace();
header('X-Request-ID: ' . $trace['requestId']);
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'");
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET') {
    http_response_code(405);
    header('Allow: GET');
    exit;
}
if ($path === '/health/live') {
    header('Content-Type: application/json');
    echo '{"data":{"status":"ok"}}';
    exit;
}
try {
    $config = frontend_config();
} catch (Throwable) {
    rep_log($trace, 'unknown', 'frontend.configuration', 'failure', 503);
    http_response_code(503);
    echo 'Frontend unavailable.';
    exit;
}
if ($path === '/health/ready') {
    header('Content-Type: application/json');
    echo '{"data":{"status":"ok","mode":"scaffold"}}';
    exit;
}
if ($path !== '/') {
    http_response_code(404);
    echo 'Not found.';
    exit;
}
$result = backend_status($config, $trace);
if (!$result['reachable']) http_response_code(503);
rep_log($trace, $config['release'], 'frontend.page', $result['reachable'] ? 'success' : 'failure', $result['reachable'] ? 200 : 503);
require __DIR__ . '/../templates/foundation.php';
