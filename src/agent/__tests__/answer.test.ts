// A reply that is cut off, by the output limit or by the connection: what was written is kept, the next reply goes on
// from it, and the panel and a reload show one answer. A long answer also goes out in parts, each shown at once.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { APICallError } from 'ai';
import { ScriptedModel, resolveProfile } from '@src/llm';
import type { ProviderKind, ScriptedReply } from '@src/llm';
import { activeBranch, appendEntry, createConversation, getConversation } from '@src/store/conversations';
import { closeDb } from '@src/store/db';
import type { AgentEvent, DisplayEntry } from '@src/ui/protocol';
import { runRows } from '@src/ui/protocol';
import { joinCut } from '@src/ui/join-cut';
import { ANSWER_UNFINISHED, keepWhole, NOT_KEPT_NOTE, ReplyView } from '../answer';
import { firstScreenshot } from '../context';
import { toDisplay } from '../display';
import { conversationMarkdown } from '../export';
import { AgentLoop } from '../loop';
import type { LoopOptions } from '../loop';
import { agentSystemPrompt } from '../prompt';
import { toolsForRun } from '../tools';
import { FakeHost, FakeLayer, ok, receipt } from '../testing/fake-layer';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

/** The connection dropping part way, as fetch reports it. */
const dropped = () => new TypeError('network error');
const clicked = () => new FakeLayer({ click: () => ok('clicked', { receipt: receipt() }) });
const call = (name: string, input: unknown, id: string) => ({ name, input, id });
/** A call whose arguments stop part way: streamed, and never whole. */
const cutCall = (name: string, json: string, id: string) => ({ name, input: json, id, inputChunks: [json] });

/** The panel's side of the events: entries by id in the order they came, and the text streaming now. */
function panel() {
  const entries = new Map<string, DisplayEntry>();
  const updates: Array<{ id: string; text: string }> = [];
  return {
    updates,
    emit(event: AgentEvent) {
      if (event.type === 'message_end') entries.set(event.entry.id, event.entry);
      if (event.type === 'message_update') updates.push({ id: event.id, text: event.text });
    },
    answers: () => texts([...entries.values()]),
  };
}

const texts = (entries: DisplayEntry[]) => entries.flatMap(e => (e.kind === 'assistant' && e.text ? [e.text] : []));

async function setup(script: ScriptedReply[], extra: Partial<LoopOptions> & { kind?: ProviderKind } = {}) {
  // The wait before going on after a dropped connection.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const { kind = 'openai-compatible', ...options } = extra;
  const c = await createConversation({ mode: 'ask' });
  await appendEntry(c.id, { type: 'message', message: { role: 'user', parts: [{ type: 'text', text: 'Write it' }] } });
  const scripted = new ScriptedModel(script);
  const shown = panel();
  const loop = new AgentLoop({
    conversationId: c.id,
    runId: 'r1',
    model: {
      ref: { providerId: 'p', model: 'm' },
      chat: scripted.chat({ kind }),
      profile: resolveProfile({ kind: 'openai-compatible', modelName: 'm' }),
      reasoning: 'none',
    },
    system: 'sys',
    tools: toolsForRun({ vision: false }),
    layer: new FakeLayer(),
    host: new FakeHost(),
    signal: new AbortController().signal,
    emit: shown.emit,
    turnCap: 100,
    ...options,
  });
  const stored = async () => toDisplay(await activeBranch(c.id));
  return { c, loop, scripted, shown, stored, answers: async () => texts(await stored()) };
}

const last = (scripted: ScriptedModel, i: number) => JSON.stringify(scripted.calls[i].prompt.slice(-2));

describe('what is kept of a cut text', () => {
  it('ends at the last finished line or sentence', () => {
    expect(keepWhole('One.\n- Two\n- Thr')).toBe('One.\n- Two\n');
    expect(keepWhole('First sentence. Second sent')).toBe('First sentence. ');
    expect(keepWhole('| a | b |\n| 1 | 2')).toBe('| a | b |\n');
    expect(keepWhole('1. Call Dana.\n2. Write to Har')).toBe('1. Call Dana.\n');
    expect(keepWhole('- 2. Write. Then ca')).toBe('- 2. Write. ');
  });
  it('ends at the last word when no line or sentence ends near, and keeps a text without spaces', () => {
    expect(keepWhole('only some wor')).toBe('only some ');
    expect(keepWhole(`A. ${'word '.repeat(400)}wo`)).toBe(`A. ${'word '.repeat(400)}`);
    expect(keepWhole('没有空格的文字')).toBe('没有空格的文字');
  });
});

