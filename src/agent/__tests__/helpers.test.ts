import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ScriptedModel, resolveProfile } from '@src/llm';
import { activeBranch, appendEntry, createConversation } from '@src/store/conversations';
import { closeDb } from '@src/store/db';
import type { Entry } from '@src/store/types';
import { AgentLoop } from '../loop';
import { toDisplay } from '../display';
import { conversationMarkdown } from '../export';
import { historyTranscript } from '../history';
import { kindOf, toolsForRun } from '../tools';
import { FakeHost, FakeLayer } from '../testing/fake-layer';
import {
  checkStartHelper,
  checkTellHelper,
  helperAgentTools,
  helperChatTitle,
  helperEndNote,
  helpersReport,
  jobTitle,
  waitingText,
} from '../helpers';

afterEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

describe('the helper tools (2026-12-03)', () => {
  it('are four, and only check_helpers reads', () => {
    const names = helperAgentTools().map(t => t.name);
    expect(names).toEqual(['start_helper', 'check_helpers', 'tell_helper', 'stop_helper']);
    expect(kindOf('check_helpers', {})).toBe('read');
    for (const name of ['start_helper', 'tell_helper', 'stop_helper']) expect(kindOf(name, {})).toBe('state');
  });

  it('a job needs words; a missing title comes from the job, and both are kept short', () => {
    expect(checkStartHelper({ title: 'x', task: '  ' })).toEqual({
      ok: false,
      reason: 'task is empty: say the whole job.',
    });
    expect(checkStartHelper({ task: 'Find the March spend for the Riverside account in Ads Manager.' })).toEqual({
      ok: true,
      args: {
        title: 'Find the March spend for the Riverside account in Ads Manag…',
        task: 'Find the March spend for the Riverside account in Ads Manager.',
      },
    });
    expect(checkStartHelper({ title: '  March\nspend  ', task: 'Do it.' })).toMatchObject({
      ok: true,
      args: { title: 'March spend' },
    });
    expect(checkStartHelper({ title: 't', task: 'x'.repeat(4_001) })).toMatchObject({ ok: false });
  });

  it('tell_helper needs an id and a message', () => {
    expect(checkTellHelper({ id: 'h1', message: ' Use last month. ' })).toEqual({
      ok: true,
      id: 'h1',
      message: 'Use last month.',
    });
    expect(checkTellHelper({ message: 'x' })).toEqual({ ok: false, reason: 'id is missing.' });
    expect(checkTellHelper({ id: 'h1', message: '' })).toEqual({ ok: false, reason: 'message is empty.' });
  });

  it('check_helpers says what each one is on, what it waits on, and its result', () => {
    expect(helpersReport([])).toBe('check_helpers · this chat has no helpers.');
    const text = helpersReport([
      {
        id: 'h1',
        title: 'March spend',
        status: 'running',
        lastStep: 'cc_read',
        lastReply: 'Looking it up.',
        startedAt: '',
      },
      { id: 'h2', title: 'Assign buyers', status: 'awaiting_user', waitingOn: 'Which buyer?', startedAt: '' },
      { id: 'h3', title: 'Lead count', status: 'done', lastReply: 'Twelve leads came in today.', startedAt: '' },
    ]);
    expect(text).toBe(
      [
        'check_helpers · 3 helpers:',
        '',
        '- h1 · "March spend" · working',
        '  latest step: cc_read',
        '  latest words: Looking it up.',
        '',
        '- h2 · "Assign buyers" · waiting for the user',
        '  waiting on: Which buyer?',
        '',
        '- h3 · "Lead count" · finished',
        '  result: Twelve leads came in today.',
      ].join('\n'),
    );
  });

  it('the main agent gets the end in plain words', () => {
    expect(helperEndNote({ id: 'h3', title: 'Lead count', status: 'done', text: 'Twelve today.' })).toBe(
      'helper h3 ("Lead count") finished.\n\nTwelve today.',
    );
    expect(helperEndNote({ id: 'h3', title: 'Lead count', status: 'failed', text: '' })).toBe(
      'helper h3 ("Lead count") failed. It gave no answer.',
    );
  });

  it('what a helper waits on, by the card it opened', () => {
    expect(waitingText('ask-input', { message: 'Which  buyer?' })).toBe('Which buyer?');
    expect(waitingText('ask-takeover', { message: 'Sign in.' })).toBe('a step in its tab: Sign in.');
    expect(waitingText('write-card', {})).toBe('an OK in its chat');
    expect(waitingText('save-file', {})).toBe('an OK to save a file, in its chat');
    expect(waitingText('paused', { how: 'click' })).toMatch(/^the user, who is using its page/);
  });

  it("a helper chat's title names its job", () => {
    expect(helperChatTitle('March spend')).toBe('Helper: March spend');
    expect(jobTitle(helperChatTitle('March spend'))).toBe('March spend');
    expect(jobTitle('Renamed by the user')).toBe('Renamed by the user');
  });
});

