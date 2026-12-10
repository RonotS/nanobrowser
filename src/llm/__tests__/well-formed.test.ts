import { describe, expect, it } from 'vitest';
import { safeEnd, wellFormed, wellFormedFetch, wellFormedJson } from '../well-formed';

// Marlon's chat (Dec 8 2026): a Command Center answer cut at 24,000 characters through an emoji, and every later
// request of the chat refused with "unexpected end of hex escape".
const EMOJI = '\u{1F642}';
const HIGH = EMOJI.charAt(0);
const LOW = EMOJI.charAt(1);

describe('safeEnd', () => {
  it('moves a cut that falls inside an emoji one back, and leaves any other cut', () => {
    const text = `ab${EMOJI}cd`;
    expect(safeEnd(text, 3)).toBe(2);
    expect(safeEnd(text, 2)).toBe(2);
    expect(safeEnd(text, 4)).toBe(4);
    expect(safeEnd(text, 0)).toBe(0);
    expect(safeEnd(text, 99)).toBe(99);
    expect(text.slice(0, safeEnd(text, 3))).toBe('ab');
  });
});

describe('wellFormed', () => {
  it('replaces a lone half of either kind and keeps whole characters', () => {
    expect(wellFormed(`a${HIGH}`)).toBe('a\uFFFD');
    expect(wellFormed(`${LOW}a`)).toBe('\uFFFDa');
    expect(wellFormed(`a${EMOJI}b`)).toBe(`a${EMOJI}b`);
  });
});

describe('wellFormedJson', () => {
  it('writes the escape JSON.stringify gives a lone half as \\ufffd', () => {
    const body = JSON.stringify({ content: `${'x'.repeat(5)}${HIGH}` });
    expect(body).toContain('\\ud83d');
    const clean = wellFormedJson(body);
    expect(clean).not.toMatch(/\\ud[89a-f]/i);
    expect(JSON.parse(clean)).toEqual({ content: 'xxxxx\uFFFD' });
  });

  it('keeps whole emoji, escaped pairs, and a backslash followed by text that only looks like an escape', () => {
    const pair = '{"a":"\\ud83d\\ude42"}';
    expect(wellFormedJson(pair)).toBe(pair);
    const raw = JSON.stringify({ a: `smile ${EMOJI}` });
    expect(wellFormedJson(raw)).toBe(raw);
    // The text `\ud83d` typed by someone: JSON writes its backslash as `\\`.
    const typed = JSON.stringify({ a: '\\ud83d' });
    expect(wellFormedJson(typed)).toBe(typed);
    expect(JSON.parse(wellFormedJson(typed))).toEqual({ a: '\\ud83d' });
  });

  it('cleans a lone low half too', () => {
    const body = JSON.stringify({ a: `${LOW}x` });
    expect(JSON.parse(wellFormedJson(body))).toEqual({ a: '\uFFFDx' });
  });
});

describe('wellFormedFetch', () => {
  it('sends a JSON body without the lone half, and other bodies as they are', async () => {
    const sent: Array<RequestInit | undefined> = [];
    const base = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(init);
      return new Response('{}');
    }) as typeof fetch;
    const send = wellFormedFetch(base);
    await send('https://example.test', { method: 'POST', body: JSON.stringify({ a: `x${HIGH}` }) });
    const form = new FormData();
    await send('https://example.test', { method: 'POST', body: form });
    const clean = JSON.stringify({ a: 'fine' });
    const init = { method: 'POST', body: clean };
    await send('https://example.test', init);
    expect(sent[0]?.body).toBe('{"a":"x\\ufffd"}');
    expect(sent[1]?.body).toBe(form);
    expect(sent[2]).toBe(init);
  });
});
