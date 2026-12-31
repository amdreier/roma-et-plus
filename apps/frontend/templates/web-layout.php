<?php
declare(strict_types=1);
const WEB_COLORS = ['black','dark_blue','dark_green','dark_aqua','dark_red','dark_purple','gold','gray','dark_gray','blue','green','aqua','red','light_purple','yellow','white'];
function web_e(mixed $v): string { return htmlspecialchars((string)$v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }
function web_start(string $title, bool $nav = true): void
{
    global $me, $session, $pendingJoinCount;
    header('Content-Type: text/html; charset=UTF-8');
    echo '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' . web_e($title) . ' — Roma Et Plus</title><link rel="stylesheet" href="/assets/rep.css"></head><body>';
    if ($nav) {
        echo '<nav><a href="/">Home</a> <a href="/nation_manager">Nation Manager'.(($pendingJoinCount??0)>0?' ('.(int)$pendingJoinCount.')':'').'</a> <a href="/guide">Guide</a> ';
        if ($session !== null || ($_COOKIE[WEB_GUEST]??null)==='1') web_button('logout','Logout');
        else echo '<a href="/login">Login</a> <a href="/signup">Create an Account</a>';
        echo '</nav><hr>';
    }
}
function web_end(): void { echo '</body></html>'; }
function web_form(string $action, string $class = ''): void
{
    global $config, $nonce, $session;
    echo '<form method="post" action="/action" class="'.web_e($class).'" data-action="'.web_e($action).'">';
    echo '<input type="hidden" name="action" value="'.web_e($action).'"><input type="hidden" name="csrf" value="'.web_e(rep_csrf_token($config['csrf'],$nonce,$action,$session)).'">';
}
function web_input(string $name,string $label,string $type='text',string $value='',string $autocomplete='off',bool $required=true): void
{
    // Label wraps its control; no duplicated HTML IDs in repeated nation forms.
    echo '<label class="field">'.web_e($label).' <input name="'.web_e($name).'" type="'.web_e($type).'" autocomplete="'.web_e($autocomplete).'" value="'.web_e($value).'"'.($required?' required':'').'></label>';
}
function web_submit(string $label): void { echo '<button type="submit">'.web_e($label).'</button></form>'; }
function web_button(string $action,string $label,?string $confirmation=null): void
{
    web_form($action,'nations-action-form');
    if ($confirmation !== null) echo '<label><input type="checkbox" name="confirm" value="1" required> '.web_e($confirmation).'</label> ';
    web_submit($label);
}
function web_password_fields(): void
{
    web_input('password','Password:','password','','new-password');
    web_input('password2','Retype Password:','password','','new-password');
    echo '<p>Use a unique password, at least 15 characters long (maximum 128 characters and 512 UTF-8 bytes).</p>';
}
function web_network_text(mixed $network): string
{
    if (!is_array($network)) return 'Network authorization unknown.';
    return match ($network['status'] ?? '') {
        'pending' => 'Network authorization pending. This is not confirmation that you can connect.',
        'capacity-exhausted' => 'Network capacity exhausted. Website login succeeded, but no new authorization was granted.',
        'not-authorized' => 'No active network authorization for this address.',
        'applied' => 'Network lease last confirmed applied; game connectivity is not guaranteed.',
        default => 'Network authorization unknown (this lab does not establish a public client IPv4).',
    };
}
function web_color(mixed $value): string { return in_array($value,WEB_COLORS,true) ? 'color-'.$value : 'color-black'; }
const WEB_COLOR_HEX = ['black'=>'000000','dark_blue'=>'0000AA','dark_green'=>'00AA00','dark_aqua'=>'00AAAA','dark_red'=>'AA0000','dark_purple'=>'AA00AA','gold'=>'FFAA00','gray'=>'AAAAAA','dark_gray'=>'555555','blue'=>'5555FF','green'=>'55FF55','aqua'=>'55FFFF','red'=>'FF5555','light_purple'=>'FF55FF','yellow'=>'FFFF55','white'=>'FFFFFF'];
function web_color_input(string $selected='black'): void
{
    echo '<label class="field nation-color-picker">Display Color: <select name="color">';
    foreach (WEB_COLORS as $color) echo '<option value="'.web_e($color).'"'.($selected===$color?' selected':'').'>'.web_e(ucwords(str_replace('_',' ',$color)).' (#'.WEB_COLOR_HEX[$color].')').'</option>';
    echo '</select> <span class="nation-color-swatch" aria-hidden="true"></span></label>';
}
function web_login(): void
{
    web_start('Login',false);
    echo '<h1>Login</h1><p>In order to join this server, you must both be whitelisted (see the Discord) and then log in to this website on the same network you are playing on.</p><p>This website also lets you manage and interact with the server, including joining and leaving a nation and checking server status.</p><hr>';
    web_form('login'); web_input('username','Username:','text','','username'); web_input('password','Password:','password','','current-password'); echo '<p class="forgot-password"><a href="/recovery">Forgot password?</a></p>'; web_submit('Login');
    echo '<div class="login-links">Don’t have an account? <a href="/signup">Create an Account</a> or '; web_button('guest','Continue As Guest');
    echo '</div>'; web_end();
}
function web_signup(): void
{
    web_start('Signup',false);
    echo '<h1>Signup</h1><p>It’s preferable to use your in-game username, but not required as you can link your username later.</p><p>For your security, use a different password than you use elsewhere. This is still just a personal project.</p><hr>';
    web_form('signup'); web_input('username','Username:','text','','username'); web_password_fields(); web_submit('Sign Up');
    echo '<p>Already have an account? <a href="/login">Go To Login</a></p>'; web_end();
}
function web_token_page(string $kind): void
{
    $reset = $kind === 'reset';
    web_start($reset?'Password Reset':'Minecraft Verification',false);
    echo $reset ? '<h1>Password Reset</h1><p>Set a new password for the website account for which this private one-time setup or recovery link was issued. The token identifies the account, regardless of which account is currently signed in. If you did not request this link or receive it from the owner for your account, do not use it.</p>' : '<h1>Minecraft Verification</h1><p>Confirm the Minecraft identity for your current website account. You must be signed into the account that requested the link.</p>';
    // Fragment never reaches the HTTP server. JS strips it and inserts it into POST form fields.
    echo '<p>If the token was not filled in automatically, paste it from your private link.</p>';
    web_form($reset?'reset':'minecraft_confirm'); web_input('token','One-time token:','password');
    if ($reset) web_password_fields();
    web_submit($reset?'Reset Password':'Confirm Minecraft Link');
    if ($reset) { web_form('reset_check'); web_input('token','Check token (optional):','password'); web_submit('Check validity'); }
    echo '<p><a href="/login">Login</a> · <a href="/">Home</a></p><script src="/assets/token.js" defer></script>'; web_end();
}
function web_home(array $status, ?array $network, array $sync, ?string $notice): void
{
    global $me, $welcomeColor;
    web_start('Home');
    echo '<h1>This is the REP Home Page</h1><p>Welcome <b class="'.web_e(web_color($welcomeColor??null)).'">'.web_e($me['username']??'Guest').'</b>! '.($me===null?'(Note that signing in as Guest is view-only and turns off certain website features.)':'').'</p>';
    echo '<img class="rotate-on-hover" src="/assets/server-icon.png" alt="Roma Et Plus server icon" width="64" height="64"><p id="status">Server Status: '.web_e(in_array($status['status']??null,['online','offline','unknown'],true)?$status['status']:'unknown').'</p><p><a href="/">Refresh</a></p>';
    if ($notice!==null) echo '<p role="status">'.web_e($notice).'</p>';
    if ($me!==null) {
        echo '<p id="network" data-pending="'.(($network['status']??'')==='pending'?'yes':'no').'">'.web_e(web_network_text($network)).'</p><script src="/assets/network.js" defer></script>';
        if (isset($network['expiresAt'])) echo '<p>Desired lease expires: '.web_e($network['expiresAt']).' UTC</p>';
        echo '<h2>Integration status (global)</h2><ul>';
        foreach ($sync as $item) echo '<li>'.web_e($item['service']??'unknown').': '.web_e($item['status']??'unknown').'</li>';
        echo '</ul><p>Website changes are saved independently of external synchronization.</p><hr><p>You can verify your Discord and Minecraft usernames below. Read more in the <a href="/guide#Verifying">Guide</a>.</p>';
        foreach (['discord'=>'Discord','minecraft'=>'Minecraft'] as $kind=>$label) {
            $linked=$me[$kind.'Username']??null;
            echo '<h2>'.web_e($label).'</h2>';
            if (is_string($linked)) {
                echo '<p>Linked as <b>'.web_e($linked).'</b>. Unlink before changing accounts.</p>';
                web_button($kind.'_unlink','Unlink '.$label,'I want to unlink this account.');
            } else {
                echo '<p>Your '.web_e($label).' account is currently not verified.</p>';
                if ($kind==='minecraft') echo '<p>Be online to receive the private link. Delivery requires a managed Minecraft integration.</p>';
                web_form($kind.'_challenge'); web_input($kind.'Username',$label.' Username:'); web_submit($kind==='discord'?'Generate new Discord verification token':'Send verify link');
                web_button($kind.'_cancel','Cancel outstanding challenge');
            }
        }
    } else echo '<hr><p>Guests cannot join the server or manage nations. Please <a href="/login">Login</a> or <a href="/signup">Create an Account</a>.</p>';
    web_end();
}
function web_member(array $member): string
{
    $names = [];
    foreach (['minecraftUsername'=>'MC','discordUsername'=>'Discord'] as $key=>$label) if (is_string($member[$key]??null)) $names[]=$label.': '.$member[$key];
    return web_e($member['username']??'') . ($names ? ' ('.web_e(implode(', ',$names)).')' : '');
}
function web_nation(array $nation,bool $detail): void
{
    global $me, $pendingJoinCount;
    $id=(int)$nation['id']; $own=($me['nationId']??null)===$id; $leader=$own&&($me['id']??null)===$nation['leaderId'];
    $class=web_color($nation['color']??null).($own?' own':'');
    echo '<section class="nation"><h2 class="'.web_e($class).'">'.($own?'*':'').web_e($nation['displayName']).' '.($nation['inviteOnly']?'🔒':'🔓').'</h2><p>Identifier: '.web_e($nation['identifier']).' · '.($nation['inviteOnly']?'Invite Only':'Open Invite').'</p>';
    echo '<p>Global Minecraft: '.web_e($nation['sync']['minecraft']??'unknown').' · Discord: '.web_e($nation['sync']['discord']??'unknown').'</p>';
    if (!$detail) echo '<p><a href="/nation_view?id='.$id.'">View nation / manage'.($leader&&($pendingJoinCount??0)>0?' ('.(int)$pendingJoinCount.')':'').'</a></p>';
    $requests=$nation['requests']??[];
    $pending=$me!==null&&in_array($me['id'],array_column($requests,'id'),true);
    if ($detail&&$me!==null) {
        if ($leader) {
            web_form('update:'.$id); web_input('displayName','Display Name:','text',$nation['displayName'],'off',false); web_color_input($nation['color']); web_submit('Save settings');
            if ($nation['inviteOnly']) web_button('open:'.$id,'Make Open Invite','Accept all eligible pending applicants.');
            else web_button('close:'.$id,'Make Invite Only');
            web_button('delete:'.$id,'Delete nation','I understand this removes all memberships and requests.');
        } elseif ($own) web_button('leave:'.$id.':'.$me['id'],'Leave');
        elseif ($me['nationId']===null) {
            if (!$nation['inviteOnly']) web_button('join:'.$id,'Join');
            elseif (!$pending) { echo '<p>Sending a new join request cancels any existing request to another nation.</p>'; web_button('apply:'.$id,'Send Join Request'); }
            else web_button('cancel:'.$id.':'.$me['id'],'Cancel Join Request');
        }
    }
    foreach ($nation['members'] as $member) {
        $uid=(int)$member['id']; $isLeader=$uid===$nation['leaderId']; $self=($me['id']??null)===$uid;
        echo '<div class="member"><span class="'.web_e(web_color($nation['color']??null).($self?' own':'').($isLeader?' leader':'')).'">'.($self?'*':'').web_member($member).($isLeader?' (Leader)':'').'</span> ';
        if ($detail&&$leader&&!$isLeader) { web_button('kick:'.$id.':'.$uid,'Kick'); web_button('transfer:'.$id.':'.$uid,'Make Leader','Transfer leadership to this member.'); }
        echo '</div>';
    }
    if ($detail&&$leader) {
        echo '<h3>Join Requests:</h3>';
        if (!$requests) echo '<p>No pending requests.</p>';
        foreach ($requests as $request) { $uid=(int)$request['id']; echo '<div>'.web_member($request).' '; web_button('accept:'.$id.':'.$uid,'Accept'); web_button('reject:'.$id.':'.$uid,'Reject'); echo '</div>'; }
    }
    echo '</section><hr>';
}
function web_roster(array $nations,int $page,bool $more,bool $detail=false): void
{
    global $me, $welcomeColor;
    web_start('Nation Manager'); echo '<h1>Nation Manager</h1><p>Welcome to the REP Nation Manager, <b class="'.web_e(web_color($welcomeColor??null)).'">'.web_e($me['username']??'Guest').'</b>!</p><p>Read more in the <a href="/guide#Nation_Manager">Guide</a>.</p><hr>';
    if ($detail) echo '<p><a href="/nation_manager">All nations</a></p>';
    foreach ($nations as $nation) web_nation($nation,$detail);
    if (!$nations) echo '<p>No nations on this page.</p>';
    if (!$detail) {
        if ($page>1) echo '<a href="/nation_manager?page='.($page-1).'">Previous</a> ';
        if ($more && $page<10000) echo '<a href="/nation_manager?page='.($page+1).'">Next</a>';
        if ($me!==null&&$me['nationId']===null) {
            echo '<div class="create-box"><h3>Create new nation:</h3><hr>';
            web_form('nation_create'); web_input('identifier','Canonical identifier:'); web_input('displayName','Display name:','text','','off',false); web_color_input(); echo '<label><input type="checkbox" name="inviteOnly" value="1"> Invite Only</label><p>Sending a new join request replaces any existing request.</p>'; web_submit('Create'); echo '</div>';
        }
    }
    web_end();
}
