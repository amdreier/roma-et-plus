<?php
declare(strict_types=1);
require __DIR__.'/../../apps/frontend/src/csrf.php';
require __DIR__."/../../apps/frontend/src/web-api.php";
require __DIR__."/../../apps/frontend/src/web-security.php";
require __DIR__.'/../../apps/frontend/templates/web-layout.php';
function verify_notice(bool $condition): void { if (!$condition) throw new RuntimeException('Nation notice test failed'); }
$config=['csrf'=>str_repeat('a',64)]; $nonce=str_repeat('b',64); $session=null;
$me=['id'=>1,'username'=>'ExampleLeader','nationId'=>7]; $welcomeColor='dark_red'; $pendingJoinCount=2;
$nation=['id'=>7,'identifier'=>'example','displayName'=>'Example','color'=>'dark_red','inviteOnly'=>true,'leaderId'=>1,'members'=>[['id'=>1,'username'=>'ExampleLeader']],'requests'=>[['id'=>2,'username'=>'ApplicantA'],['id'=>3,'username'=>'ApplicantB']]];
ob_start(); web_roster([$nation],1,false); $html=ob_get_clean();
verify_notice(str_contains($html,'Nation Manager (2)'));
verify_notice(str_contains($html,'View nation / manage (2)'));
verify_notice(str_contains($html,'<b class="color-dark_red">ExampleLeader</b>'));
$me=['id'=>2,'username'=>'ApplicantA','nationId'=>null]; $welcomeColor=null; $pendingJoinCount=0; $nation['requests']=[];
ob_start(); web_roster([$nation],1,false,true); $html=ob_get_clean();
verify_notice(str_contains($html,'Sending a new join request cancels any existing request to another nation.'));
verify_notice(!str_contains($html,'Nation Manager (2)'));
verify_notice(!str_contains($html,'Join Requests:'));
$me=null;
ob_start(); web_roster([$nation],1,false); $html=ob_get_clean();
verify_notice(!str_contains($html,'Nation Manager (2)'));
verify_notice(!str_contains($html,'View nation / manage (2)'));
echo "PHP nation notice tests passed.\n";
