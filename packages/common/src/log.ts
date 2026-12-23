import { newTrace, traceStorage } from './trace.js';

// Deliberately narrow metadata: never pass a request, body, error object or secret.
export interface LogFields {
  action: string;
  outcome?: 'success' | 'failure' | 'started' | 'pending';
  status?: number;
  durationMs?: number;
  errorCode?: string;
  jobId?: string;
  revision?: string;
  originTraceId?: string;
}
export function createLogger(
  service: string,
  release: string,
  write = (line: string) => console.log(line),
) {
  return (level: 'info' | 'warn' | 'error', fields: LogFields) => {
    const ctx = traceStorage.getStore() ?? newTrace();
    // Explicit allowlist even if called by untyped JS.
    const { action, outcome, status, durationMs, errorCode, jobId, revision, originTraceId } =
      fields;
    write(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        service,
        release,
        traceId: ctx.traceId,
        requestId: ctx.requestId,
        spanId: ctx.spanId,
        parentSpanId: ctx.parentSpanId,
        action,
        outcome,
        status,
        durationMs,
        errorCode,
        jobId,
        revision,
        originTraceId,
      }),
    );
  };
}
