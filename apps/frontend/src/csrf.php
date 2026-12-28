<?php
declare(strict_types=1);

function rep_csrf_nonce(): string { return bin2hex(random_bytes(32)); }

function rep_csrf_token(string $key, string $nonce, string $action, ?string $session): string
{
    if (!preg_match('/^[0-9a-f]{64}$/D', $key) || !preg_match('/^[0-9a-f]{64}$/D', $nonce)
        || !preg_match('/^[a-z0-9_:-]{1,80}$/D', $action)) {
        throw new InvalidArgumentException('Invalid CSRF configuration');
    }
    $context = $session === null ? 'preauth' : 'session:' . hash('sha256', $session);
    return hash_hmac('sha256', 'rep-csrf-v1|' . $nonce . '|' . $action . '|' . $context, hex2bin($key));
}

/** Configured origin must be canonical HTTPS, never derived from an untrusted Host header. */
function rep_csrf_origin_ok(string $expected, ?string $origin, ?string $referer): bool
{
    if (!preg_match('#^https://[a-z0-9.-]+(?::[0-9]{1,5})?$#D', $expected)) return false;
    if ($origin !== null) return hash_equals($expected, $origin);
    if ($referer === null) return false;
    $url = parse_url($referer);
    if (!is_array($url) || ($url['scheme'] ?? '') !== 'https' || !isset($url['host']) || isset($url['user']) || isset($url['pass'])) return false;
    $actual = 'https://' . strtolower($url['host']) . (isset($url['port']) && $url['port'] !== 443 ? ':' . $url['port'] : '');
    return hash_equals($expected, $actual);
}

function rep_csrf_valid(string $key, ?string $nonce, ?string $provided, string $action, ?string $session, string $expectedOrigin, ?string $origin, ?string $referer): bool
{
    if ($nonce === null || $provided === null || !preg_match('/^[0-9a-f]{64}$/D', $provided) || !rep_csrf_origin_ok($expectedOrigin, $origin, $referer)) return false;
    try { return hash_equals(rep_csrf_token($key, $nonce, $action, $session), $provided); }
    catch (InvalidArgumentException) { return false; }
}
