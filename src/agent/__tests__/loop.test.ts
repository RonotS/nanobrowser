import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ScriptedModel, resolveProfile } from '@src/llm';
import type { ScriptedReply } from '@src/llm';
import { activeBranch, appendEntry, createConversation } from '@src/store/conversations';
import { closeDb } from '@src/store/db';
import type { EntryOf } from '@src/store/types';
import { AgentLoop, personNote } from '../loop';
import type { LoopOptions } from '../loop';
import type { PausePort, PersonUse } from '../ports';
import { toolsForRun } from '../tools';
import { FakeHost, FakeLayer, failed, ok, receipt } from '../testing/fake-layer';

afterEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

async function setup(script: ScriptedReply[], layer = new FakeLayer(), extra: Partial<LoopOptions> = {}) {
  const c = await createConversation({ mode: 'ask' });
  await appendEntry(c.id, {
    type: 'message',
    message: { role: 'user', parts: [{ type: 'text', text: 'Do the task' }] },
  });
  const scripted = new ScriptedModel(script);
  const loop = new AgentLoop({
    conversationId: c.id,
    runId: 'r1',
    model: {
      ref: { providerId: 'p', model: 'm' },
      chat: scripted.chat(),
      profile: resolveProfile({ kind: 'openai-compatible', modelName: 'm' }),
      reasoning: 'none',
    },
    system: 'sys',
    tools: toolsForRun({ disabled: ['hover'], vision: false }),
    layer,
    host: new FakeHost(),
    signal: new AbortController().signal,
    emit: () => undefined,
    turnCap: 100,
    ...extra,
  });
  return { c, loop, layer, scripted };
}

async function results(conversationId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await activeBranch(conversationId)) {
    if (e.type !== 'message' || e.message.role !== 'tool') continue;
    for (const p of e.message.parts) if (p.type === 'tool-result') out[p.toolCallId] = p.text;
  }
  return out;
}

const call = (name: string, input: unknown, id: string) => ({ name, input, id });
const done = (id = 'd') => ({ toolCalls: [call('done', { outcome: 'success', summary: 'All done.' }, id)] });

