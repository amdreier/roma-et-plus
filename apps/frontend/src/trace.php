<?php
declare(strict_types=1);

function rep_uuid(): string
{
    $bytes = random_bytes(16);
    $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
    $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
    $hex = bin2hex($bytes);
    return substr($hex, 0, 8) . '-' . substr($hex, 8, 4) . '-' . substr($hex, 12, 4)
        . '-' . substr($hex, 16, 4) . '-' . substr($hex, 20);
}

function rep_trace(): array
{
    // New context at browser boundary; do not trust incoming HTTP headers.
    return ['traceId' => bin2hex(random_bytes(16)), 'spanId' => bin2hex(random_bytes(8)), 'requestId' => rep_uuid()];
}

function rep_log(array $trace, string $release, string $action, string $outcome, ?int $status = null): void
{
    error_log(json_encode([
        'timestamp' => gmdate('Y-m-d\TH:i:s\Z'), 'service' => 'frontend', 'release' => $release,
        'level' => $outcome === 'failure' ? 'warn' : 'info', 'traceId' => $trace['traceId'],
        'spanId' => $trace['spanId'], 'requestId' => $trace['requestId'], 'action' => $action,
        'outcome' => $outcome, 'status' => $status,
    ], JSON_THROW_ON_ERROR));
}
