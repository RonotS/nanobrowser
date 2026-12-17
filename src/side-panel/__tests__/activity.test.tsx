// The activity block's status line: Thinking…, Working… or Waiting for you… with the time so far while the run works,
// then "Worked for", from when the run began to its last reply.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { elapsed, phaseOf } from '../Activity';
import { follows, Transcript } from '../Transcript';
import type { DisplayEntry, ToolRow } from '@src/ui/protocol';

const row = (status: ToolRow['status']): ToolRow => ({ toolCallId: status, tool: 'click', args: {}, status });
const user = (id: string, at: string): DisplayEntry => ({ kind: 'user', id, text: 'Hi', at });
const reply = (id: string, at: string, extra: Partial<Extract<DisplayEntry, { kind: 'assistant' }>> = {}) =>
  ({ kind: 'assistant', id, text: '', at, tools: [], ...extra }) as DisplayEntry;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

afterEach(() => vi.useRealTimers());

describe('activity status line', () => {
  it('formats the elapsed time', () => {
    expect(elapsed(4_900)).toBe('4s');
    expect(elapsed(125_000)).toBe('2m 5s');
    expect(elapsed(3_780_000)).toBe('1h 3m');
    expect(elapsed(-50)).toBe('0s');
  });

  it('is Working while a tool runs, Waiting for you on a card, and Thinking otherwise', () => {
    expect(phaseOf([row('done'), row('running')], false)).toBe('working');
    expect(phaseOf([row('running'), row('waiting')], false)).toBe('waiting');
    expect(phaseOf([row('done')], true)).toBe('waiting');
    expect(phaseOf([row('done')], false)).toBe('thinking');
  });

  it('is Writing while the model writes, unless a tool runs or a card waits', () => {
    expect(phaseOf([row('done')], false, true)).toBe('writing');
    expect(phaseOf([row('running')], false, true)).toBe('working');
    expect(phaseOf([], true, true)).toBe('waiting');
  });

  it.each([
    [{ writing: 'create_page' }, null, 'Writing the page…'],
    [{ writing: 'edit_google_doc' }, null, 'Writing the document…'],
    [{ writing: 'save_file' }, null, 'Writing the file…'],
    [{ writing: 'fill_form' }, null, 'Writing…'],
    [{ writing: null }, { id: 'a', text: 'The answer so far' }, 'Writing…'],
    [{ writing: null }, { id: 'a', text: '' }, 'Thinking…'],
    [{ writing: null }, null, 'Thinking…'],
  ])('a working run with %j and the text %j says %s', (live, streaming, says) => {
    const html = renderToStaticMarkup(
      <Transcript
        entries={[user('u', '2026-10-08T10:00:00.000Z')]}
        streaming={streaming}
        live={{ waiting: false, startedAt: '2026-10-08T10:00:00.000Z', ...live }}
      />,
    );
    expect(text(html)).toContain(`${says} `);
  });

  it('a finished run reads "Worked for", from when the run began to its last reply', () => {
    const html = renderToStaticMarkup(
      <Transcript
        entries={[
          user('u', '2026-10-08T10:00:00.000Z'),
          reply('a1', '2026-10-08T10:00:05.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', tools: [row('done')] }),
          reply('a2', '2026-10-08T10:01:13.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', text: 'Done.' }),
        ]}
        streaming={null}
      />,
    );
    expect(text(html)).toContain('Worked for 1m 12s');
    expect(html).toContain('aria-expanded="false"');
  });

  it('a reply stored without the run start counts from its model call', () => {
    const html = renderToStaticMarkup(
      <Transcript
        entries={[user('u', '2026-10-08T10:00:00.000Z'), reply('a', '2026-10-08T10:00:09.000Z', { durationMs: 3000 })]}
        streaming={null}
      />,
    );
    expect(text(html)).toContain('Worked for 3s');
    expect(html).not.toContain('aria-expanded');
  });

  it('a working run shows its phase and the time since it began', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-08T10:00:20.000Z'));
    const entries = [
      user('u', '2026-10-08T10:00:00.000Z'),
      reply('a', '2026-10-08T10:00:05.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', tools: [row('running')] }),
    ];
    const html = renderToStaticMarkup(<Transcript entries={entries} streaming={null} live={{ waiting: false }} />);
    expect(text(html)).toContain('Working… 19s');
    expect(text(html)).not.toContain('Worked for');
  });

  it('before the first reply the line stands alone, and a message sent during the run starts its own time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-08T10:00:30.000Z'));
    const entries = [
      user('u1', '2026-10-08T10:00:00.000Z'),
      reply('a', '2026-10-08T10:00:05.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', tools: [row('done')] }),
      user('u2', '2026-10-08T10:00:26.000Z'),
    ];
    const html = renderToStaticMarkup(
      <Transcript
        entries={entries}
        streaming={{ id: 'next', text: '' }}
        live={{ startedAt: '2026-10-08T10:00:01.000Z', waiting: false }}
      />,
    );
    expect(text(html)).toContain('Worked for 4s');
    expect(text(html)).toContain('Thinking… 4s');
  });

  it('an answer being written sits in its run, under its activity line, before and after its first reply', () => {
    const blocks = (html: string) => html.match(/<li>/g)?.length ?? 0;
    // The answer reveals from its first character in the panel, so here it is its block, still empty.
    const inRun = (html: string, before = '') =>
      new RegExp(`data-role="assistant"[^]*data-role="activity"[^]*${before}[^]*class="nb-answer"`).test(html);
    const first = renderToStaticMarkup(
      <Transcript
        entries={[user('u', '2026-10-08T10:00:00.000Z')]}
        streaming={{ id: 'a', text: 'The answer' }}
        live={{ waiting: false }}
      />,
    );
    expect(blocks(first)).toBe(2);
    expect(inRun(first)).toBe(true);
    const later = renderToStaticMarkup(
      <Transcript
        entries={[
          user('u', '2026-10-08T10:00:00.000Z'),
          reply('r', '2026-10-08T10:00:05.000Z', { text: 'Looking.', tools: [row('done')] }),
        ]}
        streaming={{ id: 'a', text: 'The answer' }}
        live={{ waiting: false }}
      />,
    );
    expect(blocks(later)).toBe(2);
    expect(inRun(later, 'Looking\\.')).toBe(true);
    expect(later.match(/class="nb-answer"/g)).toHaveLength(2);
  });

  it('no block of a working run shows its answer line, also one a saved file split off', () => {
    const entries: DisplayEntry[] = [
      user('u', '2026-10-08T10:00:00.000Z'),
      reply('a1', '2026-10-08T10:00:05.000Z', { text: 'Saving the report.' }),
      { kind: 'download', id: 'd', name: 'report.md', downloadId: 1, bytes: 10, at: '2026-10-08T10:00:06.000Z' },
      reply('a2', '2026-10-08T10:00:08.000Z', { text: 'Still working.' }),
    ];
    const lines = (live?: { waiting: boolean }) =>
      renderToStaticMarkup(<Transcript entries={entries} streaming={null} live={live} />).match(
        /data-role="assistant"[\s\S]*?aria-label="Copy"/g,
      )?.length ?? 0;
    expect(lines({ waiting: false })).toBe(0);
    expect(lines()).toBe(2);
  });
});

describe('following the answer down', () => {
  it('goes on when more was added below before its own scroll was heard of', () => {
    expect(follows(true, false, 0)).toBe(true);
    expect(follows(true, false, 40)).toBe(true);
    expect(follows(true, false, 900)).toBe(true);
  });

  it('stops when the reader scrolls up, and starts again near the end', () => {
    expect(follows(true, true, 2)).toBe(false);
    expect(follows(false, true, 300)).toBe(false);
    expect(follows(false, false, 300)).toBe(false);
    expect(follows(false, false, 39)).toBe(true);
    // A view that got shorter moves up by itself and is still at its end.
    expect(follows(true, true, 0)).toBe(true);
  });
});
