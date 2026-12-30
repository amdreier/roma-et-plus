<?php
declare(strict_types=1);

final class RepWebError extends RuntimeException
{
    public function __construct(public readonly int $status, public readonly string $reason) { parent::__construct($reason); }
}

function web_config(): array
{
    $config = frontend_config();
    // This entrypoint is deliberately lab-only until ingress/TLS configuration is reviewed.
    if (getenv('REP_MODE') !== 'test' || getenv('REP_WEB_ORIGIN') !== 'https://localhost:8443') {
        throw new RepWebError(503, 'CONFIGURATION');
    }
    $key = getenv('REP_CSRF_KEY');
    if (!is_string($key) || !preg_match('/^[a-f0-9]{64}$/D', $key)) throw new RepWebError(503, 'CONFIGURATION');
    return $config + ['origin' => 'https://localhost:8443', 'csrf' => $key];
}

function web_token(mixed $value): ?string
{
    // Canonical base64url for exactly 32 bytes (last sextet has two unused bits).
    return is_string($value) && preg_match('/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/D', $value) ? $value : null;
}

function web_id(mixed $value): int
{
    if (!is_string($value) || !preg_match('/^[1-9][0-9]{0,9}$/D', $value) || (int)$value > 4294967295) {
        throw new RepWebError(400, 'INVALID_PARAMETER');
    }
    return (int)$value;
}

/** Fixed server destination and route allowlist. No browser-provided URL or client IP. */
function web_api(array $config, array $trace, ?string $session, string $method, string $path, ?array $payload = null): array
{
    if (!in_array($method, ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'], true) ||
        !preg_match('#^/(?:auth/(?:signup|login|logout|recovery/minecraft|reset-token/check|reset-password)|me(?:/network|/sync|/(?:minecraft|discord)(?:/challenge|/confirm)?)?|server/status|nations(?:\?page=[1-9][0-9]{0,4}&limit=20|/[1-9][0-9]*(?:/members(?:/[1-9][0-9]*)?|/leader|/requests/(?:me|[1-9][0-9]*(?:/accept)?))?)?)$#D', $path)) {
        throw new RepWebError(500, 'INTERNAL');
    }
    $requestId = rep_uuid();
    $child = array_replace($trace, ['requestId' => $requestId]);
    $headers = ['Authorization: Bearer ' . $config['secret'], 'Accept: application/json',
        'X-REP-API-Version: 1', 'X-REP-Client-Version: ' . $config['release'], 'X-Request-ID: ' . $requestId,
        'traceparent: 00-' . $trace['traceId'] . '-' . $trace['spanId'] . '-00', 'Connection: close'];
    if ($session !== null) {
        if (web_token($session) === null) throw new RepWebError(401, 'SESSION_INVALID');
        $headers[] = 'X-REP-Session: ' . $session;
    }
    // Lab traffic comes from Docker/loopback. Do not forward ANY client supplied IP headers.
    $options = ['method' => $method, 'timeout' => 12, 'follow_location' => 0, 'max_redirects' => 0, 'ignore_errors' => true];
    if ($payload !== null) {
        $body = json_encode((object)$payload, JSON_THROW_ON_ERROR);
        if (strlen($body) > 16384) throw new RepWebError(413, 'BODY_TOO_LARGE');
        $headers[] = 'Content-Type: application/json';
        $options['content'] = $body;
    }
    $options['header'] = implode("\r\n", $headers);
    $raw = @file_get_contents($config['url'] . $path, false, stream_context_create(['http' => $options]), 0, 1048577);
    $response = $http_response_header ?? [];
    $mutating = $method !== 'GET';
    $uncertain = $mutating ? 'OUTCOME_UNKNOWN' : 'BACKEND_UNAVAILABLE';
    try {
        if (!is_string($raw) || strlen($raw) > 1048576 || !preg_match('#^HTTP/\S+ ([0-9]{3})(?: |$)#', $response[0] ?? '', $match)) throw new RepWebError($mutating ? 504 : 503, $uncertain);
        $status = (int)$match[1];
        $lower = array_map('strtolower', $response);
        if (!in_array('x-rep-api-version: 1', $lower, true) || !in_array('x-request-id: ' . $requestId, $lower, true)) throw new RepWebError($mutating ? 504 : 503, $uncertain);
        if ($status === 204 && $raw === '') { rep_log($child,$config['release'],'web.backend','success',204); return ['data' => null]; }
        try { $json = json_decode($raw, true, 32, JSON_THROW_ON_ERROR); }
        catch (JsonException) { throw new RepWebError($mutating ? 504 : 503, $uncertain); }
        if ($status >= 400 && $status <= 599) {
            $code = $json['error']['code'] ?? '';
            if (!is_string($code) || !preg_match('/^[A-Z0-9_]{1,64}$/D', $code)) throw new RepWebError($mutating ? 504 : 503, $uncertain);
            throw new RepWebError($status, $code);
        }
        if (!in_array($status, [200, 201, 202], true) || !is_array($json) || !array_key_exists('data', $json)) throw new RepWebError($mutating ? 504 : 503, $uncertain);
        rep_log($child,$config['release'],'web.backend','success',$status);
        return $json;
    } catch (RepWebError $error) {
        rep_log($child, $config['release'], 'web.backend', 'failure', $error->status);
        throw $error;
    }
}

function web_data(array $config, array $trace, ?string $session, string $path): array
{
    $data = web_api($config, $trace, $session, 'GET', $path)['data'];
    if (!is_array($data)) throw new RepWebError(503, 'BACKEND_UNAVAILABLE');
    return $data;
}