describe('the loop', () => {
  it('runs a reply’s calls, gives every call a result, and ends with done and its summary', async () => {
    const { c, loop, layer } = await setup([
      { toolCalls: [call('snapshot', {}, 'a'), call('click', { target: { ref: 'a1' } }, 'b')] },
      done(),
    ]);
    const end = await loop.run();
    expect(end).toMatchObject({ status: 'done', outcome: 'success', summary: 'All done.', turns: 2 });
    // Mutations get observe: 'diff'; the model never sets it.
    expect(layer.calls.map(x => [x.tool, x.args.observe])).toEqual([
      ['snapshot', undefined],
      ['click', 'diff'],
    ]);
    const branch = await activeBranch(c.id);
    // An intent for each call, before its result.
    const order = branch.map(e =>
      e.type === 'intent'
        ? `intent ${e.toolCallId}`
        : e.type === 'message'
          ? e.appOwned?.kind === 'header'
            ? 'header'
            : e.message.role
          : e.type,
    );
    expect(order).toEqual([
      'user',
      'header',
      'assistant',
      'intent a',
      'tool',
      'intent b',
      'tool',
      'header',
      'assistant',
      'intent d',
      'tool',
      'assistant',
    ]);
    const last = branch.at(-1) as EntryOf<'message'>;
    expect(last.message.parts[0]).toEqual({ type: 'text', text: 'All done.' });
  });

  it('stores when the run began with each reply, for the activity block', async () => {
    const startedAt = '2026-10-08T10:00:00.000Z';
    const { c, loop } = await setup([{ toolCalls: [call('snapshot', {}, 'a')] }, done()], new FakeLayer(), {
      startedAt,
    });
    await loop.run();
    const replies = (await activeBranch(c.id)).filter(
      (e): e is EntryOf<'message'> => e.type === 'message' && e.message.role === 'assistant',
    );
    // The two model replies; done's summary after them is the run's last entry and carries no meta.
    expect(replies.map(e => e.meta?.runStartedAt)).toEqual([startedAt, startedAt, undefined]);
  });

  it('runs consecutive reads in parallel and mutations in order', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const slowRead = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 20));
      inFlight--;
      return ok('read');
    };
    const layer = new FakeLayer({ find: slowRead, read: slowRead, snapshot: slowRead });
    const { loop } = await setup(
      [
        {
          toolCalls: [
            call('snapshot', {}, 'a'),
            call('find', { name: 'x' }, 'b'),
            call('read', {}, 'c'),
            call('click', { target: { ref: 'a1' } }, 'd'),
            call('click', { target: { ref: 'a2' } }, 'e'),
          ],
        },
        done(),
      ],
      layer,
    );
    await loop.run();
    expect(maxInFlight).toBe(3);
    expect(layer.calls.filter(x => x.tool === 'click').map(x => (x.args.target as { ref: string }).ref)).toEqual([
      'a1',
      'a2',
    ]);
  });

  it.each([
    ['a navigation', ok('nav', { receipt: receipt({ navigation: { url: 'https://x/', kind: 'new-document' } }) })],
    ['a new tab', ok('tab', { receipt: receipt({ newTab: { tabId: 2, url: '' } }) })],
    ['an error', failed('NOT_VISIBLE')],
    ['a pending dialog', ok('d', { receipt: receipt(), pending: [{ kind: 'dialog', detail: 'alert «x»' }] })],
    ['a write card', ok('w', { receipt: receipt({ sensitive: 'submit', confirmedByUser: true, allowedBy: 'user' }) })],
    ['no effect', ok('n', { receipt: receipt({ effect: { verdict: 'none', signals: [] } }) })],
  ])('stops the batch after %s', async (_name, first) => {
    const layer = new FakeLayer({ click: (_a, n) => (n === 0 ? first : ok('second')) });
    const { c, loop } = await setup(
      [
        { toolCalls: [call('click', { target: { ref: 'a1' } }, 'a'), call('click', { target: { ref: 'a2' } }, 'b')] },
        done(),
      ],
      layer,
    );
    await loop.run();
    expect(layer.calls.filter(x => x.tool === 'click')).toHaveLength(1);
    expect((await results(c.id)).b).toMatch(/^skipped: the page changed/);
  });

  it('goes on after no effect when the postcondition was met', async () => {
    const met = ok('m', {
      receipt: receipt({ effect: { verdict: 'none', signals: [] }, postcondition: { status: 'met' } }),
    });
    const layer = new FakeLayer({ click: () => met });
    const { loop } = await setup(
      [
        { toolCalls: [call('click', { target: { ref: 'a1' } }, 'a'), call('click', { target: { ref: 'a2' } }, 'b')] },
        done(),
      ],
      layer,
    );
    await loop.run();
    expect(layer.calls.filter(x => x.tool === 'click')).toHaveLength(2);
  });

  it('skips a later call whose target the diff removed', async () => {
    const removed = ok('r', {
      receipt: receipt(),
      page: {
        tabId: 1,
        url: 'u',
        title: 't',
        rev: 4,
        changed: 'diff',
        diff: { since: 3, ops: [2, { remove: '[a2] button "Delete"' }] },
      },
    });
    const layer = new FakeLayer({ click: () => removed });
    const { c, loop } = await setup(
      [
        { toolCalls: [call('click', { target: { ref: 'a1' } }, 'a'), call('click', { target: { ref: 'a2' } }, 'b')] },
        done(),
      ],
      layer,
    );
    await loop.run();
    expect(layer.calls).toHaveLength(1);
    expect((await results(c.id)).b).toMatch(/^skipped/);
  });

  it('skips calls after a control call', async () => {
    const { c, loop, layer } = await setup([
      {
        toolCalls: [
          call('done', { outcome: 'success', summary: 's' }, 'a'),
          call('click', { target: { ref: 'a1' } }, 'b'),
        ],
      },
    ]);
    const end = await loop.run();
    expect(end.status).toBe('done');
    expect(layer.calls).toHaveLength(0);
    expect((await results(c.id)).b).toMatch(/^skipped: `done` and `ask_user` end a reply/);
  });

  it('fails every call of a reply cut by the output limit', async () => {
    const { c, loop, layer } = await setup([
      { toolCalls: [call('click', { target: { ref: 'a1' } }, 'a')], finish: 'length' },
      done(),
    ]);
    await loop.run();
    expect(layer.calls).toHaveLength(0);
    expect((await results(c.id)).a).toMatch(/cut off by the output limit/);
  });

  it('refuses a switched-off tool and an unknown one at dispatch', async () => {
    const { c, loop, layer } = await setup([
      { toolCalls: [call('hover', { target: { ref: 'a1' } }, 'a')] },
      { toolCalls: [call('eval', { code: '1' }, 'b')] },
      done(),
    ]);
    await loop.run();
    expect(layer.calls).toHaveLength(0);
    const r = await results(c.id);
    expect(r.a).toMatch(/not available in this run/);
    expect(r.b).toMatch(/eval is not available/);
  });

  it('caps a result at 8,000 characters and keeps the end marker', async () => {
    const big = `read · ok\nThe text …\n<<<page-content 0123456789ab site=x>>>\n${'x'.repeat(20_000)}\n<<<end-page-content 0123456789ab>>>`;
    const { c, loop } = await setup(
      [{ toolCalls: [call('read', {}, 'a')] }, done()],
      new FakeLayer({ read: () => ok(big) }),
    );
    await loop.run();
    const text = (await results(c.id)).a;
    expect(text.length).toBeLessThan(8_200);
    expect(text).toContain('<<<end-page-content 0123456789ab>>>');
    expect(text.trim().endsWith('characters.')).toBe(true);
  });

  it('ends with a plain answer when the model calls no tool', async () => {
    const { loop } = await setup([{ text: 'Here is the answer.' }]);
    expect(await loop.run()).toMatchObject({ status: 'done', outcome: 'success', turns: 1 });
  });

  it('stops: the stream is aborted and remaining calls get results', async () => {
    const controller = new AbortController();
    const layer = new FakeLayer({
      click: () => {
        controller.abort();
        return ok('c', { receipt: receipt() });
      },
    });
    const { c, loop } = await setup(
      [{ toolCalls: [call('click', { target: { ref: 'a1' } }, 'a'), call('click', { target: { ref: 'a2' } }, 'b')] }],
      layer,
      { signal: controller.signal },
    );
    expect((await loop.run()).status).toBe('stopped');
    expect((await results(c.id)).b).toMatch(/^aborted/);
  });

  it('skips the rest of the batch when the user sent a message, and delivers it next turn', async () => {
    const queue: string[] = [];
    const layer = new FakeLayer({
      click: () => {
        queue.push('Use the second address instead');
        return ok('c', { receipt: receipt() });
      },
    });
    const { c, loop, scripted } = await setup(
      [
        { toolCalls: [call('click', { target: { ref: 'a1' } }, 'a'), call('click', { target: { ref: 'a2' } }, 'b')] },
        done(),
      ],
      layer,
      {
        takeSteering: () => queue.splice(0),
      },
    );
    loop.hasSteering = () => queue.length > 0;
    await loop.run();
    expect((await results(c.id)).b).toBe('skipped: the user sent a message.');
    const second = scripted.calls[1].prompt.at(-1) as { role: string; content: Array<{ text?: string }> };
    expect(second.role).toBe('user');
    expect(JSON.stringify(second.content)).toContain('Use the second address instead');
    // A question sent while it worked is answered in a part of its own, so it does not look skipped.
    expect(JSON.stringify(second.content)).toContain('while you were working');
  });
});

