// Page comments on a page you name (Aaron 2026-12-08: "Have we tested this on GHL and meta ads?"). The fixture page
// proves the rules; this check tries them where they have to hold: a real site's own page, with its own rules about
// scripts and styles, its own frames from other sites, and markup nobody here wrote. It names no site: the address
// comes with the run.
//
//   pnpm autorun page-comments-site --real-ua --args '{"url":"https://…"}'
//
// It works as a person would, with real clicks through the debugger: Add comment, a pin on the first plain element it
// finds, a rectangle drawn around it, then (when the page embeds a frame from somewhere) a pin on the frame and a
// circle drawn on it. It reports what held: the layer drawn with its own look, each comment kept with its picture,
// the page still where it was (no press went through), and every pin found again after a reload. A page with no
// embedded frame reports `frames: 0`, and the frame steps are left out, not failed.
//
// `commandCenter` and `accessToken` are as in the page-comments check: the fixture server's stand-in by default.
// `wait` is how long the page gets to draw after it loads (5 s by default), `frame` picks the frame by its number
// when the page has several, `width` / `height` size the window, and `scroll` scrolls the page down by that many
// pixels first (for a frame that is further down).
import { sendRaw } from '@src/browser-control';
import { commandCenterStorage } from '@src/store/command-center';
import type { CommandCenterConnection } from '@src/store/command-center';
import { commentPagesStorage, commentPinsStorage, commentTabsStorage, pageKeyOf } from '@src/store/page-comments';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { call } from '../rpc';
import { sleep, waitForLoad } from './helpers';
import { inPage, measurePicture, readLayerInPage, until, withoutImages } from './page-comments';
import type { Kept, Rect } from './page-comments';
import { panel } from './panel-chat';
import { defineCheck } from './registry';

interface Found {
  view: { w: number; h: number };
  /** A plain element near the top of the page: something a person would point at. */
  element: (Rect & { what: string }) | null;
  /** The embedded frames on screen that are big enough to draw on, with the site each is from. */
  frames: Array<Rect & { from: string; title: string }>;
  /** Every embedded frame of the page, on screen or not. */
  allFrames: number;
}

/** Runs in the page before the picker starts: what there is to comment on. */
function findTargetsInPage(): Found {
  const view = { w: window.innerWidth, h: window.innerHeight };
  const onTop = (el: Element, r: DOMRect) => {
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (top === el || el.contains(top));
  };
  let element: Found['element'] = null;
  for (const el of document.querySelectorAll('h1,h2,h3,button,a[href],label,p,li,span,div')) {
    const own = [...el.childNodes]
      .filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.nodeValue ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (own.length < 3) continue;
    const r = el.getBoundingClientRect();
    // Clear of the picker's own bar at the top, and with room around it for a drawn rectangle.
    if (r.width < 40 || r.height < 14 || r.width > 700 || r.height > 160) continue;
    if (r.top < 90 || r.left < 24 || r.right > view.w - 24 || r.bottom > view.h - 60) continue;
    if (!onTop(el, r)) continue;
    element = {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      what: `${el.localName} "${own.slice(0, 40)}"`,
    };
    break;
  }
  const all = [...document.querySelectorAll('iframe')];
  const frames = all.flatMap(frame => {
    const r = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    const shown = {
      left: Math.max(r.left, 0),
      top: Math.max(r.top, 0),
      right: Math.min(r.right, view.w),
      bottom: Math.min(r.bottom, view.h),
    };
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return [];
    if (shown.right - shown.left < 240 || shown.bottom - shown.top < 140 || !onTop(frame, r)) return [];
    let from = '';
    try {
      from = new URL(frame.getAttribute('src') ?? '', location.href).host;
    } catch {
      // A frame with no address of its own.
    }
    return [{ left: r.left, top: r.top, width: r.width, height: r.height, from, title: frame.title }];
  });
  return { view, element, frames, allFrames: all.length };
}

/** Runs in the page: scrolls it down by so many pixels, to bring a frame further down onto the screen. */
function scrollPageTo(top: number): void {
  window.scrollTo(0, top);
}

/** Runs in the page: whether the layer's own look reached it (a site's rules about styles could keep it out). */
function layerLookInPage(): { bar: string; pin: number } | null {
  const host = document.querySelector('div[data-bash-ai-comments]');
  const shadow =
    host &&
    (
      chrome as unknown as { dom: { openOrClosedShadowRoot(el: Element): ShadowRoot | null } }
    ).dom.openOrClosedShadowRoot(host);
  const bar = shadow?.querySelector('.bar');
  if (!shadow || !bar) return null;
  const style = getComputedStyle(bar);
  const pin = shadow.querySelector('.pin');
  return { bar: `${style.position} ${style.backgroundColor}`, pin: pin ? pin.getBoundingClientRect().width : 0 };
}

