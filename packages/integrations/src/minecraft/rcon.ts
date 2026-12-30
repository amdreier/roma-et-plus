import { createConnection } from 'node:net';

// Vanilla sends command results in multiple packets. Ask for an ordered, distinct
// response AFTER the first result packet; do not use a quiet-period heuristic.
const MAX_PACKET = 16384;
const MAX_RESPONSE = 1024 * 1024;
const MAX_COMMAND = 1400;
export class RconFailure extends Error {
  constructor(
    readonly code: 'BUSY' | 'INPUT' | 'AUTH' | 'PROTOCOL' | 'TRANSPORT' | 'DEADLINE' | 'CANCELLED',
    readonly possiblyExecuted = false,
  ) {
    super(`RCON ${code}`);
  }
}
function packet(id: number, type: number, value: string): Buffer {
  const payload = Buffer.from(value, 'utf8');
  const bytes = Buffer.alloc(payload.length + 14);
  bytes.writeInt32LE(payload.length + 10, 0);
  bytes.writeInt32LE(id, 4);
  bytes.writeInt32LE(type, 8);
  payload.copy(bytes, 12);
  return bytes;
}
export interface RconConfig {
  host: string;
  port: number;
  password: string;
  timeoutMs?: number;
  concurrency?: number;
}
export class RconClient {
  private active = 0;
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  constructor(private readonly config: RconConfig) {
    this.timeoutMs = config.timeoutMs ?? 4000;
    this.concurrency = config.concurrency ?? 2;
    if (
      !/^[a-zA-Z0-9.:-]{1,253}$/.test(config.host) ||
      !Number.isInteger(config.port) ||
      config.port < 1 ||
      config.port > 65535 ||
      !/^[0-9a-f]{64}$/.test(config.password) ||
      !Number.isInteger(this.timeoutMs) ||
      this.timeoutMs < 100 ||
      this.timeoutMs > 10000 ||
      !Number.isInteger(this.concurrency) ||
      this.concurrency < 1 ||
      this.concurrency > 4
    )
      throw new RconFailure('INPUT');
  }
  // Internal typed callers only. Never log a command, a packet or raw feedback.
  async command(command: string, signal?: AbortSignal): Promise<string> {
    if (
      !command ||
      command.includes('\0') ||
      command.includes('\r') ||
      command.includes('\n') ||
      Buffer.byteLength(command) > MAX_COMMAND
    )
      throw new RconFailure('INPUT');
    if (signal?.aborted) throw new RconFailure('CANCELLED');
    if (this.active >= this.concurrency) throw new RconFailure('BUSY');
    this.active++;
    try {
      return await new Promise<string>((resolve, reject) => {
        const socket = createConnection({ host: this.config.host, port: this.config.port });
        let buffered = Buffer.alloc(0),
          size = 0,
          sent = false,
          fence = false,
          settled = false;
        const parts: Buffer[] = [];
        const done = (error?: RconFailure, value?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          socket.destroy();
          // Settle only after the local socket has actually closed.
          socket.once('close', () => (error ? reject(error) : resolve(value ?? '')));
        };
        const fail = (code: RconFailure['code']) => done(new RconFailure(code, sent));
        const abort = () => fail('CANCELLED');
        const timer = setTimeout(() => fail('DEADLINE'), this.timeoutMs);
        signal?.addEventListener('abort', abort, { once: true });
        socket.setNoDelay(true);
        socket.on('error', () => fail('TRANSPORT'));
        socket.on('close', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            reject(new RconFailure('TRANSPORT', sent));
          }
        });
        socket.once('connect', () => {
          if (!settled) socket.write(packet(1, 3, this.config.password));
        });
        socket.on('data', (chunk) => {
          if (settled) return;
          if (!Buffer.isBuffer(chunk)) {
            fail('PROTOCOL');
            return;
          }
          buffered = Buffer.concat([buffered, chunk]);
          while (buffered.length >= 4 && !settled) {
            const length = buffered.readInt32LE(0);
            if (length < 10 || length > MAX_PACKET) {
              fail('PROTOCOL');
              return;
            }
            if (buffered.length < length + 4) return;
            const frame = buffered.subarray(4, length + 4);
            buffered = buffered.subarray(length + 4);
            if (frame.at(-1) !== 0 || frame.at(-2) !== 0) {
              fail('PROTOCOL');
              return;
            }
            const id = frame.readInt32LE(0),
              type = frame.readInt32LE(4),
              body = frame.subarray(8, -2);
            if (!sent) {
              if (id === -1 && type === 2) {
                fail('AUTH');
                return;
              }
              if (id !== 1 || type !== 2 || body.length !== 0) {
                fail('PROTOCOL');
                return;
              }
              sent = true;
              socket.write(packet(2, 2, command));
              continue;
            }
            if (type !== 0) {
              fail('PROTOCOL');
              return;
            }
            if (id === 2) {
              size += body.length;
              if (size > MAX_RESPONSE || parts.length >= 1024) {
                fail('PROTOCOL');
                return;
              }
              parts.push(Buffer.from(body));
              if (!fence) {
                fence = true;
                socket.write(packet(3, 200, ''));
              }
            } else if (id === 3 && fence && body.toString('utf8') === 'Unknown request c8') {
              try {
                done(
                  undefined,
                  new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)),
                );
              } catch {
                fail('PROTOCOL');
              }
            } else {
              fail('PROTOCOL');
              return;
            }
          }
        });
        if (signal?.aborted) abort();
      });
    } finally {
      this.active--;
    }
  }
}
