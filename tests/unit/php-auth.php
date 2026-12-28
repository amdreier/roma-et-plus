<?php
declare(strict_types=1);
require __DIR__ . '/../../apps/frontend/src/csrf.php';
function check(bool $ok): void { if (!$ok) throw new RuntimeException('CSRF test failed'); }
$key = str_repeat('a', 64); $nonce = rep_csrf_nonce(); $origin = 'https://rep.example.com';
$token = rep_csrf_token($key, $nonce, 'login', null);
check(rep_csrf_valid($key,$nonce,$token,'login',null,$origin,$origin,null));
check(rep_csrf_valid($key,$nonce,$token,'login',null,$origin,null,$origin . '/login'));
check(!rep_csrf_valid($key,$nonce,$token,'login',null,$origin,'https://attacker.example', $origin));
check(!rep_csrf_valid($key,$nonce,$token,'login',null,$origin,null,$origin . '.attacker.example/login'));
check(!rep_csrf_valid($key,$nonce,$token,'login',null,$origin,null,null));
check(!rep_csrf_valid($key,$nonce,$token,'logout',null,$origin,$origin,null));
check(!rep_csrf_valid($key,$nonce,$token,'login','session',$origin,$origin,null));
check(!rep_csrf_valid($key,rep_csrf_nonce(),$token,'login',null,$origin,$origin,null));
echo "PHP CSRF primitive tests passed.\n";