describe("a helper's end in the main chat", () => {
  const card: Entry = {
    id: 'u1',
    parentId: null,
    conversationId: 'c1',
    at: '2026-12-03T10:00:00.000Z',
    type: 'ui',
    kind: 'helper',
    data: { helperId: 'h1', title: 'Lead count', status: 'done', text: 'Twelve leads came in today.', tabId: 7 },
  };

  it('is a card in the panel, a line in the export, and a note in Command Center history', () => {
    expect(toDisplay([card])).toEqual([
      {
        kind: 'helper',
        id: 'u1',
        helperId: 'h1',
        title: 'Lead count',
        status: 'done',
        text: 'Twelve leads came in today.',
        tabId: 7,
        at: '2026-12-03T10:00:00.000Z',
      },
    ]);
    const markdown = conversationMarkdown(
      {
        id: 'c1',
        title: 'Main',
        createdAt: card.at,
        updatedAt: card.at,
        leafId: 'u1',
        mode: 'ask',
        tabs: [],
        status: 'done',
      },
      [card],
    );
    expect(markdown).toContain('> Helper "Lead count" finished: Twelve leads came in today.');
    expect(historyTranscript(toDisplay([card]))).toEqual([
      { kind: 'notice', text: 'Helper "Lead count" finished: Twelve leads came in today.', at: card.at },
    ]);
  });
});

describe("the main agent's notes", () => {
  it("a note that comes in while it works is read at its next step, as the app's note, not the person's words", async () => {
    const c = await createConversation({ mode: 'ask' });
    await appendEntry(c.id, { type: 'message', message: { role: 'user', parts: [{ type: 'text', text: 'Task' }] } });
    const notes = ['helper h1 ("Lead count") finished.\n\nTwelve today.'];
    let given = false;
    const scripted = new ScriptedModel([
      { toolCalls: [{ name: 'check_helpers', input: {}, id: 'c' }] },
      { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: 'Twelve leads today.' }, id: 'd' }] },
    ]);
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
      tools: toolsForRun({ vision: false, agentTools: helperAgentTools() }),
      layer: new FakeLayer(),
      host: new FakeHost(),
      signal: new AbortController().signal,
      emit: () => undefined,
      turnCap: 100,
      agentTool: async () => {
        given = true;
        return { text: 'check_helpers · 1 helper', isError: false };
      },
      // Given once, after the first step.
      takeNotes: () => (given ? notes.splice(0) : []),
    });
    const end = await loop.run();
    expect(end).toMatchObject({ status: 'done', outcome: 'success' });
    const branch = await activeBranch(c.id);
    const note = branch.find(
      e => e.type === 'message' && e.appOwned?.kind === 'notice' && JSON.stringify(e.message).includes('Twelve today'),
    );
    expect(note).toBeTruthy();
    // Not shown as the person's message in the panel.
    expect(toDisplay(branch).filter(e => e.kind === 'user')).toHaveLength(1);
    // And the model read it before its last step.
    const lastRequest = JSON.stringify(scripted.calls.at(-1));
    expect(lastRequest).toContain('Twelve today');
  });
});
