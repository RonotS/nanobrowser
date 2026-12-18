// The automatic pause in Chrome: when the person uses the page a run works in, the run stops there and goes on when they
// say so. The first part is the one that matters most: everything the layer itself presses and types, in the page and
// in a frame of another site, on a page that is busy too, never pauses its own run.
//
// The person's input is sent through the debugger past the layer's attacher, which is where the layer's own input is
// noted. The page gets it as it gets a hand on the mouse: trusted, with the time it was made.
import { sendRaw } from '@src/browser-control';
import { PERSON_INPUT } from '@src/extension/person-input';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { assert, sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';

const CARD = 'Paused while you use the page';
const requests = async () =>
  (await (await fetch(`${FIXTURE_ORIGIN}/__llm/requests`)).json()) as Array<{ messages: unknown[] }>;
const done = (summary: string) => ({ toolCalls: [{ name: 'done', input: { outcome: 'partial', summary } }] });
const button = (name: string) => ({ target: { role: 'button', name } });
const box = (name: string) => ({ target: { role: 'textbox', name } });

/** The form as it stands, the frame's part included. */
async function form(tabId: number): Promise<Record<string, string>> {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => {
      const out: Record<string, string> = {};
      for (const id of ['name', 'city', 'notes', 'size', 'code']) {
        const el = document.querySelector<HTMLInputElement>(`#${id}`);
        if (el) out[id] = el.value;
      }
      const count = document.querySelector('#count')?.textContent;
      if (count) out.count = count;
      return out;
    },
  });
  return Object.assign({}, ...results.map(r => r.result));
}

/** The middle of an element, where the person clicks; for the frame's, its place in the whole tab. */
async function middle(tabId: number, selector: string): Promise<{ x: number; y: number }> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (s: string) => {
      const r = document.querySelector(s)!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, right: r.right, top: r.top };
    },
    args: [selector],
  });
  return result.result!;
}

type Button = 'left' | 'right';
async function personClicks(tabId: number, at: { x: number; y: number }, button: Button = 'left'): Promise<void> {
  const params = { ...at, button, clickCount: 1 };
  await sendRaw(tabId, undefined, 'Input.dispatchMouseEvent', { ...params, type: 'mousePressed' });
  await sendRaw(tabId, undefined, 'Input.dispatchMouseEvent', { ...params, type: 'mouseReleased' });
}

async function personPresses(tabId: number, key: string, code: string, extra: object = {}): Promise<void> {
  const text = key.length === 1 && !('modifiers' in extra) ? { text: key } : {};
  const params = { key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), ...extra };
  await sendRaw(tabId, undefined, 'Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...text });
  await sendRaw(tabId, undefined, 'Input.dispatchKeyEvent', { type: 'keyUp', ...params });
}

