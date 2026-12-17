// One streaming model call per turn, with no automatic tool execution: the loop runs the tools itself. Retries are
// ours: rate limits, server errors and network failures get exponential backoff with jitter, honour Retry-After, and
// stop after 3 attempts. Once text has streamed, an error ends the turn with a message rather than retrying (pi-ai's
// model), except a reply cut off part way (`isBrokenStream`: Command Center restarting for a deploy, or the connection
// dropping). The caller goes on from that one when what it wrote is worth keeping (`canContinue`); otherwise it is asked
// again from the start, after `onRestart` takes back what was shown. Claude's thinking comes back sealed (a signature
// only Anthropic reads) and is handed on in `order`, to be sent back as it came: without it the model thinks the same
// things through again at every step. No other provider's reasoning is kept.
import { jsonSchema, streamText, tool } from 'ai';
import type { JSONSchema7, ModelMessage, ToolSet } from 'ai';
import { providerOptionsFor } from './providers';
import type { ChatModel } from './providers';
import type { WireEffort } from './catalogue';
import {
  errorText,
  getApiCallStatusCode,
  isBrokenStream,
  isRetryable,
  refusesThinking,
  retryAfterMs,
  unwrapError,
} from './errors';
import { MIN_OUTPUT_LIMIT, OUTPUT_LIMIT_NAMES } from './catalogue';
import { isContextOverflow, statedContextLimit } from './overflow';
import { withSlot } from './limiter';

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Reasoning tokens, counted inside `output` as the providers count them. */
  reasoning?: number;
  cost?: number;
}

export interface ToolDefinition {
  description: string;
  /** JSON Schema of the arguments. */
  parameters: unknown;
}

export interface ToolCallRequest {
  toolCallId: string;
  toolName: string;
  input: unknown;
  /** The SDK could not parse or validate the call (unknown tool, bad JSON, schema mismatch). */
  invalid?: string;
  /** Provider metadata to send back with the call in history (Gemini 3's thought signature). */
  providerOptions?: Record<string, unknown>;
}

export type TurnFinish =
  'stop' | 'length' | 'tool-calls' | 'content-filter' | 'error' | 'interrupted' | 'other' | 'aborted';

/** One piece of a reply, in the order it came. */
export type ReplyPart =
  /** The model's thinking, sealed by its provider: stored and sent back exactly as it came, never read or shown. */
  | { type: 'thinking'; text: string; providerOptions: Record<string, Record<string, unknown>> }
  | { type: 'text'; text: string }
  | { type: 'tool-call'; toolCallId: string };

export interface TurnResult {
  text: string;
  toolCalls: ToolCallRequest[];
  /** `length`: cut by the output limit. `interrupted`: the connection dropped, and the caller can go on from it. */
  finish: TurnFinish;
  /** The reply's pieces in order; its thinking belongs where it came, before what it led to. */
  order?: ReplyPart[];
  /** What the model was writing when the reply ended. */
  lastIn?: 'thinking' | 'text' | 'call';
  /** Null when the server reported no usage. */
  usage: TokenUsage | null;
  error?: {
    message: string;
    status?: number;
    overflow: boolean;
    /** The context limit a refusal for size stated, when it stated one. */
    limit?: number;
    network?: boolean;
  };
  durationMs: number;
  attempts: number;
  /**
   * The server refused the reasoning option with a 400 that names it, and the request was sent again without it. The
   * caller stops sending the option for the rest of its run.
   */
  reasoningDropped?: boolean;
  /** The server refused None's value and took Low's (`noneRetry`) instead: the model refuses None. */
  noneRefused?: boolean;
  /** The server refused the images, and the request was sent again with each replaced by a note. */
  imagesDropped?: boolean;
  /** The SDK dropped the reasoning option itself, with a warning and no error. */
  reasoningIgnored?: boolean;
  /** The server refused the output limit, and took this one, halved from it, instead. */
  outputLimit?: number;
  /** The server refused the thinking sent back, and the request was sent again without it. */
  thinkingRefused?: boolean;
}

