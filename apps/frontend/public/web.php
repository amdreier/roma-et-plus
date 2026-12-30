<?php
declare(strict_types=1);
// Phase 5 router; the Phase 1 scaffold remains a separate regression entrypoint.
require __DIR__.'/../src/config.php';
require __DIR__.'/../src/trace.php';
require __DIR__.'/../src/csrf.php';
require __DIR__.'/../src/web-api.php';
require __DIR__.'/../src/web-security.php';
require __DIR__.'/../src/web-actions.php';
require __DIR__.'/../templates/web-layout.php';

$trace=rep_trace();
header('X-Request-ID: '.$trace['requestId']);
header('X-REP-Trace-ID: '.$trace['traceId']);
header('Cache-Control: no-store');
// Fragments are never transmitted; same-origin allows legitimate browser POST Origin/Referer.
header('Referrer-Policy: same-origin');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
$method=$_SERVER['REQUEST_METHOD']??'GET';
// Ignore only the known attribution parameter on reads, never a token or POST query.
if ($method==='GET' && ($_GET['utm_source']??null)==='chatgpt.com') unset($_GET['utm_source']);
$path=parse_url($_SERVER['REQUEST_URI']??'/',PHP_URL_PATH);
$me=null; $session=null;
try {
    // Only known static assets may bypass routing. Never serve the PHP source or a user-selected file.
    if ($method==='GET' && in_array($path,['/assets/rep.css','/assets/token.js','/assets/network.js','/assets/server-icon.png'],true) && $_GET===[]) {
        header('Content-Type: '.match($path) { '/assets/rep.css'=>'text/css; charset=UTF-8', '/assets/server-icon.png'=>'image/png', default=>'text/javascript; charset=UTF-8' });
        readfile(__DIR__.$path); exit;
    }
    if ($method==='GET' && $path==='/health/live') { header('Content-Type: application/json'); echo '{"data":{"status":"ok"}}'; exit; }
    $config=web_config();
    if ($method==='GET' && $path==='/health/ready') {
        web_data($config,$trace,null,'/server/status'); header('Content-Type: application/json'); echo '{"data":{"status":"ok","mode":"lab"}}'; exit;
    }
    if (!in_array($method,['GET','POST'],true) || ($method==='POST' && $path!=='/action')) {
        header('Allow: GET'.($path==='/action'?', POST':'')); throw new RepWebError(405,'METHOD_NOT_ALLOWED');
    }
    $present=$_COOKIE[WEB_SESSION]??null;
    $session=web_token($present);
    if ($method==='POST') {
        if ($_GET!==[] || !preg_match('#^application/x-www-form-urlencoded(?:\s*;.*)?$#i',$_SERVER['CONTENT_TYPE']??'') || (int)($_SERVER['CONTENT_LENGTH']??0)>16384) throw new RepWebError(400,'INVALID_BODY');
        if ($present!==null && $session===null) { web_clear(WEB_SESSION); web_rotate(); throw new RepWebError(401,'SESSION_INVALID'); }
        $result=web_action($config,$trace,$session);
        http_response_code($result['status']??200);
        web_start('Result',false); echo '<h1>Result</h1><p role="status">'.web_e($result['notice']).'</p>';
        if (isset($result['token'])) echo '<p><code id="discord-token">'.web_e($result['token']).'</code></p><p>Expires: '.web_e($result['expiry']).' UTC</p>';
        // next is constructed only by the fixed action table, never by the browser.
        echo '<p><a href="'.web_e($result['next']).'">Continue</a></p>'; web_end(); exit;
    }
    // Reject query tokens; use fragment-only links, and numeric pagination/detail parameters.
    if ($path==='/nation_manager') {
        if (array_diff(array_keys($_GET),['page'])!==[]) throw new RepWebError(400,'INVALID_PARAMETER');
    } elseif ($path==='/nation_view') {
        if (array_keys($_GET)!==['id']) throw new RepWebError(400,'INVALID_PARAMETER');
    } elseif ($_GET!==[]) throw new RepWebError(400,'INVALID_PARAMETER');
    $guest=($_COOKIE[WEB_GUEST]??null)==='1';
    if ($session!==null) {
        try { $me=web_data($config,$trace,$session,'/me'); }
        catch (RepWebError $error) { if ($error->reason!=='SESSION_INVALID') throw $error; $session=null; }
    }
    if ($present!==null && $session===null) {
        web_clear(WEB_SESSION); $nonce=web_rotate(); web_cookie(WEB_GUEST,'1'); $guest=true;
    } else $nonce=web_nonce();
    if ($path==='/login' || $path==='/signup') {
        if ($session!==null) web_redirect('/');
        if ($path==='/login') web_login(); else web_signup(); exit;
    }
    if ($path==='/guestSignIn' || $path==='/logout') {
        web_start($path==='/logout'?'Logout':'Guest',false);
        web_button($path==='/logout'?'logout':'guest',$path==='/logout'?'Logout':'Continue As Guest');
        web_end(); exit;
    }
    if ($path==='/recovery') {
        web_start('Recovery',false); echo '<h1>Password Recovery</h1><p>Request a private reset link while your linked Minecraft account is online. You may also use /reset-password on Discord when that integration is enabled, or contact the owner.</p>';
        web_form('recovery'); web_input('username','Website username:'); web_submit('Request Minecraft recovery'); echo '<p><a href="/login">Login</a></p>'; web_end(); exit;
    }
    if ($path==='/reset_pswd') { web_token_page('reset'); exit; }
    if ($path==='/verify_mc') {
        if ($session===null) throw new RepWebError(401,'SESSION_INVALID'); web_token_page('minecraft'); exit;
    }
    if (!in_array($path,['/','/romaetplus_home','/guide','/nation_manager','/nation_view','/network_status'],true)) throw new RepWebError(404,'NOT_FOUND');
    if ($path==='/network_status') {
        if ($session===null) throw new RepWebError(401,'SESSION_INVALID');
        $network=web_data($config,$trace,$session,'/me/network'); header('Content-Type: application/json');
        echo json_encode(['status'=>$network['status']??'unknown','message'=>web_network_text($network)],JSON_THROW_ON_ERROR); exit;
    }
    if (!$guest && $session===null) web_redirect('/login');
    $welcomeColor=null; $ownNation=null; $pendingJoinCount=0;
    if (isset($me['nationId'])) {
        try {
            $ownNation=web_data($config,$trace,$session,'/nations/'.(int)$me['nationId']);
            $welcomeColor=$ownNation['color']??null;
            if (($ownNation['id']??null)===$me['nationId'] && ($ownNation['leaderId']??null)===$me['id'] && is_array($ownNation['requests']??null)) {
                $pendingJoinCount=count($ownNation['requests']);
            }
        } catch (RepWebError) { /* Cosmetic only; never guess the count. */ }
    }
    if ($path==='/guide') { require __DIR__.'/../templates/web-guide.php'; exit; }
    if ($path==='/nation_view') {
        $id=web_id($_GET['id']); $nation=web_data($config,$trace,$session,'/nations/'.$id); web_roster([$nation],1,false,true); exit;
    }
    if ($path==='/nation_manager') {
        $page=web_id($_GET['page']??'1'); if ($page>10000) throw new RepWebError(400,'INVALID_PARAMETER');
        $data=web_api($config,$trace,$session,'GET','/nations?page='.$page.'&limit=20');
        if (!is_array($data['data']) || !is_bool($data['meta']['hasMore']??null)) throw new RepWebError(503,'BACKEND_UNAVAILABLE');
        web_roster($data['data'],$page,$data['meta']['hasMore']); exit;
    }
    try { $status=web_data($config,$trace,null,'/server/status'); } catch (RepWebError) { $status=['status'=>'unknown']; }
    $network=null; $sync=[];
    if ($session!==null) {
        try { $network=web_data($config,$trace,$session,'/me/network'); $sync=web_data($config,$trace,$session,'/me/sync'); }
        catch (RepWebError $error) { if ($error->reason==='SESSION_INVALID') throw $error; }
    }
    web_home($status,$network,$sync,web_read_notice($config,$session));
} catch (RepWebError $error) {
    if ($error->reason==='SESSION_INVALID') { web_clear(WEB_SESSION); web_rotate(); $session=null; }
    http_response_code($error->status);
    web_start('Request result',false); echo '<h1>Request result</h1><p role="alert">'.web_e(web_message($error)).'</p><p>Request ID: '.web_e($trace['requestId']).'</p><p><a href="/">Home</a> · <a href="/login">Login</a></p>'; web_end();
} catch (Throwable) {
    rep_log($trace,$config['release']??'unknown','web.failure','failure',503);
    http_response_code(503); echo 'Service temporarily unavailable.';
}