defineCheck({
  name: 'page-pause',
  title: 'The automatic pause',
  description:
    'A run never pauses for its own clicks and keys; the person’s click or key in its page pauses it, and Continue or a message lets it go on.',
  async run() {
    await seedFixtureModel();
    const settings = (await chrome.storage.local.get('nb.settings'))['nb.settings'] ?? {};
    await chrome.storage.local.set({ 'nb.settings': { ...settings, defaultMode: 'auto', autoNoticeShown: true } });
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/pause.html`, active: true });
    const id = page.id!;
    await waitForLoad(id);
    const own = await chrome.windows.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${id}`),
      focused: true,
      width: 420,
      height: 800,
    });
    const view = own!.tabs![0];
    await waitForLoad(view.id!);
    await sleep(800);
    const report: Record<string, unknown> = {};
    // What the pages say, the run's own input included: proof that the listener heard what did not pause it.
    const heard: string[] = [];
    const listener = (message: unknown) => {
      const m = message as { type?: string; how?: string };
      if (m?.type === PERSON_INPUT) heard.push(String(m.how));
    };
    chrome.runtime.onMessage.addListener(listener);
    const carded = async () => (await panel(id, 'read')).body.includes(CARD);
    const until = async (read: () => Promise<boolean>, what: string, ms = 8_000) => {
      const from = performance.now();
      while (performance.now() - from < ms) {
        if (await read()) return Math.round(performance.now() - from);
        await sleep(20);
      }
      throw new Error(`${what} did not come: ${JSON.stringify(report)}\n${(await panel(id, 'read')).body}`);
    };
    const ended = async () => ['Done', 'Stopped', 'Failed'].includes((await panel(id, 'read')).status);
    const reload = async () => {
      await until(ended, 'the end of the run');
      await chrome.tabs.update(id, { url: `${FIXTURE_ORIGIN}/pause.html` });
      await waitForLoad(id);
      await sleep(300);
    };
    try {
      // 1. Its own input, all of it, in one run: a pause would leave it waiting, and the answer would not come.
      const steps: Array<{ name: string; input: unknown }> = [
        { name: 'click', input: button('Add tile') },
        { name: 'click', input: { ...button('Add tile'), count: 2 } },
        { name: 'click', input: button('Slow tile') },
        { name: 'set', input: { ...box('Name'), value: 'Dana' } },
        { name: 'set', input: { ...box('Name'), value: '' } },
        { name: 'type', input: { ...box('Notes'), text: 'Blue tile for the Harbor kitchen, 40 boxes. Ring first.' } },
        { name: 'press', input: { keys: 'ControlOrMeta+V', ...box('Notes') } },
        { name: 'press', input: { keys: 'Backspace' } },
        { name: 'type', input: { text: ' at nine' } },
        { name: 'press', input: { keys: 'Tab' } },
        { name: 'press', input: { keys: 'Space', ...button('Add tile') } },
        {
          name: 'fill_form',
          input: {
            fields: [
              { ...box('Name'), value: 'Dana' },
              { ...box('City'), value: 'Northgate' },
              { target: { role: 'combobox', name: 'Size' }, value: 'Large' },
              { target: { role: 'checkbox', name: 'Rush' }, value: true },
            ],
          },
        },
        { name: 'hover', input: button('Slow tile') },
        { name: 'scroll', input: { by: { pages: 0.5 } } },
        { name: 'scroll', input: { to: 'top' } },
        { name: 'type', input: { ...box('Code'), text: 'AB12' } },
        { name: 'click', input: button('Check code') },
        { name: 'click', input: button('Slow tile') },
      ];
      await scriptReplies([...steps.map(s => ({ toolCalls: [s] })), done('All of it was done.')]);
      await panel(id, 'type-send', { text: 'Fill in the order' });
      await waitForText(id, 'All of it was done.', 90_000);
      report.ownForm = await form(id);
      report.ownHeard = {
        click: heard.filter(h => h === 'click').length,
        type: heard.filter(h => h === 'type').length,
      };
      const failures = JSON.stringify((await requests()).at(-1)).match(/error [A-Z_]+ \([^)]*\)/g);
      report.ownFailures = failures;
      const filled = report.ownForm as Record<string, string>;
      assert(
        filled.name === 'Dana' &&
          filled.notes.endsWith('Ring first at nine') &&
          filled.code === 'AB12' &&
          filled.size === 'Large',
        `its own work ${JSON.stringify(report)}`,
      );
      assert(filled.count === 'Tiles: 6' && !failures, `its own clicks ${JSON.stringify(report)}`);
      const told = report.ownHeard as { click: number; type: number };
      assert(told.click >= 7 && told.type >= 5, `the listener heard too little ${JSON.stringify(report)}`);

      // 2. The person clicks while the model thinks: the card at once, nothing done meanwhile, and after Continue the
      // click chosen before is not run; the model is told, and sees the page as it is.
      await reload();
      await scriptReplies([
        { toolCalls: [{ name: 'click', input: button('Add tile') }] },
        { toolCalls: [{ name: 'click', input: button('Add tile') }], delayMs: 1_500 },
        done('Carried on after the pause.'),
      ]);
      const asked = (await requests()).length;
      await panel(id, 'type-send', { text: 'Add two tiles' });
      await until(async () => (await form(id)).count === 'Tiles: 1', 'the first tile');
      await until(async () => (await requests()).length === asked + 2, 'the next question to the model');
      await sleep(200);
      await personClicks(id, await middle(id, '#city'));
      report.cardMs = await until(carded, 'the card after a click');
      await personPresses(id, 'Q', 'KeyQ');
      await sleep(2_500);
      report.whilePaused = { ...(await form(id)), status: (await panel(id, 'read')).status };
      const image = await chrome.tabs.captureVisibleTab(own!.id!, { format: 'png' });
      const still = report.whilePaused as Record<string, string>;
      assert(still.count === 'Tiles: 1' && still.city === 'Q', `it went on while paused ${JSON.stringify(report)}`);
      await panel(id, 'click', { label: 'Continue' });
      await waitForText(id, 'Carried on after the pause.');
      const told2 = JSON.stringify((await requests()).at(-1));
      report.modelTold = told2.includes('not run: the user clicked on the page');
      report.modelSaw = /City[^:]{0,30}focused[^:]{0,20}Q/.test(told2.split('not run:')[1] ?? '');
      report.cardGone = !(await carded());
      report.notRun = (await form(id)).count === 'Tiles: 1';
      assert(
        report.modelTold && report.modelSaw && report.cardGone && report.notRun,
        `after Continue ${JSON.stringify(report)}`,
      );

      // 3. A click while it types: it stops part way, and a message lets it go on.
      await reload();
      const long = 'Harbor Tile needs forty boxes of the blue tile by Friday. '.repeat(40).trim();
      await scriptReplies([
        { toolCalls: [{ name: 'type', input: { ...box('Notes'), text: long } }] },
        done('Read your message.'),
      ]);
      await panel(id, 'type-send', { text: 'Write the notes' });
      await until(async () => (await form(id)).notes.length > 20, 'the typing');
      await personClicks(id, await middle(id, 'h1'));
      report.cardWhileTypingMs = await until(carded, 'the card while it types');
      const part = (await form(id)).notes.length;
      await sleep(1_000);
      report.typed = { part, after: (await form(id)).notes.length, of: long.length };
      const typed = report.typed as Record<string, number>;
      assert(typed.after === part && part < long.length, `it typed on ${JSON.stringify(report)}`);
      await panel(id, 'type-send', { text: 'Leave the notes as they are' });
      await waitForText(id, 'Read your message.');
      const told3 = JSON.stringify((await requests()).at(-1));
      report.messageTold =
        told3.includes('interrupted: the user clicked') && told3.includes('Leave the notes as they are');
      assert(report.messageTold, `the message ${JSON.stringify(report)}`);

      // 3b. A click right after its own, in the time in which a click could be its own (LATE_MS): its own press accounts
      // for one click, so this one is the person's, at every moment of that time.
      report.rightAfterMs = [];
      for (const wait of [0, 60, 150]) {
        await reload();
        await scriptReplies([
          { toolCalls: [{ name: 'click', input: button('Add tile') }] },
          { toolCalls: [{ name: 'click', input: button('Add tile') }], delayMs: 1_000 },
          done(`Carried on after ${wait}.`),
        ]);
        const at = await middle(id, 'h1');
        const pressed = new Promise<void>(resolve => {
          const own = (message: unknown) => {
            if ((message as { type?: string })?.type !== PERSON_INPUT) return;
            chrome.runtime.onMessage.removeListener(own);
            resolve();
          };
          chrome.runtime.onMessage.addListener(own);
        });
        await panel(id, 'type-send', { text: 'Add two tiles' });
        await pressed;
        if (wait) await sleep(wait);
        await personClicks(id, at);
        const cardMs = await until(carded, `the card after a click ${wait} ms after its own`);
        // The person's click can land between its own press and release, which may then add no tile.
        await sleep(100);
        const tiles = (await form(id)).count;
        await sleep(1_500);
        (report.rightAfterMs as unknown[]).push({ wait, cardMs, tiles, later: (await form(id)).count });
        assert(
          (await form(id)).count === tiles && (tiles === 'Tiles: 1' || (wait === 0 && tiles === 'Tiles: 0')),
          `it went on after ${wait} ms ${JSON.stringify(report)}`,
        );
        await panel(id, 'click', { label: 'Continue' });
        await waitForText(id, `Carried on after ${wait}.`);
      }

      // 4. What does not count: moving, scrolling, a right click, the list's scrollbar, copying, the arrow keys on the
      // page. Then a key in the frame of the other site, which does; and Stop while it is paused.
      await reload();
      await scriptReplies([
        { toolCalls: [{ name: 'click', input: button('Add tile') }] },
        { text: 'Slow.', delayMs: 20_000 },
      ]);
      await panel(id, 'type-send', { text: 'Add one tile' });
      await until(async () => (await form(id)).count === 'Tiles: 1', 'the tile');
      await sleep(1_500);
      const h1 = await middle(id, 'h1');
      const list = (await middle(id, '#list')) as { x: number; y: number; right: number };
      const mouse = (type: string, extra: object = {}) =>
        sendRaw(id, undefined, 'Input.dispatchMouseEvent', { type, ...h1, ...extra });
      const quiet: Record<string, () => Promise<unknown>> = {
        moving: () => mouse('mouseMoved'),
        wheel: () => mouse('mouseWheel', { deltaX: 0, deltaY: 40 }),
        wheelBack: () => mouse('mouseWheel', { deltaX: 0, deltaY: -40 }),
        rightClick: () => personClicks(id, h1, 'right'),
        // Over the list, so its scrollbar shows where scrollbars float over the page.
        listWheel: () => mouse('mouseWheel', { x: list.right - 6, y: list.y, deltaX: 0, deltaY: 40 }),
        listScrollbar: () => personClicks(id, { x: list.right - 6, y: list.y }),
        arrowOnPage: () => personPresses(id, 'ArrowDown', 'ArrowDown', { windowsVirtualKeyCode: 40 }),
        copy: () => personPresses(id, 'c', 'KeyC', { modifiers: 4 }),
        shiftAlone: () => personPresses(id, 'Shift', 'ShiftLeft', { windowsVirtualKeyCode: 16, modifiers: 8 }),
      };
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => (document.activeElement as HTMLElement | null)?.blur(),
      });
      const counted: string[] = [];
      for (const [name, act] of Object.entries(quiet)) {
        const before = heard.length;
        await act();
        await sleep(250);
        if (heard.length !== before) counted.push(name);
      }
      report.counted = counted;
      assert(!counted.length && !(await carded()), `it counted too much ${JSON.stringify(report)}`);
      await chrome.scripting.executeScript({
        target: { tabId: id },
        func: () => scrollTo(0, 0),
      });
      const frame = await middle(id, 'iframe');
      await personClicks(id, frame);
      report.cardFromFrameMs = await until(carded, 'the card after a click in the frame');
      await panel(id, 'click', { label: 'Stop' });
      await until(async () => (await panel(id, 'read')).status === 'Stopped', 'Stopped');
      report.stopWhilePaused = !(await carded());
      assert(report.stopWhilePaused, 'the card stayed after Stop');
      // Nobody works in the page now: the listener is gone.
      await sleep(300);
      const left = heard.length;
      await personClicks(id, h1).catch(() => undefined);
      report.heardAfter = heard.length - left;

      // 5. A page it only opened: a click there does not disturb an answer, and comes before the next action instead.
      await reload();
      await scriptReplies([
        { toolCalls: [{ name: 'navigate', input: { url: `${FIXTURE_ORIGIN}/pause.html?again` } }] },
        { toolCalls: [{ name: 'read', input: {} }], delayMs: 1_000 },
        { text: 'Nothing is ordered yet.', delayMs: 800 },
      ]);
      await panel(id, 'type-send', { text: 'What is ordered?' });
      await until(async () => (await chrome.tabs.get(id)).url!.includes('again'), 'the page');
      await sleep(600);
      await personClicks(id, await middle(id, '#add'));
      let shown = false;
      for (let i = 0; i < 10; i++) {
        await sleep(100);
        shown ||= await carded();
      }
      await waitForText(id, 'Nothing is ordered yet.');
      report.onlyOpened = { shown, count: (await form(id)).count };
      assert(!shown && (await form(id)).count === 'Tiles: 1', `an answer was disturbed ${JSON.stringify(report)}`);
      await reload();
      await scriptReplies([
        { toolCalls: [{ name: 'navigate', input: { url: `${FIXTURE_ORIGIN}/pause.html?third` } }] },
        { toolCalls: [{ name: 'click', input: button('Add tile') }], delayMs: 1_500 },
        done('Held back first.'),
      ]);
      await panel(id, 'type-send', { text: 'Open it and add a tile' });
      await until(async () => (await chrome.tabs.get(id)).url!.includes('third'), 'the page');
      await sleep(600);
      await personClicks(id, await middle(id, '#city'));
      await until(carded, 'the card before its first action');
      report.heldBack = (await form(id)).count === 'Tiles: 0';
      await panel(id, 'click', { label: 'Continue' });
      await waitForText(id, 'Held back first.');
      assert(report.heldBack && (await form(id)).count === 'Tiles: 0', `not held back ${JSON.stringify(report)}`);
      return { ...report, image };
    } finally {
      chrome.runtime.onMessage.removeListener(listener);
      for (const tab of [view, page]) await chrome.tabs.remove(tab.id!).catch(() => undefined);
    }
  },
});
