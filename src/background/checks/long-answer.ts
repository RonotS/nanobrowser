// Long answers in Chrome, over the real provider path: a reply cut off while it was thinking, in the middle of an answer
// or of a part of one, by the limit or by the connection, ends as one whole answer in the panel, and is the same after
// the panel is opened again. Before (Dec 16 2026) a reply cut while thinking ended the run with nothing.
//
// `long-quiet` is the other half: a model that thinks for minutes sends nothing, and the worker, which no one calls
// meanwhile, has to be there when the answer comes. It sleeps on purpose: reading the panel would keep the worker up.
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { assert, sleep } from './helpers';
import { openPanelTab, panel, reopenPanel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';

type Sent = { messages: Array<{ role: string; content: unknown }> };
const requests = async () => (await (await fetch(`${FIXTURE_ORIGIN}/__llm/requests`)).json()) as Sent[];
const reset = () => fetch(`${FIXTURE_ORIGIN}/__llm/reset`, { method: 'POST' });
const count = (text: string, part: string) => text.split(part).length - 1;
const done = (summary: string, cutAt?: number) => ({ name: 'done', input: { outcome: 'success', summary }, cutAt });
const part = (text: string, cutAt?: number) => ({ name: 'answer_part', input: { text }, cutAt });

const FIRST = '1. Dana from Harbor Tile: send the new price list today.';
const SECOND = '2. Sam from Northgate: book the site visit for Monday.';
const LAST = '3. Riley from Oak Street: call back about the kitchen.';
const THOUGHT = 'I should go through each client in turn and write what they need. ';

interface Case {
  name: string;
  replies: unknown[];
  /** How many requests it takes. */
  requests: number;
  status?: string;
  /** What the panel shows; by default the three lines, each once. */
  shows?: string[];
}

const CASES: Case[] = [
  {
    name: 'the limit, while thinking',
    replies: [
      { reasoning: THOUGHT.repeat(3), finish: 'length', reasoningTokens: 400 },
      { toolCalls: [done(`${FIRST}\n${SECOND}\n${LAST}`)] },
    ],
    requests: 2,
  },
  {
    name: 'the connection, while thinking',
    replies: [{ reasoning: THOUGHT, drop: true }, { toolCalls: [done(`${FIRST}\n${SECOND}\n${LAST}`)] }],
    requests: 2,
  },
  {
    name: 'the limit, in a plain answer',
    replies: [{ text: `${FIRST}\n2. Sam from North`, finish: 'length' }, { text: `${SECOND}\n${LAST}` }],
    requests: 2,
  },
  {
    name: 'the connection, in a plain answer',
    replies: [{ text: `${FIRST}\n2. Sam from North`, drop: true }, { text: `${SECOND}\n${LAST}` }],
    requests: 2,
  },
  {
    name: 'the limit, in the final summary',
    replies: [
      { toolCalls: [done(`${FIRST}\n${SECOND}\n${LAST}`, 120)], finish: 'length' },
      { toolCalls: [done(`${SECOND}\n${LAST}`)] },
    ],
    requests: 2,
  },
  {
    name: 'the connection, in the final summary',
    replies: [
      { toolCalls: [done(`${FIRST}\n${SECOND}\n${LAST}`, 120)], drop: true },
      { toolCalls: [done(`${SECOND}\n${LAST}`)] },
    ],
    requests: 2,
  },
  {
    name: 'three cuts in one answer',
    replies: [
      { text: `${FIRST}\n2. S`, finish: 'length' },
      { text: `${SECOND}\n3. Ri`, drop: true },
      { text: '3. Riley from Oak Street: ca', finish: 'length' },
      { text: LAST.slice('3. Riley from Oak Street: '.length) },
    ],
    requests: 4,
    // The third piece has no finished line: its words are kept, up to the last whole one.
    shows: [FIRST, SECOND, LAST],
  },
  {
    name: 'an answer in parts, one of them cut',
    replies: [
      { toolCalls: [part(FIRST)] },
      { toolCalls: [part(`${SECOND}\n${LAST}`, 80)], finish: 'length' },
      { toolCalls: [part(LAST)] },
      { toolCalls: [done('All three are above.')] },
    ],
    requests: 4,
    shows: [FIRST, LAST, 'All three are above.'],
  },
  {
    name: 'thinking cut three times',
    replies: [1, 2, 3].map(() => ({ reasoning: THOUGHT, finish: 'length', reasoningTokens: 400 })),
    requests: 3,
    status: 'Failed',
    shows: ['Ask for one piece of the job at a time'],
  },
];

async function ended(tabId: number, timeoutMs = 20_000): Promise<string> {
  const until = Date.now() + timeoutMs;
  let status = '';
  while (Date.now() < until) {
    status = (await panel(tabId, 'read')).status;
    if (['Done', 'Stopped', 'Failed', 'Needs attention'].includes(status)) return status;
    await sleep(100);
  }
  throw new Error(`the run did not end: ${status}`);
}

/** The panel once it has stopped changing: the text is drawn a little behind the model. */
async function settled(tabId: number): Promise<string> {
  let body = (await panel(tabId, 'read')).body;
  for (let same = 0; same < 4;) {
    await sleep(150);
    const next = (await panel(tabId, 'read')).body;
    same = next === body ? same + 1 : 0;
    body = next;
  }
  return body;
}

defineCheck({
  name: 'long-answer',
  title: 'Long answers that are cut off',
  description:
    'A reply cut while thinking, mid-answer or mid-part, by the limit or the connection, ends as one whole answer, also after the panel reopens.',
  async run() {
    const report: Record<string, unknown> = {};
    const images: string[] = [];
    for (const c of CASES) {
      await seedFixtureModel();
      const tab = await openPanelTab();
      const id = tab.id!;
      try {
        await reset();
        await scriptReplies(c.replies);
        const from = performance.now();
        await panel(id, 'type-send', { text: 'Write the follow-ups' });
        await sleep(200);
        const status = await ended(id);
        const ms = Math.round(performance.now() - from);
        const sent = await requests();
        const live = await settled(id);
        images.push(await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }));
        await reopenPanel(id);
        const again = (await panel(id, 'read')).body;
        const shows = c.shows ?? [FIRST, SECOND, LAST];
        report[c.name] = { status, ms, requests: sent.length };
        const detail = `${c.name}: ${JSON.stringify(report[c.name])}\nLIVE\n${live}\nREOPENED\n${again}`;
        assert(status === (c.status ?? 'Done'), `status ${detail}`);
        assert(sent.length === c.requests, `requests ${detail}`);
        // Lists are drawn without their numbers in the text, so the words after them are looked for.
        for (const line of shows.map(s => s.replace(/^\d\. /, ''))) {
          assert(count(live, line) === 1, `"${line}" in the panel, ${detail}`);
          assert(count(again, line) === 1, `"${line}" after reopening, ${detail}`);
        }
      } finally {
        await chrome.tabs.remove(id).catch(() => undefined);
      }
    }
    return { report, images };
  },
});

defineCheck({
  name: 'long-quiet',
  title: 'A model that thinks for minutes',
  description: 'The answer still comes after minutes of silence, before the reply begins and inside it.',
  async run(args) {
    const quietMs = Number(args.quietMs ?? 45_000);
    await seedFixtureModel();
    const tab = await openPanelTab();
    const id = tab.id!;
    try {
      // `delayMs`: nothing at all, not even the start of the reply. `quietMs`: begun, and then silent.
      await scriptReplies([{ delayMs: quietMs, text: FIRST }]);
      await panel(id, 'type-send', { text: 'Think before you begin' });
      await sleep(quietMs + 3_000);
      await waitForText(id, FIRST.slice(3));
      await ended(id);
      await scriptReplies([{ quietMs, text: SECOND }]);
      await panel(id, 'type-send', { text: 'Begin, then think' });
      await sleep(quietMs + 3_000);
      await waitForText(id, SECOND.slice(3));
      const status = await ended(id);
      assert(status === 'Done', status);
      return { quietMs, status, image: await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }) };
    } finally {
      await chrome.tabs.remove(id).catch(() => undefined);
    }
  },
});
