<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Roma Et Plus — Development</title></head>
<body>
<h1>Roma Et Plus</h1>
<p>Phase 1 development scaffold — not the production website.</p>
<p>Backend: <?= $result['reachable'] ? 'connected' : 'unavailable' ?></p>
<p>Minecraft status: <?= htmlspecialchars($result['status'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?> (mock; no live server queried).</p>
<p>Request ID: <?= htmlspecialchars($trace['requestId'], ENT_QUOTES, 'UTF-8') ?></p>
</body>
</html>
