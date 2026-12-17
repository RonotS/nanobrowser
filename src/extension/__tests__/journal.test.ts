import { afterEach, describe, expect, it, vi } from 'vitest';
import { Journal } from '../journal';
import type { PanelEvent } from '@src/ui/protocol';

afterEach(() => vi.useRealTimers());

describe('Journal', () => {
  it('numbers events per conversation and sends them to subscribers', () => {
    const journal = new Journal();
    const seen: PanelEvent[] = [];
    journal.subscribe('c1', e => seen.push(e));
    journal.emit('c1', { type: 'run_status', status: 'running' });
    journal.emit('c2', { type: 'run_status', status: 'running' });
    journal.emit('c1', { type: 'run_status', status: 'done' });
    expect(seen.map(e => [e.seq, e.conversationId])).toEqual([
      [1, 'c1'],
      [2, 'c1'],
    ]);
  });

  it('coalesces text updates to about 50 ms and keeps the streaming text apart', () => {
    vi.useFakeTimers();
    const journal = new Journal();
    const seen: PanelEvent[] = [];
    journal.subscribe('c', e => seen.push(e));
    journal.emit('c', { type: 'message_start', id: 'm' });
    for (const text of ['H', 'He', 'Hel', 'Hell', 'Hello'])
      journal.emit('c', { type: 'message_update', id: 'm', text });
    expect(seen.filter(e => e.type === 'message_update')).toHaveLength(0);
    vi.advanceTimersByTime(60);
    const updates = seen.filter(e => e.type === 'message_update');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ text: 'Hello' });
    expect(journal.streaming('c')).toEqual({ id: 'm', text: 'Hello' });
    // Updates are not kept for replay; the streaming text is sent whole instead.
    expect(journal.since('c', 0)!.map(e => e.type)).toEqual(['message_start']);
  });

  it('keeps what is being written until the reply’s entry, for a panel that opens meanwhile', () => {
    const journal = new Journal();
    const at = '2026-12-17T06:00:00.000Z';
    journal.emit('c', { type: 'message_start', id: 'r' });
    journal.emit('c', { type: 'writing', tool: 'create_page' });
    // A helper's card, or a message sent meanwhile, does not end it.
    journal.emit('c', { type: 'message_end', entry: { kind: 'user', id: 'u', text: 'Hi', at } });
    expect(journal.writing('c')).toBe('create_page');
    journal.emit('c', { type: 'message_end', entry: { kind: 'assistant', id: 'r', text: '', at, tools: [] } });
    expect(journal.writing('c')).toBeUndefined();
    journal.emit('c', { type: 'writing', tool: 'create_page' });
    journal.emit('c', { type: 'writing', tool: null });
    expect(journal.writing('c')).toBeUndefined();
    journal.emit('c', { type: 'writing', tool: 'create_page' });
    journal.emit('c', { type: 'agent_end', runId: 'x' });
    expect(journal.writing('c')).toBeUndefined();
  });

  it('keeps streaming through the end of another message, and stops at its own end', () => {
    vi.useFakeTimers();
    const journal = new Journal();
    const seen: PanelEvent[] = [];
    journal.subscribe('c', e => seen.push(e));
    journal.emit('c', { type: 'message_start', id: 'answer' });
    journal.emit('c', { type: 'message_update', id: 'answer', text: 'The ans' });
    // The reply before the answer ends while the answer streams.
    journal.emit('c', {
      type: 'message_end',
      entry: { kind: 'assistant', id: 'reply', text: 'Looking.', at: '2026-12-03T10:00:00.000Z', tools: [] },
    });
    expect(journal.streaming('c')).toEqual({ id: 'answer', text: 'The ans' });
    vi.advanceTimersByTime(60);
    expect(seen.filter(e => e.type === 'message_update')).toMatchObject([{ id: 'answer', text: 'The ans' }]);
    journal.emit('c', { type: 'message_update', id: 'answer', text: 'The answer' });
    journal.emit('c', {
      type: 'message_end',
      entry: { kind: 'assistant', id: 'answer', text: 'The answer.', at: '2026-12-03T10:00:01.000Z', tools: [] },
    });
    expect(journal.streaming('c')).toBeUndefined();
    vi.advanceTimersByTime(60);
    // The pending update was dropped: the end carries the whole text.
    expect(seen.filter(e => e.type === 'message_update')).toHaveLength(1);
  });

  // The voice starts saying the run's answer while it is written (2026-12-06): the panel must know which text it is.
  it("keeps the answer's mark on its streaming text, in the update it sends and for a reconnecting panel", () => {
    vi.useFakeTimers();
    const journal = new Journal();
    const seen: PanelEvent[] = [];
    journal.subscribe('c', e => seen.push(e));
    journal.emit('c', { type: 'message_start', id: 'note' });
    journal.emit('c', { type: 'message_update', id: 'note', text: 'Looking.' });
    expect(journal.streaming('c')).toEqual({ id: 'note', text: 'Looking.' });
    journal.emit('c', { type: 'message_start', id: 'sum', answer: true });
    journal.emit('c', { type: 'message_update', id: 'sum', text: 'Northgate had 12', answer: true });
    expect(journal.streaming('c')).toEqual({ id: 'sum', text: 'Northgate had 12', answer: true });
    vi.advanceTimersByTime(60);
    expect(seen.filter(e => e.type === 'message_update').at(-1)).toMatchObject({
      id: 'sum',
      text: 'Northgate had 12',
      answer: true,
    });
  });

  it('replays what a reconnecting panel missed, or asks for a snapshot when the window is gone', () => {
    const journal = new Journal();
    for (let i = 0; i < 305; i++) journal.emit('c', { type: 'turn_start', turn: i });
    expect(journal.since('c', 300)!.map(e => e.seq)).toEqual([301, 302, 303, 304, 305]);
    expect(journal.since('c', 305)).toEqual([]);
    expect(journal.since('c', 1)).toBeNull();
  });
});
