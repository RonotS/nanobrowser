// Instant commands end to end in Chrome: typed in the real panel, done in the tab in front, with no request to the
// model. Covers what a page can be made of: the page itself, an app's shell whose list scrolls on its own, a dialog over
// a page, and a page in an embedded frame on another site. What cannot be done there goes to the model, as does
// everything while a run works.
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { assert, sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';

/** Where everything that scrolls in the tab is, by layout and part; embedded frames included. */
async function positions(tabId: number): Promise<Record<string, number>> {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => {
      const name = window === window.top ? 'page' : 'frame';
      const at: Record<string, number> = { [name]: Math.round(document.scrollingElement?.scrollTop ?? 0) };
      for (const part of ['nav', 'main', '.dialog']) {
        const el = document.querySelector(part);
        if (el) at[part] = Math.round(el.scrollTop);
      }
      return at;
    },
  });
  return Object.assign({}, ...results.map(r => r.result));
}

const requests = async () =>
  ((await (await fetch(`${FIXTURE_ORIGIN}/__llm/requests`)).json()) as unknown[]).length as number;

defineCheck({
  name: 'instant',
  title: 'Instant commands',
  description: '"Scroll down", "go back", "next tab" and the like are done at once, with no model.',
  async run() {
    await seedFixtureModel();
    const front = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/instant.html`, active: true });
    const tabId = front.id!;
    await waitForLoad(tabId);
    const beside = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/instant.html?layout=still`, active: false });
    // The panel in a window of its own, so it shows while the page does, as it does beside it: Chrome slows the timers
    // of a tab that does not show.
    const own = await chrome.windows.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${tabId}`),
      focused: true,
      width: 420,
      height: 800,
    });
    const view = own!.tabs![0];
    await waitForLoad(view.id!);
    await sleep(800);
    const report: Record<string, unknown> = {};
    const type = (text: string) => panel(tabId, 'type-send', { text });
    const open = async (layout: string) => {
      await chrome.tabs.update(tabId, { url: `${FIXTURE_ORIGIN}/instant.html?layout=${layout}` });
      await waitForLoad(tabId);
      await sleep(300);
    };
    /** Types a command and returns where everything is once it came to rest. */
    const after = async (text: string) => {
      await type(text);
      let last = '';
      for (let i = 0; i < 20; i++) {
        await sleep(150);
        const now = JSON.stringify(await positions(tabId));
        if (now === last && i > 2) break;
        last = now;
      }
      return positions(tabId);
    };
    try {
      // How long until the page starts to move, with the 50 ms the test's typing waits before it presses Enter.
      const started = performance.now();
      await type('scroll down');
      while ((await positions(tabId)).page === 0 && performance.now() - started < 5_000) await sleep(10);
      report.firstMoveMs = Math.round(performance.now() - started);
      await sleep(900);
      const first = (await positions(tabId)).page;
      const again = (await after('again')).page;
      const little = (await after('Scroll back up a bit, please.')).page;
      const bottom = (await after('scroll to the bottom')).page;
      const stuck = (await after('scroll down')).page;
      report.atBottom = (await panel(tabId, 'read')).body.includes('Already at the bottom.');
      const top = (await after('go to the top')).page;
      report.page = { first, again, little, bottom, stuck, top };
      assert(first > 300 && again > first * 1.8 && little < again && little > first, `page ${JSON.stringify(report)}`);
      assert(bottom > 4_000 && stuck === bottom && top === 0 && report.atBottom, `ends ${JSON.stringify(report)}`);

      await open('shell');
      report.shell = await after('scroll down');
      assert((report.shell as Record<string, number>).main > 300, `shell ${JSON.stringify(report.shell)}`);
      assert(!(report.shell as Record<string, number>).nav, `the menu moved ${JSON.stringify(report.shell)}`);

      await open('dialog');
      report.dialog = await after('scroll down');
      const overPage = report.dialog as Record<string, number>;
      assert(overPage['.dialog'] > 100 && overPage.page === 0, `dialog ${JSON.stringify(overPage)}`);

      await open('frame');
      report.frame = await after('scroll down a page');
      assert((report.frame as Record<string, number>).frame > 300, `frame ${JSON.stringify(report.frame)}`);

      // The tab's own history: the dialog page was opened before this one. Nobody clicked in any of them, so Chrome's
      // own Back says there is nothing to go back to.
      const at = async () => new URL((await chrome.tabs.get(tabId)).url!).searchParams.get('layout');
      const goes = async (text: string, to: string) => {
        const from = performance.now();
        await type(text);
        while ((await at()) !== to && performance.now() - from < 5_000) await sleep(20);
        assert((await at()) === to, `${text}: on ${await at()}, not ${to} ${JSON.stringify(report)}`);
        const took = Math.round(performance.now() - from);
        await sleep(500);
        return took;
      };
      report.backMs = await goes('go back', 'dialog');
      report.forwardMs = await goes('go forward one page', 'frame');
      await type('go forward one page');
      await sleep(1_200);
      report.noForward = (await panel(tabId, 'read')).body.includes("There's no later page in this tab.");
      assert(report.noForward && (await at()) === 'frame', `nothing after it ${JSON.stringify(report)}`);

      await type('zoom in');
      await sleep(400);
      report.zoom = await chrome.tabs.getZoom(tabId);
      await type('reset the zoom');
      await sleep(400);
      assert(report.zoom === 1.1 && (await chrome.tabs.getZoom(tabId)) === 1, `zoom ${report.zoom}`);
      await type('next tab');
      await sleep(400);
      const [shown] = await chrome.tabs.query({ active: true, windowId: front.windowId });
      report.nextTab = shown.id !== tabId;
      assert(report.nextTab, 'next tab');
      await type('previous tab');
      await sleep(400);

      // All of that without the model, and without a conversation.
      report.modelRequests = await requests();
      const read = await panel(tabId, 'read');
      assert(report.modelRequests === 0 && !read.transcript, `the model was asked: ${JSON.stringify(report)}`);

      // Nothing scrolls here: the model gets the message as before.
      await open('still');
      await type('scroll down');
      await waitForText(tabId, 'You said: scroll down');
      report.leftToAgent = true;

      // While a run works, the same words are for it.
      await open('page');
      await scriptReplies([{ text: 'A slow answer.', delayMs: 2_000 }]);
      await type('How many leads came in?');
      await sleep(600);
      await type('scroll down');
      await sleep(800);
      report.whileWorking = (await positions(tabId)).page;
      report.queued = (await panel(tabId, 'read')).body.includes('scroll down');
      assert(report.whileWorking === 0 && report.queued, `while working ${JSON.stringify(report)}`);
      await waitForText(tabId, 'A slow answer.');
      return report;
    } finally {
      for (const tab of [view, beside, front]) await chrome.tabs.remove(tab.id!).catch(() => undefined);
    }
  },
});
