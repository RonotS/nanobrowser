// One question gets one answer on screen, in Chrome. Before (Dec 4 to 17 2026) an answer in plain text after a page
// action was sent back for `done`, and the model wrote the same answer out again under the first.
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { assert, sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel } from './panel-chat';

const ANSWER = 'The starting price for Harbor Tile is $4,200, and the approved list holds 36 ZIP codes.';
const navigate = { toolCalls: [{ name: 'navigate', input: { url: `${FIXTURE_ORIGIN}/c-effects.html` } }] };
// A press whose effect the page does not show: the loop asks for a look at the page.
const press = { toolCalls: [{ name: 'click', input: { target: { role: 'button', name: 'Do nothing' } } }] };
const look = { toolCalls: [{ name: 'snapshot', input: {} }] };
const done = (summary: string) => ({ toolCalls: [{ name: 'done', input: { outcome: 'success', summary } }] });

const times = (text: string, part: string) => text.split(part).length - 1;

defineCheck({
  name: 'panel-one-answer',
  title: 'One answer to one question',
  description:
    'An answer after a page action shows once: the run ends when the page was seen, a repeat takes its place when it was not, and a short check line stays under it. The same after the panel opens again.',
  async run() {
    await seedFixtureModel();
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/c-text.html`, active: true });
    await waitForLoad(page.id!);
    const url = chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`);
    // As wide as a side panel.
    const win = (await chrome.windows.create({ url, width: 420, height: 800, focused: true }))!;
    await chrome.windows.update(win.id!, { width: 420, height: 800 });
    await waitForLoad(win.tabs![0].id!);
    await sleep(600);
    const id = page.id!;
    const images: string[] = [];
    const report: Record<string, unknown> = {};
    const requests = async () =>
      ((await (await fetch('http://localhost:8787/__llm/requests')).json()) as unknown[]).length;

    const ask = async (name: string, question: string, replies: unknown[]) => {
      const before = { requests: await requests(), text: (await panel(id, 'read')).transcript };
      await scriptReplies(replies);
      await panel(id, 'type-send', { text: question });
      let now = before.text;
      for (let i = 0, still = 0; i < 200 && still < 6; i++) {
        await sleep(100);
        const read = await panel(id, 'read');
        const ended = ['Done', 'Stopped', 'Failed'].includes(read.status) && read.transcript.includes(question);
        still = ended && read.transcript === now ? still + 1 : 0;
        now = read.transcript;
      }
      await sleep(300);
      images.push(await chrome.tabs.captureVisibleTab(win.id!, { format: 'png' }));
      const own = now.slice(now.lastIndexOf(question));
      report[name] = {
        answers: times(own, '$4,200'),
        calls: (await requests()) - before.requests,
        end: own.slice(-160),
      };
      return own;
    };

    try {
      await ask('seen', 'What is the starting price for Harbor Tile?', [navigate, { text: ANSWER }, done(ANSWER)]);
      await ask('repeated', 'And which ZIP codes are approved?', [press, { text: ANSWER }, look, done(ANSWER)]);
      const added = await ask('added', 'Press it once more', [
        press,
        { text: ANSWER },
        look,
        done('Checked on the page: nothing changed.'),
      ]);
      report.addedLine = added.includes('Checked on the page');

      await chrome.tabs.reload(win.tabs![0].id!);
      await waitForLoad(win.tabs![0].id!);
      await sleep(800);
      report.reopened = times((await panel(id, 'read')).transcript, '$4,200');
      images.push(await chrome.tabs.captureVisibleTab(win.id!, { format: 'png' }));

      const all = JSON.stringify(report);
      const count = (name: string) => (report[name] as { answers: number }).answers;
      assert(count('seen') === 1, `an answer whose page was seen shows ${count('seen')} times: ${all}`);
      assert(count('repeated') === 1, `a repeated answer shows ${count('repeated')} times: ${all}`);
      assert(count('added') === 1 && report.addedLine, `the check line is not under the answer: ${all}`);
      assert(report.reopened === 3, `three answers read ${report.reopened as number} times once reopened: ${all}`);
      return { report, images };
    } finally {
      await chrome.windows.remove(win.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
  },
});
