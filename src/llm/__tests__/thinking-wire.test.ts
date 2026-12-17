// Claude's thinking on the wire, with a mocked fetch that answers as Anthropic does: taken with its seal, sent back
// unchanged, with the API told to leave out a block that no longer fits; and the request sent again without any when
// the server refuses it. A connection that closes before the reply's end is a cut reply, not a finished one.
import { describe, expect, it, vi } from 'vitest';
import type { ModelMessage } from 'ai';
import { refusesThinking } from '../errors';
import { bindsThinking, createModel } from '../providers';
import { LONG_THOUGHT_MS, refusesReasoning, streamTurn } from '../stream';
import type { TurnRequest } from '../stream';

const THOUGHT = [
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Look at ' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'the page.' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SEAL==' } },
  { type: 'content_block_stop', index: 0 },
];
const ANSWER = [
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'It is here.' } },
  { type: 'content_block_stop', index: 1 },
];
const START = {
  type: 'message_start',
  message: {
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'c',
    content: [],
    usage: { input_tokens: 5, output_tokens: 1 },
  },
};
const END = [
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } },
  { type: 'message_stop' },
];

const sse = (events: Array<{ type: string }>) =>
  new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
const refusal = (message: string) =>
  new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });

function anthropic(answers: Response[], modelName = 'claude-opus-5-5') {
  const sent: Array<{ body: Record<string, unknown>; beta: string | null }> = [];
  const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ body: JSON.parse(String(init?.body)), beta: new Headers(init?.headers).get('anthropic-beta') });
    return answers.shift()!;
  }) as unknown as typeof globalThis.fetch;
  const send = (request: Partial<TurnRequest> = {}) =>
    streamTurn({
      chat: createModel({ kind: 'anthropic', modelName, apiKey: 'k' }, { fetch }),
      system: 'S',
      messages: [{ role: 'user', content: 'hi' }],
      reasoning: 'xhigh',
      maxOutputTokens: 128_000,
      sleep: async () => undefined,
      ...request,
    });
  return { send, sent };
}

const withThought: ModelMessage[] = [
  { role: 'user', content: 'hi' },
  {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: 'Look at the page.', providerOptions: { anthropic: { signature: 'SEAL==' } } },
      { type: 'text', text: 'It is here.' },
    ],
  },
  { role: 'user', content: 'and then?' },
];

describe('Claude’s thinking', () => {
  it('comes with its seal, and goes back exactly as it came', async () => {
    const { send, sent } = anthropic([sse([START, ...THOUGHT, ...ANSWER, ...END]), sse([START, ...ANSWER, ...END])]);
    const first = await send();
    expect(first.text).toBe('It is here.');
    expect(first.order).toEqual([
      { type: 'thinking', text: 'Look at the page.', providerOptions: { anthropic: { signature: 'SEAL==' } } },
      { type: 'text', text: 'It is here.' },
    ]);
    await send({ messages: withThought });
    const [, back] = sent[1].body.messages as Array<{ content: unknown[] }>;
    expect(back.content).toEqual([
      { type: 'thinking', thinking: 'Look at the page.', signature: 'SEAL==' },
      { type: 'text', text: 'It is here.' },
    ]);
  });

  it('asks the API to leave out a block that no longer fits, at the full limit and the same effort', async () => {
    const { send, sent } = anthropic([sse([START, ...ANSWER, ...END])]);
    await send();
    expect(sent[0].beta).toContain('thinking-binding-controls-2026-08-01');
    expect(sent[0].body).toMatchObject({
      max_tokens: 128_000,
      thinking: {
        type: 'adaptive',
        display: 'summarized',
        block_binding: { prefix_mismatch_behavior: 'drop_block' },
      },
      output_config: { effort: 'xhigh' },
      cache_control: { type: 'ephemeral' },
    });
  });

  it('sends nothing new to a model that does not bind its thinking', async () => {
    const { send, sent } = anthropic([sse([START, ...ANSWER, ...END])], 'claude-sonnet-5');
    await send({ reasoning: 'high' });
    expect(JSON.stringify(sent[0])).not.toContain('binding');
    expect(
      ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-6'].map(
        bindsThinking,
      ),
    ).toEqual([true, true, true, true, true]);
    expect(
      ['claude-opus-5', 'claude-opus-5-20260401', 'claude-sonnet-4-6', 'claude-fable-5', 'gpt-6'].map(bindsThinking),
    ).toEqual([false, false, false, false, false]);
  });

  it('refused, is left out, and the effort stays', async () => {
    const message = 'messages.1.content.0: Invalid `signature` in `thinking` block';
    const { send, sent } = anthropic([refusal(message), sse([START, ...ANSWER, ...END])]);
    const result = await send({ messages: withThought });
    expect(result).toMatchObject({ text: 'It is here.', thinkingRefused: true, attempts: 1 });
    expect(result.reasoningDropped).toBeUndefined();
    expect(JSON.stringify(sent[1].body.messages)).not.toContain('SEAL');
    expect(sent[1].body).toMatchObject({ output_config: { effort: 'xhigh' } });
    // The other refusals that speak of thinking are about the effort, as before.
    expect(refusesThinking(400, 'adaptive thinking is not supported on this model')).toBe(false);
    expect(refusesReasoning(400, 'adaptive thinking is not supported on this model')).toBe(true);
    expect(refusesThinking(400, '`thinking` or `redacted_thinking` blocks in the latest assistant message')).toBe(true);
  });
});

describe('a connection that closes before the reply has ended', () => {
  const open = [START, ...THOUGHT, ...ANSWER.slice(0, 2)];

  it('is a cut reply: gone on from when there is something to keep', async () => {
    const { send, sent } = anthropic([sse(open)]);
    const result = await send({ canContinue: () => true });
    expect(result).toMatchObject({ finish: 'interrupted', text: 'It is here.', lastIn: 'text' });
    expect(result.order?.map(p => p.type)).toEqual(['thinking', 'text']);
    expect(sent).toHaveLength(1);
  });

  it('is asked again when there is nothing to keep, unless it had been thinking for a long time', async () => {
    const thinking = () => sse([START, ...THOUGHT.slice(0, 3)]);
    const quick = anthropic([thinking(), sse([START, ...ANSWER, ...END])]);
    expect(await quick.send({ canContinue: () => false })).toMatchObject({ text: 'It is here.', attempts: 2 });

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(now).mockReturnValueOnce(now);
    clock.mockReturnValue(now + LONG_THOUGHT_MS);
    const long = anthropic([thinking()]);
    const result = await long.send({ canContinue: () => false });
    clock.mockRestore();
    expect(result).toMatchObject({ finish: 'interrupted', text: '', lastIn: 'thinking', order: [] });
    expect(long.sent).toHaveLength(1);
  });
});
