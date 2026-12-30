<?php
declare(strict_types=1);
require __DIR__.'/../../apps/frontend/src/csrf.php';
require __DIR__.'/../../apps/frontend/src/web-api.php';
require __DIR__.'/../../apps/frontend/src/web-security.php';
require __DIR__.'/../../apps/frontend/templates/web-layout.php';
function check(bool $ok): void { if (!$ok) throw new RuntimeException('PHP web boundary test failed'); }
for ($i=0;$i<100;$i++) {
    $raw=rtrim(strtr(base64_encode(random_bytes(32)),'+/','-_'),'=');
    check(web_token($raw)===$raw);
}
check(web_token(str_repeat('a',43))===null);
check(web_token(['a'])===null);
check(web_id('4294967295')===4294967295);
foreach (['0','-1','01','4294967296','1/2',[]] as $bad) {
    try { web_id($bad); throw new LogicException('Expected invalid ID'); } catch (RepWebError $e) { check($e->status===400); }
}
check(web_e('<img src=x onerror="a">')==='&lt;img src=x onerror=&quot;a&quot;&gt;');
check(web_color('red; background: url(x)')==='color-black');
check(str_contains(web_network_text(['status'=>'pending']),'not confirmation'));
check(str_contains(web_network_text(['status'=>'capacity-exhausted']),'capacity exhausted'));
check(!rep_csrf_valid(str_repeat('a',64),str_repeat('b',64),rep_csrf_token(str_repeat('a',64),str_repeat('b',64),'kick:1:2',null),'kick:1:3',null,'https://localhost:8443','https://localhost:8443',null));
echo "PHP web boundary tests passed.\n";
