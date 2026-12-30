import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const file = new URL('../.env.phase5', import.meta.url);
if (existsSync(file)) {
  console.log('Existing .env.phase5 left untouched.');
} else {
  const dir = mkdtempSync(join(tmpdir(), 'rep-web-tls-'));
  try {
    const key = join(dir, 'key.pem'),
      cert = join(dir, 'cert.pem'),
      config = join(dir, 'openssl.cnf');
    writeFileSync(
      config,
      '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n',
      { mode: 0o600 },
    );
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-sha256',
        '-days',
        '365',
        '-config',
        config,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    );
    const lines = [
      `PHASE5_CSRF_KEY=${randomBytes(32).toString('hex')}`,
      `PHASE5_TLS_KEY=${readFileSync(key).toString('base64')}`,
      `PHASE5_TLS_CERT=${readFileSync(cert).toString('base64')}`,
    ];
    writeFileSync(file, lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Created private .env.phase5 (local self-signed TLS and CSRF key).');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