describe('joining the rest of a cut answer', () => {
  it('puts it straight after, and takes out words said twice', () => {
    expect(joinCut('- One\n', '- Two')).toBe('- One\n- Two');
    expect(joinCut('Call the client on Monday.\n', 'Call the client on Monday.\nThen write.')).toBe(
      'Call the client on Monday.\nThen write.',
    );
    expect(joinCut('It is an offer. ', 'offer. And more')).toBe('It is an offer. offer. And more');
    expect(joinCut('', 'All of it')).toBe('All of it');
  });
});

describe('a plain answer that was cut off', () => {
  it.each([
    ['by the limit', { text: 'Line one.\nLine two is cu', finish: 'length' as const }],
    ['by the connection', { text: 'Line one.\nLine two is cu', streamError: dropped() }],
    [
      'by the server failing part way',
      {
        text: 'Line one.\nLine two is cu',
        streamError: new APICallError({ message: 'overloaded', url: 'u', requestBodyValues: {}, statusCode: 529 }),
      },
    ],
  ])('%s goes on from its last whole line, as one answer', async (_, cut) => {
    const { loop, scripted, shown, answers } = await setup([cut, { text: 'Line two is whole.\nThe end.' }]);
    expect(await loop.run()).toMatchObject({ status: 'done', outcome: 'success' });
    const whole = 'Line one.\nLine two is whole.\nThe end.';
    expect(shown.answers()).toEqual([whole]);
    expect(await answers()).toEqual([whole]);
    // The same place on the screen, never emptied on the way.
    expect(new Set(shown.updates.map(u => u.id)).size).toBe(1);
    expect(shown.updates.every(u => u.text.startsWith('Line one.'))).toBe(true);
    // The model is sent exactly what was kept, and where to go on.
    const [assistant, note] = scripted.calls[1].prompt.slice(-2);
    expect(assistant).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'Line one.\n' }] });
    expect(JSON.stringify(note)).toContain('Go on from there');
  });

  it('is gone on with three times, and then ends as partial and says it is not complete', async () => {
    const cut = (n: number): ScriptedReply => ({ text: `Part ${n} is here.\nand`, finish: 'length' });
    const { loop, stored, answers, scripted } = await setup([cut(1), cut(2), cut(3), cut(4)]);
    expect(await loop.run()).toMatchObject({ status: 'done', outcome: 'partial', cause: 'cut' });
    expect(scripted.calls).toHaveLength(4);
    expect(await answers()).toEqual(['Part 1 is here.\nPart 2 is here.\nPart 3 is here.\nPart 4 is here.\n']);
    expect((await stored()).at(-1)).toMatchObject({ kind: 'notice', text: ANSWER_UNFINISHED });
  });

  it('keeps a message the user sends meanwhile until the answer is whole', async () => {
    const queue = ['And another thing'];
    const { loop, scripted } = await setup(
      [
        { toolCalls: [call('snapshot', {}, 'a')] },
        { text: 'Line one.\nLine tw', finish: 'length' },
        { text: 'Line two.', toolCalls: [call('snapshot', {}, 'b')] },
        { text: 'Both done.' },
      ],
      { takeSteering: () => (scripted.calls.length === 2 || scripted.calls.length === 3 ? queue.splice(0) : []) },
    );
    await loop.run();
    expect(JSON.stringify(scripted.calls[2].prompt)).not.toContain('And another thing');
    expect(JSON.stringify(scripted.calls[3].prompt)).toContain('And another thing');
  });

  it('cut between two steps goes on with the next step', async () => {
    const layer = clicked();
    const { loop, scripted, answers } = await setup(
      [
        {
          text: 'I found the button.',
          toolCalls: [{ name: 'click', input: {}, inputChunks: ['{"target":'], id: 'a' }],
          streamError: dropped(),
        },
        { toolCalls: [call('click', { target: { ref: 'a1' } }, 'b')] },
        { toolCalls: [call('done', { outcome: 'partial', summary: 'Pressed it.' }, 'd')] },
      ],
      { layer },
    );
    await loop.run();
    expect(last(scripted, 1)).toContain('Go on with the next step');
    expect(layer.calls.filter(x => x.tool === 'click')).toHaveLength(1);
    expect(await answers()).toEqual(['I found the button.', 'Pressed it.']);
  });
});

