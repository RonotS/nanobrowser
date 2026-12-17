// What the user sees of a long answer while it is made, in Chrome: the panel follows it down and stops only when the
// reader scrolls up, says when it is writing something long that shows only once it is finished, and the addresses in
// the chat open when they are clicked. Before (Dec 17 2026) a question asked under a long answer left the panel where it
// was, a page being written was "Thinking…" for a minute, and an address written out in full was only text.
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { assert, sleep, waitForLoad } from './helpers';
import { panel, reopenPanel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';

interface View {
  /** How far the end of the chat is below what shows. */
  below: number;
  height: number;
  /** The jump-to-latest arrow, which shows when the panel does not follow. */
  arrow: boolean;
  /** The last status line. */
  activity: string;
}

/** Where the chat is scrolled, after moving it by `by` as a reader does. */
const view = async (tabId: number, by?: number) => (await panel(tabId, 'scroll', { by })) as unknown as View;
const links = async (tabId: number) =>
  ((await panel(tabId, 'links')) as unknown as { links: Array<{ href: string; text: string }> }).links;
const lines = (word: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${word} line ${i + 1}: send the new price list to Harbor Tile.`).join(
    '\n\n',
  );
const PAGE = `${FIXTURE_ORIGIN}/pause.html?page=1`;
const ASKED = `${FIXTURE_ORIGIN}/pause.html?asked=1`;
const LONG = `https://docs.example/document/d/${'1aB2cD3eF4'.repeat(8)}/edit?usp=sharing#heading=follow-ups`;

/** Reads the view until `stop`, or until the run has ended and its answer has all shown. */
async function watch(tabId: number, stop: (v: View) => boolean = () => false, timeoutMs = 30_000): Promise<View[]> {
  const seen: View[] = [];
  const until = Date.now() + timeoutMs;
  for (let still = 0; Date.now() < until;) {
    const now = await view(tabId);
    const ended = ['Done', 'Stopped', 'Failed'].includes((await panel(tabId, 'read')).status);
    still = ended && now.height === seen.at(-1)?.height ? still + 1 : 0;
    seen.push(now);
    if (stop(now) || still > 6) return seen;
    await sleep(60);
  }
  throw new Error(`still going: ${JSON.stringify(seen.at(-1))}`);
}

defineCheck({
  name: 'panel-reading',
  title: 'Reading a long answer',
  description:
    'The panel follows the work under a long earlier answer, stays put once the reader scrolls up, says when it writes something long, and its addresses open when clicked.',
  async run() {
    await seedFixtureModel();
    // As wide as a side panel.
    const win = (await chrome.windows.create({
      url: chrome.runtime.getURL('/sidepanel.html'),
      width: 420,
      height: 800,
      focused: true,
    }))!;
    await chrome.windows.update(win.id!, { width: 420, height: 800 });
    const id = win.tabs![0].id!;
    await waitForLoad(id);
    await sleep(600);
    const images: string[] = [];
    const picture = async () => images.push(await chrome.tabs.captureVisibleTab(win.id!, { format: 'png' }));
    const report: Record<string, unknown> = {};
    let opened: number | undefined;
    try {
      await scriptReplies([{ text: lines('First', 60) }]);
      await panel(id, 'type-send', { text: 'Write the first list' });
      await waitForText(id, 'First line 60');
      const first = await watch(id);
      report.first = { end: first.at(-1), lost: first.filter(v => v.arrow).length };

      // A second question under it, while a page is written (the tool is not offered here, so the call itself comes to
      // nothing; only its writing counts), then a long answer.
      const html = `<h1>Follow-ups</h1>${'<p>Send the new price list to Harbor Tile.</p>'.repeat(40)}`;
      await scriptReplies([
        {
          text: 'I will write the page first.',
          toolCalls: [
            {
              name: 'command_center_action',
              input: { tool: 'create_page', arguments: { title: 'Follow-ups', html } },
              writeMs: 5_000,
            },
          ],
        },
        { text: `${lines('Second', 60)}\n\n- **The page:** ${PAGE}\n- **The document:** ${LONG}` },
      ]);
      await panel(id, 'type-send', { text: `Now the second list, like ${ASKED} please` });
      const before = await watch(id, v => v.activity.includes('Writing the page'), 4_000).catch(() => null);
      report.writing = before?.at(-1) ?? (await view(id));
      await picture();
      await reopenPanel(id);
      report.reopened = await view(id);
      const second = await watch(id);
      report.second = { end: second.at(-1), lost: second.filter(v => v.arrow).length, of: second.length };
      report.links = await links(id);
      report.width = await panel(id, 'layout').then(l => {
        const { scrollWidth, clientWidth } = l as unknown as { scrollWidth: number; clientWidth: number };
        return { scrollWidth, clientWidth };
      });
      await picture();

      // A reader who scrolls up stays there while more comes, and follows again from the bottom.
      await scriptReplies([{ text: lines('Third', 120) }]);
      await panel(id, 'type-send', { text: 'And the third' });
      await waitForText(id, 'Third line 5');
      await view(id, -200);
      await sleep(100);
      const up = await view(id);
      await sleep(500);
      const stayed = await view(id);
      await view(id, 100_000);
      await sleep(100);
      const back = await view(id);
      const third = await watch(id);
      report.up = { up, stayed, back, end: third.at(-1), lost: third.filter(v => v.arrow).length };

      const tabs = new Set((await chrome.tabs.query({})).map(t => t.id));
      await panel(id, 'click-link', { href: PAGE });
      await sleep(800);
      const made = (await chrome.tabs.query({})).filter(t => !tabs.has(t.id));
      opened = made[0]?.id;
      report.opened = made.map(t => t.url);

      const all = JSON.stringify(report);
      assert(before, `does not say it writes the page: ${all}`);
      assert((report.reopened as View).activity.includes('Writing the page'), `not after reopening: ${all}`);
      for (const [name, seen] of Object.entries({ first, second, third })) {
        assert(!seen.some(v => v.arrow), `stopped following in the ${name} answer: ${all}`);
        assert(seen.at(-1)!.below <= 2, `not at the end of the ${name} answer: ${all}`);
      }
      assert(up.arrow && stayed.arrow && stayed.below > up.below, `did not stay where the reader scrolled: ${all}`);
      const hrefs = (await links(id)).map(l => l.href);
      assert(
        [ASKED, PAGE, LONG].every(a => hrefs.includes(a)),
        `addresses that are not links: ${all}`,
      );
      const { scrollWidth, clientWidth } = report.width as { scrollWidth: number; clientWidth: number };
      assert(scrollWidth <= clientWidth, `a long address is wider than the panel: ${all}`);
      assert(made.length === 1 && made[0].url === PAGE, `the link did not open: ${all}`);
      return { report, images };
    } finally {
      if (opened !== undefined) await chrome.tabs.remove(opened).catch(() => undefined);
      await chrome.windows.remove(win.id!).catch(() => undefined);
    }
  },
});