describe('a page prompt dialog left open by a call', () => {
  it('dismisses the dialog when the user cancels the hand-over', async () => {
    const layer: FakeLayer = new FakeLayer({
      click: () => {
        layer.pending.set(1, [{ kind: 'dialog', detail: 'prompt «What is your name?»' }]);
        return ok(
          'click · [a1] button «Ask my name» · pointer · dispatched\npending dialog: prompt «What is your name?»',
          {
            receipt: receipt(),
          },
        );
      },
      handle_dialog: args =>
        args.accept
          ? failed('USER_STEP', "Answering it is the user's step: nothing was sent.", {
              details: {
                reason: 'prompt',
                target: 'prompt «What is your name?»',
                site: 'localhost:8787',
                hasBrowserHandler: false,
              },
            })
          : ok('handle_dialog · dismissed prompt «What is your name?»'),
    });
    const host = new FakeHost();
    host.answer = 'cancelled';
    const { c, loop } = await setup(
      [
        { toolCalls: [{ name: 'click', input: { target: { ref: 'a1' } }, id: 'k' }] },
        { toolCalls: [{ name: 'done', input: { outcome: 'partial', summary: 'You cancelled.' }, id: 'd' }] },
      ],
      layer,
      { host },
    );
    await loop.run();
    expect(layer.calls.filter(x => x.tool === 'handle_dialog').map(x => x.args.accept)).toEqual([true, false]);
    expect((await results(c.id)).k).toContain("the user cancelled the step and the page's dialog was dismissed");
  });

  it('is handed to the user at once, though the agent never tries to answer it', async () => {
    const layer: FakeLayer = new FakeLayer({
      click: () => {
        // The click opens the page's prompt dialog.
        layer.pending.set(1, [{ kind: 'dialog', detail: 'prompt «What is your name?»' }]);
        return ok(
          'click · [a1] button «Ask my name» · pointer · dispatched\npending dialog: prompt «What is your name?»',
          {
            receipt: receipt(),
          },
        );
      },
      handle_dialog: () =>
        failed('USER_STEP', "Answering it is the user's step: nothing was sent.", {
          details: {
            reason: 'prompt',
            target: 'prompt «What is your name?»',
            site: 'localhost:8787',
            hasBrowserHandler: true,
          },
        }),
      snapshot: () => {
        layer.pending.set(1, []);
        return ok('outline after the user answered');
      },
    });
    const host = new FakeHost();
    const { c, loop } = await setup(
      [
        { toolCalls: [{ name: 'click', input: { target: { ref: 'a1' } }, id: 'k' }] },
        { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: 'Answered by you.' }, id: 'd' }] },
      ],
      layer,
      { host },
    );
    const end = await loop.run();
    expect(host.handovers).toHaveLength(1);
    expect(host.handovers[0]).toMatchObject({
      toolCallId: 'k',
      tabId: 1,
      details: { reason: 'prompt', site: 'localhost:8787' },
    });
    // The click is answered with its receipt, the hand-over and what the page shows now.
    const r = await results(c.id);
    expect(r.k).toContain('click · [a1] button «Ask my name»');
    expect(r.k).toContain(
      "they answered the page's prompt dialog themselves and gave the tab back. The dialog is closed",
    );
    // The dialog line from before the user answered is gone.
    expect(r.k).not.toContain('pending dialog:');
    expect(r.k).toContain('outline after the user answered');
    // The extension's own probe was refused by the layer; no answer reached the page.
    expect(layer.calls.filter(x => x.tool === 'handle_dialog')).toEqual([
      expect.objectContaining({ args: { tabId: 1, accept: true } }),
    ]);
    expect(end.status).toBe('done');
  });

  it('still hands it over when the user answered the dialog before the call returned', async () => {
    // The click returns after the user already answered the dialog: the result still names it, the tab has none.
    const layer = new FakeLayer({
      click: () =>
        ok('click · [a1] button «Ask my name» · pointer · dispatched\npending dialog: prompt «What is your name?»', {
          receipt: receipt(),
        }),
    });
    const host = new FakeHost();
    const { c, loop } = await setup(
      [
        { toolCalls: [{ name: 'click', input: { target: { ref: 'a1' } }, id: 'k' }] },
        { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: 'You answered it.' }, id: 'd' }] },
      ],
      layer,
      { host },
    );
    await loop.run();
    // The run waits for Done in this order too; the card's facts come from the result.
    expect(host.handovers).toHaveLength(1);
    expect(host.handovers[0].details).toMatchObject({ reason: 'prompt', target: 'prompt «What is your name?»' });
    const r = await results(c.id);
    expect(r.k).not.toContain('pending dialog:');
    expect(r.k).toContain(
      "they answered the page's prompt dialog themselves and gave the tab back. The dialog is closed",
    );
  });

  it('leaves an alert or a confirm with the agent', async () => {
    const layer: FakeLayer = new FakeLayer({
      click: () => {
        layer.pending.set(1, [{ kind: 'dialog', detail: 'confirm «Keep going?»' }]);
        return ok('click · dispatched', { receipt: receipt() });
      },
    });
    const host = new FakeHost();
    const { loop } = await setup(
      [
        { toolCalls: [{ name: 'click', input: { target: { ref: 'a1' } }, id: 'k' }] },
        { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: 'ok' }, id: 'd' }] },
      ],
      layer,
      { host },
    );
    await loop.run();
    expect(host.handovers).toHaveLength(0);
    expect(layer.calls.some(x => x.tool === 'handle_dialog')).toBe(false);
  });
});

