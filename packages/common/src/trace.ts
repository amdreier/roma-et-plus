import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';

export interface TraceContext {
  traceId: string;
  spanId: string;
  requestId: string;
  parentSpanId?: string;
}
export const traceStorage = new AsyncLocalStorage<TraceContext>();
const hex = (bytes: number): string => randomBytes(bytes).toString('hex');
const validId = (value: string | undefined): value is string =>
  value !== undefined &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value) &&
  value !== '00000000-0000-0000-0000-000000000000';

export function newTrace(): TraceContext {
  return { traceId: hex(16), spanId: hex(8), requestId: randomUUID() };
}

// Only use incoming headers from an authenticated internal service.
export function receiveTrace(parent?: string, requestId?: string): TraceContext {
  const match = parent?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/);
  const traceId = match?.[1];
  const parentSpanId = match?.[2];
  const result = newTrace();
  if (traceId && parentSpanId && !/^0+$/.test(traceId) && !/^0+$/.test(parentSpanId)) {
    result.traceId = traceId;
    result.parentSpanId = parentSpanId;
  }
  if (validId(requestId)) result.requestId = requestId;
  return result;
}

export function outboundHeaders(context = traceStorage.getStore() ?? newTrace()) {
  return {
    traceparent: `00-${context.traceId}-${context.spanId}-00`,
    'X-Request-ID': randomUUID(),
  };
}
