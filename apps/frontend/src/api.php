<?php
declare(strict_types=1);

function backend_status(array $config, array $trace): array
{
    $requestId = rep_uuid();
    $child = array_replace($trace, ['requestId' => $requestId]);
    $headers = [
        'Authorization: Bearer ' . $config['secret'],
        'Accept: application/json',
        'X-REP-API-Version: 1',
        'X-REP-Client-Version: ' . $config['release'],
        'X-Request-ID: ' . $requestId,
        'traceparent: 00-' . $trace['traceId'] . '-' . $trace['spanId'] . '-00',
        'Connection: close',
    ];
    $context = stream_context_create(['http' => [
        'method' => 'GET', 'header' => implode("\r\n", $headers),
        'timeout' => 2.0, 'follow_location' => 0, 'max_redirects' => 0, 'ignore_errors' => true,
    ]]);
    // Fixed route, bounded body, never follow redirects with service credentials.
    $body = @file_get_contents($config['url'] . '/server/status', false, $context, 0, 16385);
    $responseHeaders = $http_response_header ?? [];
    try {
        if (!is_string($body) || strlen($body) > 16384 || !preg_match('#^HTTP/\S+ 200(?: |$)#', $responseHeaders[0] ?? '')) {
            throw new RuntimeException('Backend unavailable');
        }
        $contract = false;
        $correlated = false;
        foreach ($responseHeaders as $header) {
            if (strcasecmp($header, 'X-REP-API-Version: 1') === 0) $contract = true;
            if (strcasecmp($header, 'X-Request-ID: ' . $requestId) === 0) $correlated = true;
        }
        if (!$contract || !$correlated) throw new RuntimeException('Invalid response headers');
        $json = json_decode($body, true, 16, JSON_THROW_ON_ERROR);
        $data = $json['data'] ?? null;
        if (!is_array($data) || !in_array($data['status'] ?? null, ['online', 'offline', 'unknown'], true)
            || !is_string($data['observedAt'] ?? null)) {
            throw new RuntimeException('Invalid backend response');
        }
        rep_log($child, $config['release'], 'backend.server_status', 'success', 200);
        return ['reachable' => true, 'status' => $data['status']];
    } catch (Throwable) {
        rep_log($child, $config['release'], 'backend.server_status', 'failure');
        return ['reachable' => false, 'status' => 'unknown'];
    }
}