describe('an answer in done that was cut off', () => {
  const half = '{"outcome":"success","summary":"# Plan\\n\\n1. Call Dana.\\n2. Write to Har';
  const rest = call('done', { outcome: 'success', summary: '2. Write to Harbor Tile.\n3. Rest.' }, 'd2');
  const whole = '# Plan\n\n1. Call Dana.\n2. Write to Harbor Tile.\n3. Rest.';

  it.each([
    ['by the limit', { finish: 'length' as const }],
    ['by the connection', { streamError: dropped() }],
  ])('%s is kept, and the next done holds only the rest', async (_, how) => {
    const { loop, scripted, shown, answers, stored } = await setup([
      { toolCalls: [cutCall('done', half, 'd1')], ...how },
      { text: 'Continuing.', toolCalls: [{ ...rest, inputChunks: [JSON.stringify(rest.input)] }] },
    ]);
    expect(await loop.run()).toMatchObject({ status: 'done', outcome: 'success', summary: whole });
    expect(shown.answers()).toEqual([whole]);
    expect(await answers()).toEqual([whole]);
    expect(new Set(shown.updates.filter(u => u.text).map(u => u.id)).size).toBe(1);
    const [assistant, result] = scripted.calls[1].prompt.slice(-2);
    expect(assistant).toMatchObject({
      content: [{ type: 'tool-call', input: { outcome: 'success', summary: '# Plan\n\n1. Call Dana.\n' } }],
    });
    expect(JSON.stringify(result)).toContain('Call done again');
    // No row of it in the steps: the answer below says as much.
    expect(runRows((await stored()).flatMap(e => (e.kind === 'assistant' ? e.tools : [])))).toEqual([]);
  });

  it('keeps what the model wrote above it', async () => {
    const { loop, shown, answers } = await setup([
      { text: 'Here it is:', toolCalls: [cutCall('done', half, 'd1')], finish: 'length' },
      { toolCalls: [rest] },
    ]);
    await loop.run();
    expect(await answers()).toEqual([`Here it is:\n\n${whole}`]);
    expect(shown.answers()).toEqual(await answers());
  });

  it('takes the rest as plain text too, with the outcome the cut call gave', async () => {
    const { loop, answers, shown, scripted } = await setup(
      [
        { toolCalls: [call('click', { target: { ref: 'a1' } }, 'c')] },
        { toolCalls: [cutCall('done', half.replace('success', 'partial'), 'd1')], finish: 'length' },
        { text: '2. Write to Harbor Tile.\n3. Rest.' },
      ],
      { layer: clicked() },
    );
    expect(await loop.run()).toMatchObject({ status: 'done', outcome: 'partial' });
    expect(scripted.calls).toHaveLength(3);
    expect(await answers()).toEqual([whole]);
    expect(shown.answers()).toEqual([whole]);
  });

  it('goes off the screen when the model goes back to work, and it is told to give the whole answer', async () => {
    const { loop, answers, shown, scripted } = await setup([
      { toolCalls: [cutCall('done', half, 'd1')], finish: 'length' },
      { text: 'One more look first.', toolCalls: [call('snapshot', {}, 's')] },
      { toolCalls: [call('done', { outcome: 'success', summary: whole }, 'd2')] },
    ]);
    expect(await loop.run()).toMatchObject({ summary: whole });
    expect(await answers()).toEqual(['One more look first.', whole]);
    expect(shown.answers()).toEqual(await answers());
    expect(JSON.stringify(scripted.calls[2].prompt)).toContain(NOT_KEPT_NOTE.slice(0, 60));
  });

  it('stays on the screen when the user stops the run there', async () => {
    const stop = new AbortController();
    const { loop, answers } = await setup(
      [
        { toolCalls: [cutCall('done', half, 'd1')], finish: 'length' },
        { text: '', delayMs: 10_000 },
      ],
      { signal: stop.signal },
    );
    setTimeout(() => stop.abort(), 50);
    expect(await loop.run()).toMatchObject({ status: 'stopped' });
    expect(await answers()).toEqual(['# Plan\n\n1. Call Dana.\n']);
  });

  it('is a whole answer when the limit came only after it', async () => {
    const { loop, scripted } = await setup([{ toolCalls: [rest], finish: 'length' }]);
    expect(await loop.run()).toMatchObject({ status: 'done', outcome: 'success' });
    expect(scripted.calls).toHaveLength(1);
  });
});

