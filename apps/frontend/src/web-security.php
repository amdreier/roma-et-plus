<?php
declare(strict_types=1);

const WEB_SESSION = '__Host-rep_session';
const WEB_NONCE = '__Host-rep_csrf';
const WEB_GUEST = '__Host-rep_guest';

function web_cookie(string $name, string $value, int $expires = 0): void
{
    setcookie($name, $value, ['expires' => $expires, 'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
}
function web_clear(string $name): void { web_cookie($name, '', time() - 3600); }
function web_nonce(): string
{
    $nonce = $_COOKIE[WEB_NONCE] ?? null;
    if (!is_string($nonce) || !preg_match('/^[a-f0-9]{64}$/D', $nonce)) return web_rotate();
    return $nonce;
}
function web_rotate(): string
{
    $nonce = rep_csrf_nonce();
    web_cookie(WEB_NONCE, $nonce);
    return $nonce;
}
function web_csrf_check(array $config, ?string $session, string $action): void
{
    $nonce = $_COOKIE[WEB_NONCE] ?? null;
    $csrf = $_POST['csrf'] ?? null;
    if (!is_string($nonce) || !is_string($csrf) || !rep_csrf_valid($config['csrf'], $nonce, $csrf, $action, $session,
        $config['origin'], $_SERVER['HTTP_ORIGIN'] ?? null, $_SERVER['HTTP_REFERER'] ?? null)) {
        throw new RepWebError(403, 'CSRF');
    }
}
function web_string(string $name, int $max = 512): string
{
    $value = $_POST[$name] ?? null;
    if (!is_string($value) || strlen($value) > $max || !preg_match('//u', $value)) throw new RepWebError(400, 'INVALID_BODY');
    return $value;
}
function web_fields(array $fields): void
{
    if (array_diff(array_keys($_POST), array_merge(['action','csrf'], $fields)) !== []) throw new RepWebError(400, 'INVALID_BODY');
    foreach ($_POST as $value) if (!is_string($value)) throw new RepWebError(400, 'INVALID_BODY');
}
function web_password(): string
{
    $password = web_string('password');
    if ($password !== web_string('password2')) throw new RepWebError(422, 'PASSWORD_MISMATCH');
    return $password;
}
function web_confirm(): void
{
    if (web_string('confirm', 1) !== '1') throw new RepWebError(400, 'CONFIRM_REQUIRED');
}
function web_redirect(string $path): never
{
    if (!preg_match('#^/(?:|login|signup|guide|nation_manager|nation_view\?id=[1-9][0-9]{0,9})$#D', $path)) throw new RepWebError(500, 'INTERNAL');
    header('Location: ' . $path, true, 303);
    exit;
}
function web_message(RepWebError $error): string
{
    // Never render backend messages or user-supplied input from error envelopes.
    return match ($error->reason) {
        'CSRF' => 'Form security check failed. Open a fresh page and try again.',
        'INVALID_LOGIN' => 'Invalid username or password.',
        'SESSION_INVALID' => 'Please log in again.',
        'USERNAME_EXISTS' => 'That username is unavailable.',
        'NATION_NAME_EXISTS' => 'That nation display name is already in use.',
        'PASSWORD_MISMATCH' => 'The passwords did not match.',
        'PASSWORD_INVALID' => 'Use 15 to 128 Unicode characters and at most 512 UTF-8 bytes.',
        'TOKEN_INVALID' => 'The token is invalid, expired or no longer current.',
        'CONFIRM_REQUIRED' => 'Explicit confirmation is required.',
        'RATE_LIMITED' => 'Too many requests. Try again later.',
        'MINECRAFT_UNAVAILABLE' => 'Minecraft private delivery is currently unavailable.',
        'OUTCOME_UNKNOWN' => 'The operation may have succeeded. Inspect your account or nation before retrying.',
        default => match ($error->status) {
            400, 422 => 'Invalid input. Check the form and try again.',
            401 => 'Sign in required.', 403 => 'You are not authorized to do that.',
            404 => 'Not found.', 409 => 'The requested change conflicts with current state. Refresh and try again.',
            429 => 'Too many requests. Try again later.',
            default => 'Service temporarily unavailable. Try again later.',
        },
    };
}

// One-time presentation hint only: never used to authorize or confirm access.
function web_login_notice(array $config, string $session, mixed $status): void
{
    if (!in_array($status, ['pending','unknown','capacity-exhausted','not-authorized','applied'], true)) $status='unknown';
    $value = $status . ':' . (time()+60);
    web_cookie('__Host-rep_notice', $value . ':' . hash_hmac('sha256', $value . '|' . hash('sha256',$session), hex2bin($config['csrf'])), time()+60);
}
function web_read_notice(array $config, ?string $session): ?string
{
    $raw = $_COOKIE['__Host-rep_notice'] ?? null;
    if ($raw === null) return null;
    web_clear('__Host-rep_notice');
    if ($session===null || !is_string($raw) || !preg_match('/^(pending|unknown|capacity-exhausted|not-authorized|applied):([0-9]{1,12}):([0-9a-f]{64})$/D',$raw,$m) || (int)$m[2]<time() || (int)$m[2]>time()+60) return null;
    $expected=hash_hmac('sha256',$m[1].':'.$m[2].'|'.hash('sha256',$session),hex2bin($config['csrf']));
    return hash_equals($expected,$m[3]) ? 'Signed in. '.web_network_text(['status'=>$m[1]]) : null;
}
