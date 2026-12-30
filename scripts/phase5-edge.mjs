// Test-only TLS gateway. It never accepts public ingress or forwards claimed source IPs.
import { createServer } from 'node:https';
import { request } from 'node:http';
const origin = 'https://localhost:8443';
if (process.env.REP_MODE !== 'test' || process.env.REP_WEB_ORIGIN !== origin)
  throw new Error('Lab only');
const key = Buffer.from(process.env.PHASE5_TLS_KEY ?? '', 'base64');
const cert = Buffer.from(process.env.PHASE5_TLS_CERT ?? '', 'base64');
const stripChatGptTracking = (url) => {
  const index = url.indexOf('?');
  if (index === -1) return url;
  const parts = url.slice(index + 1).split('&');
  const marker = 'utm_source=chatgpt.com';
  if (parts.filter((part) => part === marker).length !== 1) return url;
  const remaining = parts.filter((part) => part !== marker);
  return url.slice(0, index) + (remaining.length ? '?' + remaining.join('&') : '');
};
const safe =
  /^\/(?:|login|signup|guestSignIn|logout|guide|recovery|reset_pswd|verify_mc|romaetplus_home|network_status|action|health\/(?:live|ready)|assets\/(?:rep\.css|token\.js|network\.js|server-icon\.png)|nation_manager(?:\?page=[1-9][0-9]{0,4})?|nation_view\?id=[1-9][0-9]{0,9})$/;
const server = createServer({ key, cert, minVersion: 'TLSv1.2' }, (req, res) => {
  const fail = (status) => {
    if (res.headersSent) res.destroy();
    else {
      res.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('Request rejected.');
    }
  };
  if (req.headers.host !== 'localhost:8443') {
    fail(400);
    return;
  }
  if (!['GET', 'POST'].includes(req.method)) {
    fail(405);
    return;
  }
  if (req.method === 'GET' && typeof req.url === 'string' && !/[\r\n]/.test(req.url))
    req.url = stripChatGptTracking(req.url);
  if (!safe.test(req.url ?? '') || /[\r\n]/.test(req.url ?? '')) {
    fail(404);
    return;
  }
  const length = Number(req.headers['content-length'] ?? 0);
  if (
    req.headers['transfer-encoding'] !== undefined ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > 16384
  ) {
    fail(413);
    return;
  }
  if ((req.method === 'POST') !== (req.url === '/action')) {
    fail(405);
    return;
  }
  if (req.method === 'GET' && length !== 0) {
    fail(400);
    return;
  }
  const headers = { host: 'web:8080', connection: 'close' };
  for (const name of ['content-type', 'content-length', 'cookie', 'origin', 'referer', 'accept'])
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  // No arbitrary proxy destination, forwarded auth, IP headers, or request/response logging.
  const upstream = request(
    { hostname: 'web', port: 8080, path: req.url, method: req.method, headers, timeout: 20000 },
    (reply) => {
      const output = { ...reply.headers };
      delete output.connection;
      delete output['transfer-encoding'];
      delete output['keep-alive'];
      res.writeHead(reply.statusCode ?? 502, output);
      reply.pipe(res);
      reply.on('error', () => res.destroy());
    },
  );
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => fail(502));
  req.on('aborted', () => upstream.destroy());
  res.on('close', () => {
    if (!res.writableEnded) upstream.destroy();
  });
  req.pipe(upstream);
});
server.requestTimeout = 20000;
server.headersTimeout = 5000;
server.maxHeadersCount = 64;
server.listen(8443, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
