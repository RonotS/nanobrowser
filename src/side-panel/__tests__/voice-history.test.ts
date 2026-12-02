import { describe, expect, it } from 'vitest';
import { voiceChat, withLine } from '../voice-history';

describe('saving a voice call', () => {
  const record = {
    id: 'abc',
    startedAt: '2026-11-25T21:30:00.000Z',
    model: 'grok-voice-latest',
    lines: [
      { who: 'you' as const, text: 'Open the  Command Center\nand show payments', at: '2026-11-25T21:30:05.000Z' },
      { who: 'task' as const, text: 'Asked the browser: Open the Payments page', at: '2026-11-25T21:30:06.000Z' },
      { who: 'ai' as const, text: 'Opening Payments now.', at: '2026-11-25T21:30:07.000Z' },
    ],
  };

  it('is one conversation per call, titled from its first words, with each side and the browser notes', () => {
    const chat = voiceChat(record, false);
    expect(chat.externalId).toBe('voice-abc');
    expect(chat.title).toBe('Voice call: Open the Command Center and show payments');
    expect(chat.status).toBe('running');
    expect(chat.lastMessageAt).toBe('2026-11-25T21:30:07.000Z');
    expect(chat.transcript).toEqual([
      { kind: 'user', text: 'Open the  Command Center\nand show payments', at: '2026-11-25T21:30:05.000Z' },
      {
        kind: 'notice',
        text: 'Asked the browser: Open the Payments page',
        at: '2026-11-25T21:30:06.000Z',
        tone: 'info',
      },
      { kind: 'assistant', text: 'Opening Payments now.', at: '2026-11-25T21:30:07.000Z', model: 'grok-voice-latest' },
    ]);
    expect(voiceChat(record, true).status).toBe('done');
    expect(voiceChat({ ...record, lines: [] }, true).title).toBe('Voice call');
  });
});

describe('a sentence the voice model sends again as it grows (Dec 1: one sentence saved 30 times)', () => {
  const at = (s: number) => `2026-12-01T22:52:${String(s).padStart(2, '0')}.000Z`;

  it('keeps one line per id, with the newest words and when it was first heard', () => {
    let lines: Array<{ who: 'you' | 'ai' | 'task'; text: string; at: string; id?: string }> = [];
    lines = withLine(lines, { who: 'you', text: "Let's", at: at(1), id: 'item_1' });
    lines = withLine(lines, { who: 'you', text: "Let's talk about one of the", at: at(2), id: 'item_1' });
    lines = withLine(lines, {
      who: 'you',
      text: 'Let’s talk about one of these requests Dash wants',
      at: at(3),
      id: 'item_1',
    });
    lines = withLine(lines, { who: 'ai', text: 'On it.', at: at(4) });
    lines = withLine(lines, { who: 'you', text: 'No, no, no.', at: at(5), id: 'item_2' });
    // A late copy of the first sentence goes back in its own place.
    lines = withLine(lines, {
      who: 'you',
      text: 'Let’s talk about one of these requests Dash wants me to do.',
      at: at(6),
      id: 'item_1',
    });
    expect(lines).toEqual([
      { who: 'you', text: 'Let’s talk about one of these requests Dash wants me to do.', at: at(1), id: 'item_1' },
      { who: 'ai', text: 'On it.', at: at(4) },
      { who: 'you', text: 'No, no, no.', at: at(5), id: 'item_2' },
    ]);
    expect(voiceChat({ id: 'v', startedAt: at(0), model: 'grok-voice-latest', lines }, true).transcript).toHaveLength(
      3,
    );
  });

  it('without ids, folds only the person’s last line that the new one carries further', () => {
    let lines: Array<{ who: 'you' | 'ai' | 'task'; text: string; at?: string }> = [];
    lines = withLine(lines, { who: 'you', text: 'Read it out' });
    lines = withLine(lines, { who: 'you', text: 'Read it out for me, please.' });
    lines = withLine(lines, { who: 'ai', text: 'Reading it.' });
    lines = withLine(lines, { who: 'you', text: 'Thanks.' });
    lines = withLine(lines, { who: 'you', text: 'Something else.' });
    expect(lines.map(l => l.text)).toEqual([
      'Read it out for me, please.',
      'Reading it.',
      'Thanks.',
      'Something else.',
    ]);
  });
});