defineCheck({
  name: 'page-comments-site',
  title: 'Page comments on a page you name',
  description:
    'On a real page given with --args {"url": …}: a pin, a drawn rectangle, and a pin and a circle on an embedded frame when there is one; each kept with its picture, no press going through, all found again after a reload.',
  async run(args) {
    const url = typeof args.url === 'string' ? args.url : '';
    if (!pageKeyOf(url)) throw new Error('name the page: --args \'{"url":"https://…"}\'');
    const settle = typeof args.wait === 'number' ? args.wait : 5_000;
    const base = typeof args.commandCenter === 'string' ? args.commandCenter : `${FIXTURE_ORIGIN}/__cc`;
    const standIn = base.startsWith(`${FIXTURE_ORIGIN}/__cc`);
    const token = typeof args.accessToken === 'string' ? args.accessToken : 'fixture-token';
    const before = await commandCenterStorage.get();
    const connection: CommandCenterConnection = {
      url: base,
      clientId: 'fixture-client',
      accessToken: token,
      refreshToken: 'fixture-refresh',
      expiresAt: new Date(Date.now() + 6 * 3_600_000).toISOString(),
      user: { id: 'm-self', name: 'Casey Check', email: 'casey@example.test', role: 'developer' },
      models: [],
      tools: [],
      syncedAt: new Date().toISOString(),
    };
    await commandCenterStorage.set(connection);
    await commentPagesStorage.set(null);
    await commentPinsStorage.set({ show: true });
    if (standIn) await fetch(`${base}/reset`, { method: 'POST' });

    const kept = async (): Promise<Kept[]> => {
      const response = await fetch(`${base}/api/ai-browser/comments?scope=mine`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return ((await response.json()) as { data: { comments: Kept[] } }).data.comments;
    };

    const home = await chrome.windows.create({
      url,
      focused: true,
      width: typeof args.width === 'number' ? args.width : 1_360,
      height: typeof args.height === 'number' ? args.height : 900,
    });
    const id = home!.tabs![0].id!;
    await waitForLoad(id, 30_000);
    await sleep(settle);
    const view = await chrome.windows.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${id}`),
      focused: false,
      width: 440,
      height: 860,
    });
    await waitForLoad(view!.tabs![0].id!);
    await sleep(700);
    await chrome.windows.update(home!.id!, { focused: true }).catch(() => undefined);
    await call('session.attach', { tabId: id });
    await sleep(600);

    const send = (method: string, params: Record<string, unknown>) => sendRaw(id, undefined, method, params, 10_000);
    const move = (x: number, y: number) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    const click = async (x: number, y: number) => {
      const at = { x, y, button: 'left', clickCount: 1 };
      await move(x, y);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    };
    const drag = async (box: Rect) => {
      const [x0, y0, x1, y1] = [box.left, box.top, box.left + box.width, box.top + box.height];
      await move(x0, y0);
      await send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: x0,
        y: y0,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      for (let step = 1; step <= 6; step++) {
        await send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: x0 + ((x1 - x0) * step) / 6,
          y: y0 + ((y1 - y0) * step) / 6,
          button: 'left',
          buttons: 1,
        });
      }
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: x1,
        y: y1,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
    };
    const key = async (name: string, code: number) => {
      const event = { key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    };
    const layer = () => inPage(id, readLayerInPage, []);
    const say = async (label: string) => (await panel(id, 'click', { label })).ok;
    const tabs = async () => (await chrome.tabs.query({})).length;
    const address = async () => (await chrome.tabs.get(id)).url ?? '';
    const screen = async () => {
      const shot = await send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
      return shot ? `data:image/png;base64,${(shot as { data: string }).data}` : null;
    };
    const sameBox = (a: Rect | null | undefined, b: Rect, by = 5) =>
      !!a &&
      Math.abs(a.left - b.left) <= by &&
      Math.abs(a.top - b.top) <= by &&
      Math.abs(a.width - b.width) <= by &&
      Math.abs(a.height - b.height) <= by;

    /** Writes the comment the picker just started and sends it; true when Command Center kept one more. */
    const write = async (text: string): Promise<boolean> => {
      const open = await until(layer, l => l.card.shown && !!l.card.field, 5_000);
      if (!open.card.field) return false;
      const count = (await kept()).length;
      await send('Input.insertText', { text });
      await sleep(150);
      const button = (await layer()).card.buttons.find(x => x.text === 'Comment');
      if (!button) return false;
      await click(button.x, button.y);
      const made = (await until(kept, list => list.length === count + 1, 10_000)).length === count + 1;
      // On a real connection the layer is a moment behind Command Center (the picture goes up after the comment):
      // the next step starts once the comment's box has closed, as a person's would.
      await until(layer, l => !l.card.shown, 8_000);
      return made;
    };

    const report: Record<string, unknown> = {};
    try {
      const landed = await address();
      report.page = pageKeyOf(landed);
      report.title = (await chrome.tabs.get(id)).title;
      if (typeof args.scroll === 'number') {
        await inPage(id, scrollPageTo, [args.scroll]);
        await sleep(400);
      }
      const found = await inPage(id, findTargetsInPage, []);
      const frame = found.frames[typeof args.frame === 'number' ? args.frame : 0] ?? null;
      report.found = {
        element: found.element?.what ?? null,
        frames: found.frames.length,
        allFrames: found.allFrames,
        view: found.view,
      };
      report.frame = frame && { from: frame.from, title: frame.title, width: frame.width, height: frame.height };
      if (!found.element && !frame) throw new Error('nothing to point at on this page as it is on screen');
      const tabsBefore = await tabs();

      // 1. The picker starts, and the layer has its own look on this site.
      report.viewOpens = await say('Comments');
      await sleep(500);
      report.addComment = await say('Add comment');
      report.pickerOn = (await until(layer, l => l.bar, 8_000)).bar;
      if (!report.pickerOn) {
        throw new Error(
          `the picker did not start: ${JSON.stringify({ panel: (await panel(id, 'read'))?.body, tab: (await commentTabsStorage.get()).tabs[String(id)] ?? null })}`,
        );
      }
      const look = await inPage(id, layerLookInPage, []);
      report.look = look;
      report.layerHasItsLook = look?.bar === 'fixed rgb(15, 21, 56)';

      // 2. A pin on a plain element, and a rectangle drawn around it.
      if (found.element) {
        const el = found.element;
        await move(el.left + el.width / 2, el.top + el.height / 2);
        report.hoverOutline = (await until(layer, l => l.highlight, 3_000)).highlight;
        await click(el.left + el.width / 2, el.top + el.height / 2);
        report.pinMade = await write('Check: a pin on this');
        const around = {
          left: Math.max(8, el.left - 14),
          top: Math.max(70, el.top - 12),
          width: Math.min(el.width + 28, found.view.w - 16 - Math.max(8, el.left - 14)),
          height: el.height + 24,
        };
        await drag(around);
        report.rectMade = await write('Check: a rectangle around this');
        report.rectDrawn = (
          await until(layer, l => l.marks.some(m => !m.ellipse && sameBox(m, around)), 5_000)
        ).marks.some(m => !m.ellipse && sameBox(m, around));
      }

      // 2b. A press while a comment is being kept starts nothing (found on the live Command Center, 2026-12-08: a
      // comment takes about a second to be kept there, and a shape drawn in that second opened a box that closed by
      // itself when the first comment landed). The stand-in is made as slow as a real connection for this one.
      if (standIn && found.element) {
        const el = found.element;
        await fetch(`${base}/slow`, { method: 'POST', body: JSON.stringify({ ms: 1_500 }) });
        const count = (await kept()).length;
        await click(el.left + el.width / 2, el.top + el.height / 2);
        const open = await until(layer, l => l.card.shown && !!l.card.field, 5_000);
        if (open.card.field) {
          await click(open.card.field.x, open.card.field.y);
          await send('Input.insertText', { text: 'Check: kept slowly' });
          await sleep(150);
          const button = (await layer()).card.buttons.find(x => x.text === 'Comment');
          if (button) await click(button.x, button.y);
          // Past the picture, inside the wait for Command Center.
          await sleep(700);
          const notYet = (await kept()).length === count;
          const top = Math.min(el.top + el.height + 40, found.view.h - 150);
          await drag({ left: Math.max(24, el.left), top, width: 140, height: 70 });
          const during = await layer();
          report.pressWhileKeeping = {
            stillKeeping: notYet,
            startedAShape: !!during.drawing,
            boxOpen: during.card.shown,
          };
          report.pressWhileKeepingStartsNothing = notYet && !during.drawing && during.card.shown;
          report.slowCommentKept = (await until(kept, list => list.length === count + 1, 10_000)).length === count + 1;
          report.boxClosedWhenKept = !(await until(layer, l => !l.card.shown, 8_000)).card.shown;
        }
        await fetch(`${base}/slow`, { method: 'POST', body: JSON.stringify({ ms: 0 }) });
      }

      // 3. The embedded frame: outlined under the pointer, a pin where it was pressed, and a circle drawn on it.
      if (frame) {
        const shown = {
          left: Math.max(frame.left, 0),
          top: Math.max(frame.top, 70),
          right: Math.min(frame.left + frame.width, found.view.w),
          bottom: Math.min(frame.top + frame.height, found.view.h),
        };
        const [w, h] = [shown.right - shown.left, shown.bottom - shown.top];
        await move(shown.left + w * 0.5, shown.top + h * 0.5);
        report.frameOutlined = sameBox((await until(layer, l => sameBox(l.hl, frame), 3_000)).hl, frame);
        await click(shown.left + w * 0.5, shown.top + h * 0.5);
        report.framePinMade = await write('Check: a pin on the embedded frame');
        const circleTool = (await layer()).tools.find(t => t.label === 'Circle');
        if (circleTool) await click(circleTool.x, circleTool.y);
        await sleep(200);
        const oval = { left: shown.left + w * 0.15, top: shown.top + h * 0.2, width: w * 0.4, height: h * 0.45 };
        await drag(oval);
        report.frameCircleMade = await write('Check: a circle on the embedded frame');
        report.frameCircleDrawn = (
          await until(layer, l => l.marks.some(m => m.ellipse && sameBox(m, oval)), 5_000)
        ).marks.some(m => m.ellipse && sameBox(m, oval));
      }

      // 4. No press went through to the page: it is where it was, and nothing new opened.
      report.pageStayed = pageKeyOf(await address()) === pageKeyOf(landed);
      report.nothingOpened = (await tabs()) === tabsBefore;
      report.image = await screen();
      await key('Escape', 27);
      await until(layer, l => !l.bar, 3_000);

      // 5. What Command Center kept: each comment on this page, on what, with its picture.
      const rows = (await until(kept, list => list.every(c => c.picture), 8_000)).filter(
        c => c.pageKey === report.page,
      );
      const pictures = await Promise.all(rows.map(row => measurePicture(base, token, row)));
      report.kept = rows.map((row, i) => ({
        number: row.number,
        body: row.body,
        on: row.anchor?.tag,
        shape: row.anchor?.shape?.kind ?? 'pin',
        picture: pictures[i] && {
          width: pictures[i]!.width,
          height: pictures[i]!.height,
        },
        png: pictures[i]?.png,
      }));
      const made = [
        report.pinMade,
        report.rectMade,
        report.slowCommentKept,
        report.framePinMade,
        report.frameCircleMade,
      ].filter(Boolean).length;
      report.everyCommentKept = rows.length === made && made > 0;
      // Whether the layer's own boxes are out of a picture is told by their colour on the fixture's white page; a
      // real page may have that colour itself, so here the pictures are in the report to be looked at.
      report.everyCommentHasPicture =
        pictures.length > 0 && pictures.every(p => !!p && p.type === 'image/jpeg' && p.width >= 300 && p.height >= 200);
      if (frame) {
        const onFrame = rows.filter(row => row.body.includes('embedded frame'));
        report.frameCommentsOnTheFrame = onFrame.length === 2 && onFrame.every(row => row.anchor?.tag === 'iframe');
      }

      // 6. A reload: the page is drawn again from nothing, and every pin finds its element.
      await chrome.tabs.reload(id);
      await waitForLoad(id, 30_000);
      await sleep(settle);
      const back = await until(layer, l => l.pins.filter(p => p.shown).length >= rows.length, 15_000);
      const record = (await commentTabsStorage.get()).tabs[String(id)] ?? null;
      report.afterReload = {
        pins: back.pins.filter(p => p.shown).length,
        of: rows.length,
        shapes: back.marks.length,
        mayHaveMoved: back.pins.filter(p => p.moved).length,
        notFound: record?.missing.length ?? null,
      };
      report.foundAgain = back.pins.filter(p => p.shown).length === rows.length && (record?.missing.length ?? 0) === 0;
      report.imageAfterReload = await screen();

      const skip = new Set([
        'page',
        'title',
        'found',
        'frame',
        'look',
        'pressWhileKeeping',
        'image',
        'kept',
        'afterReload',
        'imageAfterReload',
      ]);
      const failed = Object.entries(report).filter(([name, value]) => !skip.has(name) && value !== true);
      if (failed.length)
        throw new Error(`failed: ${failed.map(([name]) => name).join(', ')} ${JSON.stringify(withoutImages(report))}`);
      return report;
    } catch (error) {
      if (error instanceof Error && !error.message.startsWith('failed:')) {
        error.message = `${error.message} after ${JSON.stringify(withoutImages(report))}`;
      }
      throw error;
    } finally {
      await call('session.detach', { tabId: id }).catch(() => undefined);
      await chrome.windows.remove(view!.id!).catch(() => undefined);
      await chrome.windows.remove(home!.id!).catch(() => undefined);
      await commandCenterStorage.set(before);
      await commentPagesStorage.set(null);
      if (standIn) await fetch(`${base}/reset`, { method: 'POST' }).catch(() => undefined);
    }
  },
});
