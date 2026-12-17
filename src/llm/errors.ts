// Errors of provider calls, ported from the current Nanobrowser's src/background/llm/errors.ts, with what retries and
// overflow detection need.
import { APICallError, LoadAPIKeyError, RetryError } from 'ai';

/** The last underlying error of a `RetryError`, or the error itself. */
export function unwrapError(error: unknown): unknown {
  if (RetryError.isInstance(error) && error.lastError !== undefined) return error.lastError;
  return error;
}

export function getApiCallStatusCode(error: unknown): number | undefined {
  const unwrapped = unwrapError(error);
  return APICallError.isInstance(unwrapped) ? unwrapped.statusCode : undefined;
}

export function getApiCallResponseBody(error: unknown): string | undefined {
  const unwrapped = unwrapError(error);
  return APICallError.isInstance(unwrapped) ? unwrapped.responseBody : undefined;
}

export function isMissingApiKeyError(error: unknown): boolean {
  return LoadAPIKeyError.isInstance(unwrapError(error));
}

/**
 * The error's message with its response body, for overflow matching and for the user. A JSON body whose only news is
 * the message the SDK already took from it (AWS's `message` or `Message`, or `error.message`) is left out, so the text
 * does not show twice.
 */
export function errorText(error: unknown): string {
  const unwrapped = unwrapError(error);
  const message = unwrapped instanceof Error ? unwrapped.message : String(unwrapped);
  const body = getApiCallResponseBody(unwrapped);
  if (!body || message.includes(body) || onlyRepeats(body, message)) return message;
  return `${message} ${body}`;
}

/** Whether a JSON body says nothing but the message: that one field, alone, or with nothing else in an `error` object. */
function onlyRepeats(body: string, message: string): boolean {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return false;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
  const fields = Object.entries(json as Record<string, unknown>);
  if (fields.length !== 1) return false;
  const [key, value] = fields[0]!;
  if (key === 'message' || key === 'Message') return value === message;
  if (key === 'error' && value && typeof value === 'object' && !Array.isArray(value)) {
    const inner = Object.entries(value as Record<string, unknown>);
    return inner.length === 1 && inner[0]![0] === 'message' && inner[0]![1] === message;
  }
  return false;
}

/** Rate limits, server errors and network failures are retried; other client errors are not. */
export function isRetryable(error: unknown): boolean {
  const unwrapped = unwrapError(error);
  if (unwrapped instanceof Error && unwrapped.name === 'AbortError') return false;
  if (APICallError.isInstance(unwrapped)) {
    const status = unwrapped.statusCode;
    if (status === undefined) return unwrapped.isRetryable;
    return status === 408 || status === 409 || status === 429 || status >= 500;
  }
  // fetch rejects with a TypeError on network failures.
  return unwrapped instanceof TypeError;
}

/**
 * A reply cut off after the server had begun to answer: the SDK's "Failed to process successful response" (a status
 * in the 200s, the body failing as it was read), or the network failing (fetch's TypeError). The same request can be
 * sent again: nothing of the reply was used.
 */
export function isBrokenStream(error: unknown): boolean {
  const unwrapped = unwrapError(error);
  if (unwrapped instanceof Error && unwrapped.name === 'AbortError') return false;
  if (APICallError.isInstance(unwrapped)) {
    const status = unwrapped.statusCode;
    return status !== undefined && status >= 200 && status < 300;
  }
  return unwrapped instanceof TypeError;
}

/**
 * A 400 about the thinking sent back with the conversation: a block whose signature does not hold, or one bound to
 * another conversation. Anthropic's wording can change, so it is matched loosely; the request then goes without it.
 */
export function refusesThinking(status: number | undefined, message: string): boolean {
  return status === 400 && /signature|block_binding|thinking-binding|thinking`? blocks?\b/i.test(message);
}

/** The delay a `Retry-After` (seconds or a date) or `retry-after-ms` header asks for, in milliseconds. */
export function retryAfterMs(error: unknown, now = Date.now()): number | undefined {
  const unwrapped = unwrapError(error);
  if (!APICallError.isInstance(unwrapped)) return undefined;
  const headers = unwrapped.responseHeaders ?? {};
  const get = (name: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
  const ms = Number(get('retry-after-ms'));
  if (Number.isFinite(ms) && ms >= 0) return ms;
  const value = get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/** A refused request from a local server's CORS or origin check: no status, or 403 with no body. */
export function isOriginRefused(error: unknown): boolean {
  const unwrapped = unwrapError(error);
  if (unwrapped instanceof TypeError) return true;
  return getApiCallStatusCode(unwrapped) === 403;
}

/**
 * What a person reads when a model call fails: one plain sentence for the failures the team has met, Command Center's
 * own words when it refused, and otherwise the provider's message without its JSON body (Aaron, Dec 9 2026, after
 * "The request body is not valid JSON: unexpected end of hex escape at line 1 column 765283 {"type":"error",…}": make
 * the error messages readable). The full text stays in the worker's console.
 */
export function plainError(message: string, status?: number, network?: boolean): string {
  const jsonAt = message.indexOf('{');
  const words = (jsonAt > 0 ? message.slice(0, jsonAt) : message).trim() || message.trim();
  const own = commandCenterWords(jsonAt >= 0 ? message.slice(jsonAt) : '');
  if (own) return own;
  if (/not valid JSON|hex escape|surrogate|invalid unicode/i.test(message)) {
    return "The model couldn't read this chat's last request. Send your message again. If the same thing happens, start a new chat and tell a developer.";
  }
  if (network || /Failed to process successful response|network error|Failed to fetch/i.test(message)) {
    return 'The connection to Command Center dropped while the answer was coming in, and asking again did not work. Send your message again in a moment.';
  }
  if (/credit balance|insufficient[_ ]quota|billing/i.test(message)) {
    return "The company's account with the model provider is out of credit. Tell a developer.";
  }
  if (status === 529 || /overloaded/i.test(message)) {
    return 'The model is overloaded right now. Wait a minute, then send your message again.';
  }
  if (status === 429 || /rate[_ ]?limit/i.test(message)) {
    return 'The model is getting too many requests right now. Wait a minute, then send your message again.';
  }
  if (status !== undefined && status >= 500) {
    return "The model's server had a problem. Send your message again in a moment.";
  }
  return words;
}

/** Command Center's own refusal (`{"error":{"type":"command_center_error","message":…}}`), already in plain words. */
function commandCenterWords(body: string): string | undefined {
  if (!body) return undefined;
  try {
    const json = JSON.parse(body) as { error?: { type?: unknown; message?: unknown } };
    return json.error?.type === 'command_center_error' && typeof json.error.message === 'string'
      ? json.error.message
      : undefined;
  } catch {
    return undefined;
  }
}