describe("pages of the company's own apps", () => {
  it('go_to opens the address the map gives, through the layer, and says what the page is', async () => {
    const { c, loop, layer } = await setup(
      [{ toolCalls: [call('go_to', { page: 'churn risk detector' }, 'g')] }, done()],
      new FakeLayer(),
      {
        tools: [
          ...toolsForRun({ disabled: ['hover'], vision: false }),
          { name: 'go_to', source: 'agent', group: 'acting', description: 'Open a page', parameters: {} },
        ],
        findPage: async page => ({
          url: 'https://cc.example/clients?tab=churn-risk',
          text: `go_to · ${page} · opening Churn Risk Detector.`,
        }),
      },
    );
    await loop.run();
    const navigate = layer.calls.find(x => x.tool === 'navigate');
    expect(navigate?.args).toMatchObject({ url: 'https://cc.example/clients?tab=churn-risk', observe: 'diff' });
    expect((await results(c.id)).g).toContain('opening Churn Risk Detector');
  });

  it('go_to opens nothing when the map is not sure which page was meant', async () => {
    const { c, loop, layer } = await setup(
      [{ toolCalls: [call('go_to', { page: 'clients' }, 'g')] }, done()],
      new FakeLayer(),
      {
        tools: [
          ...toolsForRun({ disabled: ['hover'], vision: false }),
          { name: 'go_to', source: 'agent', group: 'acting', description: 'Open a page', parameters: {} },
        ],
        findPage: async () => ({ text: 'go_to · nothing was opened: more than one page could be meant.' }),
      },
    );
    await loop.run();
    expect(layer.calls.some(x => x.tool === 'navigate')).toBe(false);
    expect((await results(c.id)).g).toContain('nothing was opened');
  });

  it('refuses an address that is not a page before anything loads, for navigate and for a new tab', async () => {
    const { c, loop, layer } = await setup(
      [
        { toolCalls: [call('navigate', { url: 'https://cc.example/quality' }, 'n')] },
        { toolCalls: [call('tabs', { action: 'open', url: 'https://cc.example/churn' }, 't')] },
        { toolCalls: [call('navigate', { url: 'https://cc.example/quality-checks' }, 'k')] },
        done(),
      ],
      new FakeLayer(),
      {
        strayAddress: async url =>
          url.endsWith('/quality-checks') ? null : `refused (nothing was opened): no page at ${new URL(url).pathname}.`,
      },
    );
    await loop.run();
    const out = await results(c.id);
    expect(out.n).toContain('no page at /quality');
    expect(out.t).toContain('no page at /churn');
    // Only the real page reached the layer.
    expect(layer.calls.filter(x => x.tool === 'navigate' || x.tool === 'tabs').map(x => x.args.url)).toEqual([
      'https://cc.example/quality-checks',
    ]);
  });
});

