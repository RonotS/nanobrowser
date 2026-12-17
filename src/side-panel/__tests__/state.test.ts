// The panel's streaming slot: one text shown as it is written, replaced by the next, cleared by its own end.
import { describe, expect, it } from 'vitest';
import { INITIAL, reduce } from '../state';
import type { DisplayEntry, PanelEvent, PanelEventBody } from '@src/ui/protocol';

const fold = (bodies: PanelEventBody[]) =>
  bodies.reduce((state, body) => reduce(state, { ...body, seq: 0, conversationId: 'c' } as PanelEvent), INITIAL);
const reply = (id: string, text: string): DisplayEntry => ({
  kind: 'assistant',
  id,
  text,
  at: '2026-12-03T10:00:00.000Z',
  tools: [],
});

describe('the streaming answer', () => {
  it('keeps streaming while the reply before it ends, and becomes its entry at its own end', () => {
    const during = fold([
      { type: 'message_start', id: 'r' },
      { type: 'message_update', id: 'r', text: 'Looking.' },
      { type: 'message_end', entry: reply('r', 'Looking.') },
      { type: 'message_start', id: 'a' },
      { type: 'message_update', id: 'a', text: 'The ans' },
      { type: 'message_end', entry: reply('r', 'Looking.') },
    ]);
    expect(during.streaming).toEqual({ id: 'a', text: 'The ans' });
    expect(during.entries.map(e => e.id)).toEqual(['r']);
    const after = reduce(during, {
      type: 'message_end',
      entry: reply('a', 'The answer.'),
      seq: 0,
      conversationId: 'c',
    });
    expect(after.streaming).toBeNull();
    expect(after.entries.map(e => e.id)).toEqual(['r', 'a']);
  });

  it('shows nothing of an answer taken back, or of one cut off by the end of the run', () => {
    const taken = fold([
      { type: 'message_start', id: 'a' },
      { type: 'message_update', id: 'a', text: 'Half' },
      { type: 'message_update', id: 'a', text: '' },
    ]);
    expect(taken.streaming?.text).toBe('');
    const stopped = fold([
      { type: 'message_start', id: 'a' },
      { type: 'message_update', id: 'a', text: 'Half' },
      { type: 'agent_end', runId: 'r1' },
    ]);
    expect(stopped.streaming).toBeNull();
    expect(stopped.entries).toEqual([]);
  });
});

describe("the run's answer", () => {
  it('is marked while it streams, so the voice can start on it; a note between steps is not', () => {
    const note = fold([
      { type: 'message_start', id: 'n' },
      { type: 'message_update', id: 'n', text: 'Checking the dialer.' },
    ]);
    expect(note.streaming).toEqual({ id: 'n', text: 'Checking the dialer.' });
    const answer = fold([
      { type: 'message_start', id: 'a', answer: true },
      { type: 'message_update', id: 'a', text: 'Northgate had 12', answer: true },
    ]);
    expect(answer.streaming).toEqual({ id: 'a', text: 'Northgate had 12', answer: true });
  });
});

describe('what is being written', () => {
  const begun: PanelEventBody[] = [
    { type: 'message_start', id: 'r' },
    { type: 'writing', tool: 'create_page' },
  ];

  it('holds until the reply is written, asked again or ended', () => {
    expect(fold(begun).writing).toBe('create_page');
    expect(fold([...begun, { type: 'message_update', id: 'r', text: 'I will' }]).writing).toBe('create_page');
    const user: DisplayEntry = { kind: 'user', id: 'u', text: 'Hi', at: '2026-12-17T06:00:00.000Z' };
    expect(fold([...begun, { type: 'message_end', entry: user }]).writing).toBe('create_page');
    expect(fold([...begun, { type: 'message_end', entry: reply('r', '') }]).writing).toBeNull();
    expect(fold([...begun, { type: 'writing', tool: null }]).writing).toBeNull();
    expect(fold([...begun, { type: 'agent_end', runId: 'x' }]).writing).toBeNull();
  });
});