describe('a long answer in parts', () => {
  const part = (text: string, id: string) => {
    const c = call('answer_part', { text }, id);
    return { ...c, inputChunks: [JSON.stringify(c.input)] };
  };
  const end = { toolCalls: [call('done', { outcome: 'success', summary: 'Both texts are above.' }, 'd')] };

  it('shows each part while the next is written, each from a reply of its own', async () => {
    const { loop, scripted, shown, answers, stored } = await setup([
      { text: 'Two texts.', toolCalls: [part('## Harbor Tile\nHi Dana', 'p1')] },
      { toolCalls: [part('## Northgate\nHi Sam', 'p2')] },
      end,
    ]);
    expect(await loop.run()).toMatchObject({ status: 'done', outcome: 'success', turns: 3 });
    const all = ['Two texts.\n\n## Harbor Tile\nHi Dana', '## Northgate\nHi Sam', 'Both texts are above.'];
    expect(await answers()).toEqual(all);
    expect(shown.answers()).toEqual(all);
    expect(last(scripted, 1)).toContain('shown to the user');
    expect(scripted.calls.every(c => c.maxOutputTokens === scripted.calls[0].maxOutputTokens)).toBe(true);
    expect(runRows((await stored()).flatMap(e => (e.kind === 'assistant' ? e.tools : [])))).toEqual([]);
  });

  it('goes on inside a part that was cut off', async () => {
    const { loop, scripted, shown, answers } = await setup([
      {
        toolCalls: [cutCall('answer_part', '{"text":"## Harbor Tile\\nHi Dana,\\nyour roo', 'p1')],
        streamError: dropped(),
      },
      { toolCalls: [part('your roof is next week.', 'p2')] },
      end,
    ]);
    await loop.run();
    expect(last(scripted, 1)).toContain('Call answer_part again');
    const all = ['## Harbor Tile\nHi Dana,\nyour roof is next week.', 'Both texts are above.'];
    expect(await answers()).toEqual(all);
    expect(shown.answers()).toEqual(all);
  });

  it('is offered to the main agent with its rule, and not to a helper', () => {
    const names = (helper: boolean) => toolsForRun({ vision: false, helper }).map(t => t.name);
    expect(names(false)).toContain('answer_part');
    expect(names(true)).not.toContain('answer_part');
    expect(agentSystemPrompt({ tools: names(false) })).toContain('Give a long answer in parts with answer_part');
    expect(agentSystemPrompt({ tools: names(true) })).not.toContain('answer_part');
  });
});