describe('the answer as it is written', () => {
  type Event = Parameters<LoopOptions['emit']>[0];
  const streamedDone = (summary: string, chunks: string[], outcome = 'success') => ({
    name: 'done',
    input: { outcome, summary },
    id: 'd',
    inputChunks: chunks,
  });
  /** The text left streaming (shown as being written) once the events have all arrived, as the panel keeps it. */
  const leftStreaming = (events: Event[]) => {
    let streaming: { id: string; text: string } | null = null;
    for (const e of events) {
      if (e.type === 'message_start') streaming = { id: e.id, text: '' };
      if (e.type === 'message_update') streaming = { id: e.id, text: e.text };
      if (e.type === 'message_end' && streaming?.id === e.entry.id) streaming = null;
      if (e.type === 'agent_end') streaming = null;
    }
    return streaming;
  };

  it("streams done's summary under its own id, which the answer keeps, below the text before it", async () => {
    const events: Event[] = [];
    const { c, loop } = await setup(
      [
        {
          text: 'Looking.',
          toolCalls: [streamedDone('All done.', ['{"outcome":"success","summ', 'ary":"All ', 'done."}'])],
        },
      ],
      undefined,
      { emit: e => events.push(e) },
    );
    const end = await loop.run();
    expect(end).toMatchObject({ status: 'done', summary: 'All done.' });
    const starts = events.filter(e => e.type === 'message_start').map(e => (e as { id: string }).id);
    expect(starts).toHaveLength(2);
    const [reply, answer] = starts;
    const texts = events.flatMap(e =>
      e.type === 'message_update' ? [`update ${e.id === answer ? 'answer' : 'reply'} ${e.text}`] : [],
    );
    expect(texts).toEqual(['update reply Looking.', 'update answer All ', 'update answer All done.']);
    // The text before the answer ends first, so it stays where it is; the answer's entry is written under its id.
    const ends = events.flatMap(e => (e.type === 'message_end' && e.entry.kind === 'assistant' ? [e.entry] : []));
    expect(ends.map(e => [e.id === answer ? 'answer' : 'reply', e.text])).toEqual([
      ['reply', 'Looking.'],
      ['reply', 'Looking.'],
      ['answer', 'All done.'],
    ]);
    expect(ends[0].id).toBe(reply);
    const stored = (await activeBranch(c.id)).filter(
      (e): e is EntryOf<'message'> => e.type === 'message' && e.message.role === 'assistant',
    );
    expect(stored.at(-1)).toMatchObject({ id: answer, message: { parts: [{ type: 'text', text: 'All done.' }] } });
    expect(leftStreaming(events.slice(0, -1))).toBeNull();
  });

  it('takes the answer away when done is refused, and the next answer gets an id of its own', async () => {
    const events: Event[] = [];
    const { loop } = await setup(
      [
        // A done that only says what comes next is sent back, so the run goes on.
        {
          toolCalls: [streamedDone('Half. Let me check the page.', ['{"summary":"Half', '. Let me check the page."}'])],
        },
        done(),
      ],
      undefined,
      { emit: e => events.push(e) },
    );
    const end = await loop.run();
    expect(end).toMatchObject({ status: 'done', summary: 'All done.' });
    const half = events.find(e => e.type === 'message_update' && e.text === 'Half') as { id: string };
    const answer = events.findLast(e => e.type === 'message_end' && e.entry.kind === 'assistant') as {
      entry: { id: string; text: string };
    };
    expect(answer.entry).toMatchObject({ text: 'All done.' });
    expect(answer.entry.id).not.toBe(half.id);
    // Taken away before the next turn began, and never written.
    const cleared = events.findIndex(e => e.type === 'message_update' && e.id === half.id && e.text === '');
    const nextTurn = events.findIndex((e, i) => i > cleared && e.type === 'message_start');
    expect(cleared).toBeGreaterThan(-1);
    expect(nextTurn).toBeGreaterThan(cleared);
    expect(events.some(e => e.type === 'message_end' && e.entry.id === half.id)).toBe(false);
  });

  it("streams the salvage call's summary too", async () => {
    const events: Event[] = [];
    const { loop } = await setup(
      [
        { toolCalls: [call('snapshot', {}, 'a')] },
        {
          toolCalls: [
            streamedDone('Stopped early.', ['{"outcome":"partial","summary":"Stopped', ' early."}'], 'partial'),
          ],
        },
      ],
      undefined,
      { emit: e => events.push(e), turnCap: 1 },
    );
    const end = await loop.run();
    expect(end).toMatchObject({ status: 'capped', summary: 'Stopped early.' });
    const streamed = events.find(e => e.type === 'message_update' && e.text === 'Stopped') as { id: string };
    const answer = events.findLast(e => e.type === 'message_end' && e.entry.kind === 'assistant') as {
      entry: { id: string };
    };
    expect(answer.entry.id).toBe(streamed.id);
  });

  it('leaves no half answer when the run is stopped while it is written', async () => {
    const events: Event[] = [];
    const controller = new AbortController();
    const { loop } = await setup(
      [{ toolCalls: [streamedDone('Never finished', ['{"outcome":"success","summary":"Never'])], delayMs: 5000 }],
      undefined,
      {
        signal: controller.signal,
        emit: e => {
          events.push(e);
          if (e.type === 'message_update' && e.text === 'Never') setTimeout(() => controller.abort(), 10);
        },
      },
    );
    const end = await loop.run();
    expect(end.status).toBe('stopped');
    expect(events.at(-1)?.type).toBe('agent_end');
    expect(leftStreaming(events)).toBeNull();
    expect(
      events.some(e => e.type === 'message_end' && e.entry.kind === 'assistant' && e.entry.text.includes('Never')),
    ).toBe(false);
  });
});

