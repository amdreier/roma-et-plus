<?php
declare(strict_types=1);
require __DIR__ . '/../../apps/frontend/src/config.php';
require __DIR__ . '/../../apps/frontend/src/trace.php';
function check(bool $ok): void { if (!$ok) throw new RuntimeException('PHP foundation test failed'); }
putenv('REP_MODE=test');
putenv('REP_RELEASE=0.1.0');
putenv('REP_BACKEND_URL=http://backend:8080');
putenv('REP_FRONTEND_SECRET=' . str_repeat('a', 64));
putenv('REP_FRONTEND_SECRET_FILE');
check(frontend_config()['url'] === 'http://backend:8080');
$a = rep_trace(); $b = rep_trace();
check(strlen($a['traceId']) === 32 && $a['traceId'] !== $b['traceId']);
check(strlen($a['requestId']) === 36 && $a['requestId'] !== $b['requestId']);
putenv('REP_MODE=production');
try { frontend_config(); throw new LogicException('Expected rejection'); } catch (RuntimeException) {}
echo "PHP foundation tests passed.\n";