export interface RetryPolicy {
  attempts: number;
  baseMs: number;
  maxMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { attempts: 3, baseMs: 1000, maxMs: 30_000 };

/** A tool call's arguments while they arrive. */
export interface StreamingToolInput {
  toolCallId: string;
  toolName: string;
  /** The JSON of the arguments so far, which may stop part way. */
  json: string;
}

/** A call to any tool while its arguments arrive: how they begin, and how long they are so far. */
export interface WrittenCall {
  toolName: string;
  head: string;
  chars: number;
}

/** How much of a call's arguments `WrittenCall.head` holds. */
const HEAD_CHARS = 200;

export interface TurnRequest {
  chat: ChatModel;
  system: string;
  messages: ModelMessage[];
  tools?: Record<string, ToolDefinition>;
  /** Only these tools may be called, e.g. `done` alone for the salvage call. */
  toolChoice?: 'auto' | 'none' | 'required';
  maxOutputTokens?: number;
  /** The SDK's reasoning option, from the send rule; left out when undefined. */
  reasoning?: WireEffort;
  /** When `reasoning` is None's value: Low's, to try once if the server refuses None. */
  noneRetry?: WireEffort;
  /** False for Test models's probes: a refusal comes back as the error, with nothing sent again. */
  fallback?: false;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  /**
   * The arguments of a call to one of `tools` as they stream, as the JSON so far (done's summary, shown as it is
   * written). Once one has been passed on, an error ends the turn rather than retrying, as with text.
   */
  onToolInput?: { tools: readonly string[]; update(input: StreamingToolInput): void };
  /**
   * Any call as it is written, to say what the model is doing. It shows nothing of the call, so a reply that fails
   * after it can still be asked again.
   */
  onWriting?: (call: WrittenCall) => void;
  /**
   * A reply cut off part way is asked again from the start: what `onTextDelta`, `onToolInput` and `onWriting` passed on
   * of it is to be taken back. Its tool calls never ran: the loop runs a reply's calls only once it has ended well.
   */
  onRestart?: () => void;
  /**
   * Whether what has been passed on of the reply so far is worth going on from. When it is, a reply cut off part way
   * comes back as `interrupted`, with what there was, instead of being asked again from the start.
   */
  canContinue?: () => boolean;
  retry?: RetryPolicy;
  /** For tests: how a retry waits. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export function toToolSet(tools: Record<string, ToolDefinition>): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      name,
      tool({ description: t.description, inputSchema: jsonSchema(t.parameters as JSONSchema7) }),
    ]),
  );
}

function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function backoffMs(attempt: number, policy: RetryPolicy, error: unknown, random = Math.random): number {
  const asked = retryAfterMs(error);
  if (asked !== undefined) return Math.min(asked, policy.maxMs);
  const exp = policy.baseMs * 2 ** (attempt - 1);
  return Math.min(policy.maxMs, exp / 2 + random() * (exp / 2));
}

export function toUsage(usage: {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
  outputTokenDetails?: { reasoningTokens?: number };
  raw?: unknown;
}): TokenUsage | null {
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return null;
  // Cost only when the provider reports it.
  const cost = (usage.raw as { cost?: unknown } | undefined)?.cost;
  const reasoning = usage.outputTokenDetails?.reasoningTokens;
  return {
    input: usage.inputTokens ?? 0,
    output: usage.outputTokens ?? 0,
    cacheRead: usage.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWrite: usage.inputTokenDetails?.cacheWriteTokens ?? 0,
    ...(reasoning ? { reasoning } : {}),
    ...(typeof cost === 'number' && cost >= 0 ? { cost } : {}),
  };
}

/**
 * A 400 that names the reasoning option: the server did not take it, the field or that value. On every kind, because
 * a first-party model can be guessed too.
 */
export function refusesReasoning(status: number | undefined, message: string): boolean {
  return status === 400 && /reasoning|thinking|effort/i.test(message);
}

/**
 * A 400 or 422 that names the output limit: the server takes fewer output tokens than were asked, unless the message is
 * a refusal for size, which the caller checks first. No number is read from it, since a stated maximum can include a
 * thinking budget the SDK adds.
 */
export function refusesOutputLimit(status: number | undefined, message: string): boolean {
  return (status === 400 || status === 422) && OUTPUT_LIMIT_NAMES.test(message);
}

/** A 400 that names an image: the model does not take images. */
export function refusesImages(status: number | undefined, message: string): boolean {
  return status === 400 && /image|vision|multimodal/i.test(message);
}

/** The note an image is replaced with when the model refused images. */
export const IMAGE_NOT_SENT = '[An image was here; this model does not take images.]';

const isImagePart = (part: unknown) => {
  const p = part as { type?: string; mediaType?: string };
  return p?.type === 'image' || (p?.type === 'file' && !!p.mediaType?.startsWith('image/'));
};

/** The messages with each image replaced by a short note; null when there was none. */
export function withoutImages(messages: ModelMessage[]): ModelMessage[] | null {
  let found = false;
  const out = messages.map(m => {
    if (!Array.isArray(m.content)) return m;
    const content = (m.content as unknown[]).map(part => {
      if (!isImagePart(part)) return part;
      found = true;
      return { type: 'text', text: IMAGE_NOT_SENT };
    });
    return { ...m, content } as ModelMessage;
  });
  return found ? out : null;
}

/** The messages without the thinking sent back in them; null when there was none. */
export function withoutThinking(messages: ModelMessage[]): ModelMessage[] | null {
  let found = false;
  const out = messages.map(m => {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) return m;
    const content = m.content.filter(part => part.type !== 'reasoning');
    if (content.length === m.content.length) return m;
    found = true;
    return { ...m, content };
  });
  return found ? out : null;
}

/** What Anthropic needs to take a piece of thinking back: its signature, or the text it sent encrypted. */
function seal(metadata: unknown): Record<string, Record<string, unknown>> | null {
  const a = (metadata as { anthropic?: { signature?: unknown; redactedData?: unknown } } | undefined)?.anthropic;
  if (typeof a?.signature === 'string' && a.signature) return { anthropic: { signature: a.signature } };
  if (typeof a?.redactedData === 'string' && a.redactedData) return { anthropic: { redactedData: a.redactedData } };
  return null;
}

/**
 * A reply that has only been thinking for this long when it is cut off goes back to the caller, which asks for less
 * thinking: asked again as it was, it would most likely run into the same wall.
 */
export const LONG_THOUGHT_MS = 300_000;

/** Runs one turn: streams the reply, collects its tool calls, retries before anything streamed. */
export async function streamTurn(request: TurnRequest): Promise<TurnResult> {
  const { maxConcurrent, baseUrl, kind } = request.chat.spec;
  if (!maxConcurrent) return streamTurnNow(request);
  try {
    return await withSlot(`${kind} ${baseUrl ?? ''}`, maxConcurrent, () => streamTurnNow(request), request.signal);
  } catch {
    return { text: '', toolCalls: [], finish: 'aborted', usage: null, durationMs: 0, attempts: 0 };
  }
}

async function streamTurnNow(request: TurnRequest): Promise<TurnResult> {
  const policy = request.retry ?? DEFAULT_RETRY;
  const sleep = request.sleep ?? sleepFor;
  const start = Date.now();
  const tools = request.tools && Object.keys(request.tools).length ? toToolSet(request.tools) : undefined;
  let attempt = 0;
  let reasoning = request.reasoning;
  let reasoningDropped = false;
  let noneRetry = request.noneRetry;
  let noneRefused = false;
  let messages = request.messages;
  let imagesDropped = false;
  let reasoningIgnored = false;
  let maxOutputTokens = request.maxOutputTokens ?? request.chat.spec.maxOutputTokens;
  let outputLimit: number | undefined;
  let thinkingRefused = false;
  for (;;) {
    attempt++;
    const asked = Date.now();
    let text = '';
    let started = false;
    let thought = false;
    let lastIn: TurnResult['lastIn'];
    const toolCalls: ToolCallRequest[] = [];
    const pieces: Array<ReplyPart | { type: 'thinking'; text: string; providerOptions: null }> = [];
    const thoughts = new Map<string, { type: 'thinking'; text: string; providerOptions: ReturnType<typeof seal> }>();
    // Thinking without its seal (cut before it was complete, or another provider's) cannot be sent back.
    const order = () => pieces.filter((p): p is ReplyPart => p.type !== 'thinking' || !!p.providerOptions);
    let finish: TurnFinish = 'other';
    let usage: TokenUsage | null = null;
    let failure: unknown;
    // The arguments streaming for the calls `onToolInput` asked for, by call id.
    const inputs = new Map<string, StreamingToolInput>();
    const written = new Map<string, WrittenCall>();
    try {
      const result = streamText({
        model: request.chat.model,
        system: request.system,
        messages,
        tools,
        toolChoice: tools ? (request.toolChoice ?? 'auto') : undefined,
        maxOutputTokens,
        ...(reasoning ? { reasoning } : {}),
        maxRetries: 0,
        abortSignal: request.signal,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        providerOptions: providerOptionsFor(request.chat, reasoning, thinkingRefused || reasoningDropped) as any,
        onError: () => undefined,
      });
      for await (const part of result.fullStream) {
        switch (part.type) {
          case 'text-start':
            lastIn = 'text';
            pieces.push({ type: 'text', text: '' });
            break;
          case 'text-delta': {
            started = true;
            text += part.text;
            const last = pieces.at(-1);
            if (last?.type === 'text') last.text += part.text;
            else pieces.push({ type: 'text', text: part.text });
            request.onTextDelta?.(part.text);
            break;
          }
          // Thinking alone has shown and done nothing: a reply that fails in it can still be asked again.
          case 'reasoning-start': {
            thought = true;
            lastIn = 'thinking';
            const thinking = { type: 'thinking' as const, text: '', providerOptions: seal(part.providerMetadata) };
            thoughts.set(part.id, thinking);
            pieces.push(thinking as (typeof pieces)[number]);
            break;
          }
          case 'reasoning-delta':
          case 'reasoning-end': {
            thought = true;
            const thinking = thoughts.get(part.id);
            if (!thinking) break;
            if (part.type === 'reasoning-delta') thinking.text += part.text;
            thinking.providerOptions = seal(part.providerMetadata) ?? thinking.providerOptions;
            break;
          }
          case 'tool-input-start':
            lastIn = 'call';
            written.set(part.id, { toolName: part.toolName, head: '', chars: 0 });
            if (part.inputEncoding !== 'text' && request.onToolInput?.tools.includes(part.toolName))
              inputs.set(part.id, { toolCallId: part.id, toolName: part.toolName, json: '' });
            break;
          case 'tool-input-delta': {
            const call = written.get(part.id);
            if (call && part.delta) {
              if (call.head.length < HEAD_CHARS) call.head = (call.head + part.delta).slice(0, HEAD_CHARS);
              call.chars += part.delta.length;
              request.onWriting?.({ ...call });
            }
            const input = inputs.get(part.id);
            if (!input || !part.delta) break;
            started = true;
            input.json += part.delta;
            request.onToolInput?.update({ ...input });
            break;
          }
          case 'tool-call': {
            started = true;
            lastIn = 'call';
            const invalid = 'invalid' in part && part.invalid ? errorText(part.error) : undefined;
            pieces.push({ type: 'tool-call', toolCallId: part.toolCallId });
            toolCalls.push({
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              input: part.input,
              invalid,
              ...(part.providerMetadata ? { providerOptions: part.providerMetadata } : {}),
            });
            break;
          }
          case 'start-step':
            if (part.warnings.some(w => /reasoning|effort|thinking/i.test(JSON.stringify(w)))) reasoningIgnored = true;
            break;
          case 'finish-step':
            usage = toUsage(part.usage);
            break;
          case 'finish':
            finish = part.finishReason;
            usage = usage ?? toUsage(part.totalUsage);
            break;
          case 'abort':
            finish = 'aborted';
            break;
          case 'error':
            failure = part.error;
            break;
        }
      }
    } catch (error) {
      failure = error;
    }
    if (request.signal?.aborted) {
      return { text, toolCalls: [], finish: 'aborted', usage, durationMs: Date.now() - start, attempts: attempt };
    }
    // A connection that closed quietly before the reply's end is the same as one that broke.
    if (failure === undefined && finish === 'interrupted')
      failure = new TypeError('the connection closed before the reply ended');
    if (failure === undefined) {
      const cost = usage && usage.cost === undefined ? await request.chat.takeCost?.() : undefined;
      if (usage && cost !== undefined) usage = { ...usage, cost };
      return {
        text,
        toolCalls,
        finish,
        order: order(),
        ...(lastIn ? { lastIn } : {}),
        usage,
        durationMs: Date.now() - start,
        attempts: attempt,
        ...(thinkingRefused ? { thinkingRefused } : {}),
        ...(reasoningDropped ? { reasoningDropped } : {}),
        ...(noneRefused && !reasoningDropped ? { noneRefused } : {}),
        ...(imagesDropped ? { imagesDropped } : {}),
        ...(reasoningIgnored ? { reasoningIgnored } : {}),
        ...(outputLimit ? { outputLimit } : {}),
      };
    }
    // The same request once more, not counted as an attempt: at Low's value when None's was refused, without the option
    // when a value was refused, or without its images when they were.
    const status = getApiCallStatusCode(failure);
    const fallback = !started && request.fallback !== false;
    // Thinking sent back that the server does not take (its seal broken, or bound to another conversation) is named in
    // the same words as a refused effort, so it is looked at first: the request goes again without it.
    if (
      fallback &&
      request.chat.spec.kind === 'anthropic' &&
      !thinkingRefused &&
      refusesThinking(status, errorText(failure))
    ) {
      thinkingRefused = true;
      messages = withoutThinking(messages) ?? messages;
      attempt--;
      continue;
    }
    if (fallback && reasoning !== undefined && refusesReasoning(status, errorText(failure))) {
      if (noneRetry !== undefined) {
        reasoning = noneRetry;
        noneRetry = undefined;
        noneRefused = true;
      } else {
        reasoning = undefined;
        reasoningDropped = true;
      }
      attempt--;
      continue;
    }
    // A refused output limit: the same request with half the limit, while it is refused, down to the floor.
    if (
      fallback &&
      maxOutputTokens !== undefined &&
      maxOutputTokens > MIN_OUTPUT_LIMIT &&
      refusesOutputLimit(status, errorText(failure)) &&
      !isContextOverflow(failure)
    ) {
      maxOutputTokens = Math.max(MIN_OUTPUT_LIMIT, Math.floor(maxOutputTokens / 2));
      outputLimit = maxOutputTokens;
      attempt--;
      continue;
    }
    const stripped = fallback && refusesImages(status, errorText(failure)) ? withoutImages(messages) : null;
    if (stripped) {
      messages = stripped;
      imagesDropped = true;
      attempt--;
      continue;
    }
    // Cut off after something worth keeping, or after a long time of thinking: the caller decides how to go on.
    if (
      request.canContinue &&
      (started || thought) &&
      (isBrokenStream(failure) || isRetryable(failure)) &&
      (request.canContinue() || (!started && Date.now() - asked >= LONG_THOUGHT_MS))
    ) {
      await sleep(backoffMs(1, policy, failure), request.signal);
      const aborted = !!request.signal?.aborted;
      return {
        text,
        toolCalls: aborted ? [] : toolCalls,
        finish: aborted ? 'aborted' : 'interrupted',
        order: order(),
        ...(lastIn ? { lastIn } : {}),
        usage,
        durationMs: Date.now() - start,
        attempts: attempt,
        ...(thinkingRefused ? { thinkingRefused } : {}),
        ...(reasoningDropped ? { reasoningDropped } : {}),
        ...(imagesDropped ? { imagesDropped } : {}),
        ...(outputLimit ? { outputLimit } : {}),
      };
    }
    // Cut off part way (Dec 8 2026: two of Marlon's answers ended "Failed to process successful response" when Command
    // Center restarted for a deploy): asked again from the start, the new server answering.
    if (attempt < policy.attempts && isBrokenStream(failure)) {
      if (started || written.size) request.onRestart?.();
      await sleep(backoffMs(attempt, policy, failure), request.signal);
      if (request.signal?.aborted) {
        return { text: '', toolCalls: [], finish: 'aborted', usage, durationMs: Date.now() - start, attempts: attempt };
      }
      continue;
    }
    if (!started && attempt < policy.attempts && isRetryable(failure)) {
      if (written.size) request.onRestart?.();
      await sleep(backoffMs(attempt, policy, failure), request.signal);
      if (request.signal?.aborted) {
        return { text, toolCalls: [], finish: 'aborted', usage, durationMs: Date.now() - start, attempts: attempt };
      }
      continue;
    }
    const overflow = isContextOverflow(failure);
    // A 413 is the server's own request size, not the model's window.
    const limit = overflow && status !== 413 ? statedContextLimit(errorText(failure)) : undefined;
    return {
      text,
      // A reply that failed part way runs none of its calls.
      toolCalls: [],
      finish: 'error',
      usage,
      error: {
        message: errorText(failure),
        status: getApiCallStatusCode(failure),
        overflow,
        ...(limit ? { limit } : {}),
        // fetch rejects with a TypeError when the network fails.
        network: unwrapError(failure) instanceof TypeError,
      },
      durationMs: Date.now() - start,
      attempts: attempt,
      ...(thinkingRefused ? { thinkingRefused } : {}),
      ...(reasoningDropped ? { reasoningDropped } : {}),
      ...(imagesDropped ? { imagesDropped } : {}),
      // A limit the server took before the request failed for another reason is still the server's limit.
      ...(outputLimit && !refusesOutputLimit(status, errorText(failure)) ? { outputLimit } : {}),
    };
  }
}