describe('the pause when the person uses the page', () => {
  const USE: PersonUse = { how: 'click', tabId: 1 };
  /** A pause the test begins (`begin`) and ends (`goOn`); while it lasts, every call that asks waits. */
  class FakePause implements PausePort {
    #stop = new AbortController();
    #over: Promise<void> | null = null;
    #use: PersonUse | null = null;
    #goOn: () => void = () => undefined;
    readonly asked: boolean[] = [];
    get signal(): AbortSignal {
      return this.#stop.signal;
    }
    begin(use = USE): void {
      this.#over = new Promise(resolve => (this.#goOn = resolve));
      this.#use = use;
      this.#stop.abort();
    }
    goOn(): void {
      this.#over = null;
      this.#stop = new AbortController();
      this.#goOn();
    }
    async enter(pageAction: boolean): Promise<PersonUse | null> {
      this.asked.push(pageAction);
      await this.#over;
      return this.take();
    }
    take(): PersonUse | null {
      if (this.#over) return null;
      const use = this.#use;
      this.#use = null;
      return use;
    }
  }
  const notes = async (conversationId: string) =>
    (await activeBranch(conversationId)).flatMap(e =>
      e.type === 'message' && e.message.role === 'user'
        ? e.message.parts.flatMap(p => (p.type === 'text' && p.text.includes('paused you') ? [p.text] : []))
        : [],
    );

  it('does not run a page action chosen before it, shows the page as it is now, and skips the rest', async () => {
    const pause = new FakePause();
    const layer = new FakeLayer({
      read: () => {
        pause.begin();
        setTimeout(() => pause.goOn(), 5);
        return ok('the order form');
      },
      snapshot: () => ok('heading «Order» · textbox «Name» value «Dana»'),
    });
    const { c, loop } = await setup(
      [
        {
          toolCalls: [
            call('read', {}, 'a'),
            call('click', { target: { ref: 'a1' } }, 'b'),
            call('click', { target: { ref: 'a2' } }, 'c'),
          ],
        },
        done(),
      ],
      layer,
      { pause },
    );
    expect((await loop.run()).status).toBe('done');
    expect(layer.started).toEqual(['read', 'snapshot']);
    const r = await results(c.id);
    expect(r.b).toContain(`not run: ${personNote(USE)}`);
    expect(r.b).toContain('value «Dana»');
    expect(r.c).toMatch(/^skipped/);
    // Its result said it: no note says it again.
    expect(await notes(c.id)).toEqual([]);
  });

  it('breaks into a page action under way, and its result says so with the page after the pause', async () => {
    const pause = new FakePause();
    const controller = new AbortController();
    const layer = new FakeLayer({ snapshot: () => ok('the page after the pause') });
    const original = layer.call.bind(layer);
    layer.call = async (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => {
      if (tool !== 'type') return original(tool, args);
      layer.started.push(tool);
      setTimeout(() => pause.begin({ how: 'type', tabId: 1 }), 1);
      await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve()));
      setTimeout(() => pause.goOn(), 5);
      return failed('CANCELLED', 'The call was cancelled: 3 of 9 characters were sent; the rest was not.');
    };
    const { c, loop } = await setup(
      [{ toolCalls: [call('type', { target: { ref: 'a1' }, text: 'Northgate' }, 'a')] }, done()],
      layer,
      { pause, signal: controller.signal },
    );
    expect((await loop.run()).status).toBe('done');
    expect(layer.started).toEqual(['type', 'snapshot']);
    const { a } = await results(c.id);
    expect(a).toContain('3 of 9 characters were sent');
    expect(a).toContain('interrupted: the user typed on the page in tab 1');
    expect(a).toContain('the page after the pause');
    expect(await notes(c.id)).toEqual([]);
  });

  it('says it in a note at the next turn when no page action was waiting', async () => {
    const pause = new FakePause();
    const layer = new FakeLayer({
      read: () => {
        pause.begin();
        pause.goOn();
        return ok('the order form');
      },
    });
    const { c, loop } = await setup([{ toolCalls: [call('read', {}, 'a')] }, done()], layer, { pause });
    await loop.run();
    const told = await notes(c.id);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('Take a snapshot before acting on it.');
  });

  it('asks before reads and page actions alike, and lets done end the run', async () => {
    const pause = new FakePause();
    const { loop } = await setup(
      [{ toolCalls: [call('read', {}, 'a'), call('click', { target: { ref: 'a1' } }, 'b')] }, done()],
      new FakeLayer(),
      { pause },
    );
    expect((await loop.run()).status).toBe('done');
    expect(pause.asked).toEqual([false, true]);
  });

  it('Stop while it is paused ends the run, and runs nothing more', async () => {
    const pause = new FakePause();
    const controller = new AbortController();
    const layer = new FakeLayer({
      read: () => {
        pause.begin();
        // Stop withdraws the card, which ends the wait.
        setTimeout(() => {
          controller.abort();
          pause.goOn();
        }, 5);
        return ok('the order form');
      },
    });
    const { loop } = await setup(
      [{ toolCalls: [call('read', {}, 'a'), call('click', { target: { ref: 'a1' } }, 'b')] }, done()],
      layer,
      { pause, signal: controller.signal },
    );
    expect((await loop.run()).status).toBe('stopped');
    expect(layer.started).toEqual(['read']);
  });
});
