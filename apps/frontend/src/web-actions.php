<?php
declare(strict_types=1);

/** Return a notice or one-time token for rendering; all ordinary successful writes redirect. */
function web_action(array $config, array $trace, ?string $session): array
{
    $action = web_string('action', 80);
    if (!preg_match('/^[a-z0-9_:-]{1,80}$/D', $action)) throw new RepWebError(400, 'INVALID_BODY');
    web_csrf_check($config, $session, $action);
    $call = fn(string $method, string $path, ?array $body = null) => web_api($config, $trace, $session, $method, $path, $body)['data'];
    switch ($action) {
        case 'guest':
            web_fields([]);
            if ($session !== null) web_redirect('/');
            web_cookie(WEB_GUEST, '1'); web_rotate(); web_redirect('/');
        case 'signup':
            web_fields(['username','password','password2']);
            if ($session !== null) throw new RepWebError(409, 'DOMAIN_CONFLICT');
            $call('POST','/auth/signup',['username'=>web_string('username',32),'password'=>web_password()]);
            web_redirect('/login');
        case 'login':
            web_fields(['username','password']);
            if ($session !== null) throw new RepWebError(409, 'DOMAIN_CONFLICT');
            $result = $call('POST','/auth/login',['username'=>web_string('username',32),'password'=>web_string('password')]);
            $raw = web_token($result['sessionToken'] ?? null);
            $expiry = $result['expiresAt'] ?? null;
            $time = is_string($expiry) ? strtotime($expiry) : false;
            if ($raw === null || $time === false || $time <= time() || $time > time()+86400+5) throw new RepWebError(504,'OUTCOME_UNKNOWN');
            web_cookie(WEB_SESSION,$raw,min($time,time()+86400)); web_clear(WEB_GUEST); web_rotate();
            web_login_notice($config, $raw, $result['network']['status'] ?? 'unknown');
            web_redirect('/');
        case 'logout':
            web_fields([]);
            try { $call('POST','/auth/logout',[]); }
            catch (RepWebError $error) {
                web_clear(WEB_SESSION); web_clear(WEB_GUEST); web_rotate();
                return ['notice'=>'Local session cleared, but server revocation could not be confirmed.', 'next'=>'/login','status'=>503];
            }
            web_clear(WEB_SESSION); web_clear(WEB_GUEST); web_rotate(); web_redirect('/login');
        case 'recovery':
            web_fields(['username']); $call('POST','/auth/recovery/minecraft',['username'=>web_string('username',32)]);
            return ['notice'=>'If the account has an eligible linked online Minecraft player, private recovery was requested. Otherwise use Discord or contact the owner.', 'next'=>'/login'];
        case 'reset_check':
            web_fields(['token']); $token = web_token(web_string('token',128));
            if ($token === null) throw new RepWebError(422,'TOKEN_INVALID');
            $data = $call('POST','/auth/reset-token/check',['token'=>$token]);
            return ['notice'=>($data['valid'] ?? false) === true ? 'The link is currently valid. Return to the reset form with your original link to set the password.' : 'The link is invalid or expired.', 'next'=>'/reset_pswd'];
        case 'reset':
            web_fields(['token','password','password2']); $token = web_token(web_string('token',128));
            if ($token === null) throw new RepWebError(422,'TOKEN_INVALID');
            $call('POST','/auth/reset-password',['token'=>$token,'password'=>web_password()]);
            web_clear(WEB_SESSION); web_clear(WEB_GUEST); web_rotate(); web_redirect('/login');
    }
    if ($session === null) throw new RepWebError(401,'SESSION_INVALID');
    switch ($action) {
        case 'discord_challenge':
            web_fields(['discordUsername']);
            $result = $call('POST','/me/discord/challenge',['discordUsername'=>web_string('discordUsername',32)]);
            if (web_token($result['token'] ?? null) === null || !is_string($result['expiresAt'] ?? null)) throw new RepWebError(504,'OUTCOME_UNKNOWN');
            return ['notice'=>'Use this one-time token with /verify on Discord. The bot integration is not yet active in this lab.', 'token'=>$result['token'],'expiry'=>$result['expiresAt'],'next'=>'/'];
        case 'minecraft_challenge':
            web_fields(['minecraftUsername']); $call('POST','/me/minecraft/challenge',['minecraftUsername'=>web_string('minecraftUsername',16)]);
            return ['notice'=>'Private delivery requested. If the message arrives, open the link while signed in to this account.', 'next'=>'/'];
        case 'minecraft_confirm':
            web_fields(['token']); $token = web_token(web_string('token',128));
            if ($token === null) throw new RepWebError(422,'TOKEN_INVALID');
            $call('POST','/me/minecraft/confirm',['token'=>$token]); web_redirect('/');
        case 'discord_cancel': case 'minecraft_cancel':
            web_fields([]); $call('DELETE','/me/' . explode('_',$action)[0] . '/challenge'); web_redirect('/');
        case 'discord_unlink': case 'minecraft_unlink':
            web_fields(['confirm']); web_confirm(); $call('DELETE','/me/' . explode('_',$action)[0]); web_redirect('/');
        case 'nation_create':
            web_fields(['identifier','displayName','color','inviteOnly']);
            $data = $call('POST','/nations',web_nation_fields(true));
            $id = web_id((string)($data['id'] ?? '')); web_redirect('/nation_view?id=' . $id);
    }
    // Bind the CSRF action to the actual nation and, where applicable, member target.
    if (!preg_match('/^(join|apply|leave|open|close|update|delete|accept|reject|cancel|kick|transfer):([1-9][0-9]{0,9})(?::([1-9][0-9]{0,9}))?$/D',$action,$m)) throw new RepWebError(400,'INVALID_PARAMETER');
    $kind = $m[1]; $id = web_id($m[2]); $path = '/nations/' . $id;
    $target = isset($m[3]) ? web_id($m[3]) : null;
    if (in_array($kind,['leave','accept','reject','cancel','kick','transfer'],true) !== ($target !== null)) throw new RepWebError(400,'INVALID_PARAMETER');
    switch ($kind) {
        case 'join': web_fields([]); $call('POST',$path.'/members',[]); break;
        case 'apply': web_fields([]); $call('PUT',$path.'/requests/me',[]); break;
        case 'leave': case 'kick': web_fields([]); $call('DELETE',$path.'/members/'.$target); break;
        case 'cancel': case 'reject': web_fields([]); $call('DELETE',$path.'/requests/'.$target); break;
        case 'accept': web_fields([]); $call('POST',$path.'/requests/'.$target.'/accept',[]); break;
        case 'transfer': web_fields(['confirm']); web_confirm(); $call('PUT',$path.'/leader',['userId'=>$target]); break;
        case 'open': web_fields(['confirm']); web_confirm(); $call('PATCH',$path,['inviteOnly'=>false]); break;
        case 'close': web_fields([]); $call('PATCH',$path,['inviteOnly'=>true]); break;
        case 'update': web_fields(['displayName','color']); $call('PATCH',$path,web_nation_fields(false)); break;
        case 'delete': web_fields(['confirm']); web_confirm(); $call('DELETE',$path); web_redirect('/nation_manager');
    }
    web_redirect('/nation_view?id=' . $id);
}
function web_nation_fields(bool $creating): array
{
    $name = web_string('displayName',320);
    $color = web_string('color',32);
    if (!in_array($color, WEB_COLORS,true)) throw new RepWebError(422,'INVALID_BODY');
    $body = ['displayName'=>$name === '' ? null : $name,'color'=>$color];
    if ($creating) {
        $body['identifier'] = web_string('identifier',32);
        $body['inviteOnly'] = isset($_POST['inviteOnly']);
        if (isset($_POST['inviteOnly']) && $_POST['inviteOnly'] !== '1') throw new RepWebError(400,'INVALID_BODY');
    }
    return $body;
}