describe('the model’s thinking', () => {
  const sealed = (text: string, signature: string) => [{ text, signature }];
  const reasoning = (text: string, signature: string) => ({
    type: 'reasoning',
    text,
    providerOptions: { anthropic: { signature } },
  });

  it('goes back to Claude as it came, before what it led to, at every later step', async () => {
    const { loop, scripted, stored, c } = await setup(
      [
        { thinking: sealed('look first', 's1'), text: 'Looking.', toolCalls: [call('snapshot', {}, 'a')] },
        { thinking: sealed('now answer', 's2'), toolCalls: [call('snapshot', {}, 'b')] },
        { toolCalls: [call('done', { outcome: 'success', summary: 'Found it.' }, 'd')] },
      ],
      { kind: 'anthropic' },
    );
    await loop.run();
    const assistants = scripted.calls[2].prompt.filter(m => m.role === 'assistant').map(m => m.content);
    expect(assistants).toMatchObject([
      [reasoning('look first', 's1'), { type: 'text' }, { type: 'tool-call' }],
      [reasoning('now answer', 's2'), { type: 'tool-call' }],
    ]);
    // Each request begins with the one before it, or the thinking would no longer hold.
    for (const i of [1, 2]) {
      const before = scripted.calls[i - 1].prompt;
      expect(scripted.calls[i].prompt.slice(0, before.length)).toEqual(before);
    }
    // It is nobody's to read: not in the panel, nor in what is exported or saved to Command Center (the same entries).
    expect(JSON.stringify(await stored())).not.toContain('look first');
    const conversation = (await getConversation(c.id))!;
    expect(conversationMarkdown(conversation, await activeBranch(c.id))).not.toContain('look first');
  });

  it('is not sent to other providers', async () => {
    const { loop, scripted } = await setup([
      { thinking: sealed('look first', 's1'), toolCalls: [call('snapshot', {}, 'a')] },
      { text: 'Done.' },
    ]);
    await loop.run();
    expect(JSON.stringify(scripted.calls[1].prompt)).not.toContain('look first');
  });

  it('stays with a cut answer, and unsealed thinking at the cut is left out', async () => {
    const { loop, scripted } = await setup(
      [
        { thinking: sealed('plan it', 's1'), text: 'Line one.\nLine tw', finish: 'length' },
        { thinking: [{ text: 'never ended' }], finish: 'length' },
        { text: 'Line two.' },
      ],
      { kind: 'anthropic' },
    );
    await loop.run();
    expect(scripted.calls[1].prompt.at(-2)?.content).toMatchObject([
      reasoning('plan it', 's1'),
      { type: 'text', text: 'Line one.\n' },
    ]);
    expect(JSON.stringify(scripted.calls[2].prompt)).not.toContain('never ended');
  });

  it('keeps screenshots longer with it, and leaves the old ones out several at a time', () => {
    const kept = (n: number, thinking: boolean, size = 10) => n - firstScreenshot(Array(n).fill(size), thinking);
    expect([1, 3, 4, 10].map(n => kept(n, false))).toEqual([1, 3, 3, 3]);
    expect([3, 9, 10, 11, 16, 17].map(n => kept(n, true))).toEqual([3, 9, 3, 4, 9, 3]);
    // Never so many that the request gets too large for Command Center.
    expect(Math.max(...[4, 5, 6, 9].map(n => kept(n, true, 1_500_000)))).toBe(3);
  });
});

describe('saying what is being written', () => {
  const view = () => {
    const events: AgentEvent[] = [];
    const reply = new ReplyView(event => events.push(event), null);
    return { reply, said: () => events.flatMap(e => (e.type === 'writing' ? [e.tool] : [])) };
  };
  const page = '{"tool":"create_page","arguments":{"html":"<h1>';

  it('names a long call once, by Command Center’s own tool when it is one of its', () => {
    const { reply, said } = view();
    for (const chars of [40, 299, 300, 900]) reply.onWriting({ toolName: 'command_center_action', head: page, chars });
    expect(said()).toEqual(['create_page']);
    reply.onWriting({ toolName: 'save_file', head: '{"filename":"a.txt"', chars: 500 });
    reply.onWriting({ toolName: 'command_center_action', head: '{"arguments":{', chars: 500 });
    expect(said()).toEqual(['create_page', 'save_file', 'command_center_action']);
  });

  it('says nothing of a short call, or of text the user already sees', () => {
    const { reply, said } = view();
    reply.onWriting({ toolName: 'click', head: '{"ref":"a1"}', chars: 12 });
    reply.onWriting({ toolName: 'done', head: '{"summary":"', chars: 5_000 });
    reply.onWriting({ toolName: 'answer_part', head: '{"text":"', chars: 5_000 });
    expect(said()).toEqual([]);
  });

  it('takes it back when the reply is asked again', () => {
    const { reply, said } = view();
    reply.restart();
    expect(said()).toEqual([]);
    reply.onWriting({ toolName: 'command_center_action', head: page, chars: 400 });
    reply.restart();
    reply.onWriting({ toolName: 'command_center_action', head: page, chars: 400 });
    expect(said()).toEqual(['create_page', null, 'create_page']);
  });
});
