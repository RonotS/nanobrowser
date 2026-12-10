// Page comments, end to end in a real page (Aaron 2026-12-08: "a Markup clone … inside Bash AI"; "I want everything
// to be live and also interactive"). The check works as a person would: the panel's Comments view beside a page, real
// mouse clicks and typing through the debugger, and a Command Center that keeps the comments: the fixture server's
// stand-in by default, or a real one (`--args '{"commandCenter":"http://localhost:3111","accessToken":"…"}'`, which
// must know the two people the fixture names).
//
// What it proves: a click in pick mode comments on the element and never reaches the page, while the page still
// scrolls; a pin stays on its element through a scroll, an inner scrolling box, a reload, re-sorted rows, redrawn
// nodes, a number that moved on and a renamed label; a removed element is reported as not on the page; a thread takes
// a reply and Done; another view of the same app (a hash route) has its own pins; a row of the checklist opens its
// page and its pin; Send puts comments on a teammate's list; a share link gets pictures of every page with the pins
// numbered, and can be switched off; and the pins are out of the way while the agent works in the tab.
//
// Shapes, frames and pictures (Aaron that evening: "For the embedded frames, allow user to draw a circle or rectangle
// instead of a pin"; "under the comment section, also show the screenshot"): a press over an embedded page from
// another site marks the frame and never reaches what is inside it; a drag draws a rectangle or a circle that is
// kept as parts of its element and found again after a reload; every comment made gets a picture of the part of the
// page it is on, with the layer's own boxes out of it and a card number painted over; and the picture shows under
// the comment in the panel and in its thread on the page.
//
// Who a comment is for (Aaron 2026-12-09: "how will I receive the comments from Bashir or from anyone else who wants to
// send an issue?"): the box of a new comment picks a teammate, and the next box starts on that pick; a thread changes
// it or clears it; a comment a teammate sends to the person is an amber pin, puts a dot on the rail's Comments icon,
// and the view opens on For me, which takes the dot away; From me lists by the teammate each comment is for.
import { sendRaw } from '@src/browser-control';
import { commandCenterStorage } from '@src/store/command-center';
import type { CommandCenterConnection } from '@src/store/command-center';
import {
  commentPagesStorage,
  commentPinsStorage,
  commentTabsStorage,
  commentsForStorage,
  commentsSeenStorage,
  pageKeyOf,
} from '@src/store/page-comments';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { call } from '../rpc';
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel } from './panel-chat';

const PAGE = `${FIXTURE_ORIGIN}/comments.html`;

export interface LayerRead {
  present: boolean;
  hidden: boolean;
  bar: boolean;
  highlight: boolean;
  /** The outline of what the next comment is on, the shape being drawn, and the saved shapes. */
  hl: Rect | null;
  drawing: Rect | null;
  marks: Array<Rect & { ellipse: boolean }>;
  /** The picker's shape buttons. */
  tools: Array<{ label: string; x: number; y: number; pressed: boolean }>;
  pins: Array<{
    n: number;
    x: number;
    y: number;
    cx: number;
    cy: number;
    shown: boolean;
    moved: boolean;
    /** Amber: sent to the person. */
    forMe: boolean;
  }>;
  card: {
    shown: boolean;
    text: string;
    field: { x: number; y: number } | null;
    buttons: Array<{ text: string; x: number; y: number }>;
    /** Who the comment is for, as its "For" list shows it; null when the list is not drawn. */
    forWho: string | null;
    /** The thread shows its comment's picture. */
    picture: { x: number; y: number; width: number } | null;
  };
  /** The picture is open large. */
  zoom: boolean;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Runs in the page, in the extension's world: only an extension can open the layer's closed shadow root. */
export function readLayerInPage(): LayerRead {
  const none: LayerRead = {
    present: false,
    hidden: false,
    bar: false,
    highlight: false,
    hl: null,
    drawing: null,
    marks: [],
    tools: [],
    pins: [],
    card: { shown: false, text: '', field: null, buttons: [], forWho: null, picture: null },
    zoom: false,
  };
  const host = document.querySelector('div[data-bash-ai-comments]');
  if (!host) return none;
  const shadow = (
    chrome as unknown as { dom: { openOrClosedShadowRoot(el: Element): ShadowRoot | null } }
  ).dom.openOrClosedShadowRoot(host);
  const root = shadow?.querySelector<HTMLElement>('.root');
  if (!shadow || !root) return none;
  const off = root.hasAttribute('hidden');
  const shown = (el: Element | null) => !!el && getComputedStyle(el).display !== 'none';
  const middle = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const rect = (el: Element | null): Rect | null => {
    if (off || !el || !shown(el)) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };
  const card = shadow.querySelector<HTMLElement>('.card');
  const field = card?.querySelector('textarea') ?? null;
  const picture = card?.querySelector<HTMLCanvasElement>('canvas.shot') ?? null;
  const forWho = card?.querySelector<HTMLSelectElement>('select.who-for') ?? null;
  return {
    present: true,
    hidden: off,
    bar: !off && shown(shadow.querySelector('.bar')),
    highlight: !off && shown(shadow.querySelector('.hl')),
    hl: rect(shadow.querySelector('.hl')),
    drawing: rect(shadow.querySelector('.draw')),
    marks: [...shadow.querySelectorAll('.mark')].flatMap(mark => {
      const r = rect(mark);
      return r ? [{ ...r, ellipse: mark.classList.contains('ellipse') }] : [];
    }),
    tools: [...shadow.querySelectorAll('.tool')].map(tool => ({
      label: tool.getAttribute('aria-label') ?? '',
      ...middle(tool),
      pressed: tool.getAttribute('aria-pressed') === 'true',
    })),
    pins: [...shadow.querySelectorAll<HTMLElement>('.pin')].map(pin => {
      const r = pin.getBoundingClientRect();
      // A pin's point is its bottom left corner.
      return {
        n: Number(pin.textContent),
        x: r.left,
        y: r.bottom,
        cx: r.left + r.width / 2,
        cy: r.top + r.height / 2,
        shown: !off && shown(pin),
        moved: pin.classList.contains('moved'),
        forMe: pin.classList.contains('forme'),
      };
    }),
    card: {
      shown: !off && shown(card),
      text: card?.innerText ?? '',
      field: field ? middle(field) : null,
      buttons: [...(card?.querySelectorAll('button') ?? [])].map(b => ({
        text: b.textContent ?? '',
        ...middle(b),
      })),
      forWho: forWho ? (forWho.selectedOptions[0]?.textContent ?? '') : null,
      picture: picture && picture.width > 0 ? { ...middle(picture), width: picture.width } : null,
    },
    zoom: !off && shown(shadow.querySelector('.zoom')),
  };
}

/**
 * Runs in the page, in the extension's world: picks who the open box's comment is for. A native list opens its own
 * pop-up, which the debugger's mouse cannot press in a headless browser, so the choice is made as the list makes it.
 */
function pickForInPage(value: string): boolean {
  const host = document.querySelector('div[data-bash-ai-comments]');
  const shadow =
    host &&
    (
      chrome as unknown as { dom: { openOrClosedShadowRoot(el: Element): ShadowRoot | null } }
    ).dom.openOrClosedShadowRoot(host);
  const select = shadow?.querySelector<HTMLSelectElement>('.card select.who-for');
  if (!select || select.disabled) return false;
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value === value;
}

interface Target {
  sel: string;
  text?: string;
  index?: number;
}

interface Box {
  found: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
}

/** Runs in the page: the box of the target as it is now, scrolled to the middle of the screen first when asked. */
function boxInPage(target: Target, bring: boolean): Box {
  const el = [...document.querySelectorAll(target.sel)].filter(
    e => target.text === undefined || e.textContent?.trim() === target.text,
  )[target.index ?? 0];
  if (!el) return { found: false, left: 0, top: 0, right: 0, bottom: 0, cx: 0, cy: 0 };
  if (bring) el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
  const r = el.getBoundingClientRect();
  return {
    found: true,
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    cx: r.left + r.width / 2,
    cy: r.top + r.height / 2,
  };
}

export async function inPage<A extends unknown[], R>(tabId: number, func: (...args: A) => R, args: A): Promise<R> {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func, args } as never);
  return (result as { result: R }).result;
}

/** A value of the page's own script world. */
export async function inMain<R>(tabId: number, func: () => R): Promise<R> {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func, world: 'MAIN' });
  return result.result as R;
}

export async function until<T>(read: () => Promise<T>, good: (value: T) => boolean, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  let last = await read();
  while (!good(last) && Date.now() < end) {
    await sleep(120);
    last = await read();
  }
  return last;
}

export interface Kept {
  id: string;
  pageKey: string;
  number: number;
  body: string;
  status: string;
  assignee: { id: string } | null;
  replies: Array<{ body: string }>;
  anchor: {
    tag: string;
    at: { x: number; y: number };
    shape?: { kind: string; x: number; y: number; w: number; h: number };
  } | null;
  picture: { path: string; width: number | null; height: number | null } | null;
}

/** What is painted over a card number in a picture, and the layer's own dark boxes (the bar, a thread). */
const PAINT = { mask: [0x1f, 0x29, 0x37], box: [0x0f, 0x15, 0x38] };

/** A report without its pictures, for an error's message. */
export const withoutImages = (value: unknown): unknown =>
  typeof value === 'string' && value.startsWith('data:image/')
    ? undefined
    : Array.isArray(value)
      ? value.map(withoutImages)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutImages(v)]))
        : value;

/**
 * A comment's picture as Command Center keeps it: its size, how many of its pixels have each of the colours of
 * `PAINT` (within what JPEG does to a flat colour), and how many are the blue of the layer's outline (a thin line
 * comes out of a JPEG paler than it went in, so: clearly more blue than red or green). `png` is the picture
 * itself, for the report.
 */
export async function measurePicture(
  base: string,
  token: string,
  row: Kept | undefined,
): Promise<{
  type: string;
  width: number;
  height: number;
  mask: number;
  blue: number;
  box: number;
  png: string;
} | null> {
  if (!row?.picture) return null;
  const response = await fetch(`${base.replace(/\/+$/, '')}${row.picture.path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  const near = (i: number, [r, g, b]: number[], by: number) =>
    Math.abs(data[i] - r) <= by && Math.abs(data[i + 1] - g) <= by && Math.abs(data[i + 2] - b) <= by;
  const count = { mask: 0, blue: 0, box: 0 };
  for (let i = 0; i < data.length; i += 4) {
    if (near(i, PAINT.mask, 8)) count.mask++;
    else if (near(i, PAINT.box, 8)) count.box++;
    else if (data[i + 2] > 150 && data[i + 2] - data[i] > 60 && data[i + 2] - data[i + 1] > 40) count.blue++;
  }
  const size = { type: blob.type, width: bitmap.width, height: bitmap.height };
  bitmap.close();
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { ...size, ...count, png: `data:image/png;base64,${btoa(binary)}` };
}

defineCheck({
  name: 'page-comments',
  title: 'Page comments',
  description:
    'Pins comments on a page with real clicks; they stay on their elements through scrolls, a reload and page changes; threads, the checklist, Send, a share link with pictures; hidden while the agent works.',
  async run(args) {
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
    await commentsForStorage.set({ to: null });
    await commentsSeenStorage.set({ forMe: null });
    if (standIn) await fetch(`${base}/reset`, { method: 'POST' });

    const pictureOf = (row: Kept | undefined) => measurePicture(base, token, row);

    /** Command Center's comments, asked as the person signed in. */
    const kept = async (): Promise<Kept[]> => {
      const response = await fetch(`${base}/api/ai-browser/comments?scope=mine`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return ((await response.json()) as { data: { comments: Kept[] } }).data.comments;
    };
    const api = async <T>(path: string): Promise<T> => {
      const response = await fetch(`${base}/api/ai-browser/comments${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return ((await response.json()) as { data: T }).data;
    };

    const page = await chrome.tabs.create({ url: PAGE, active: true });
    await waitForLoad(page.id!);
    const id = page.id!;
    const view = await chrome.windows.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${id}`),
      focused: false,
      width: 440,
      height: 860,
    });
    const viewTab = view!.tabs![0].id!;
    await waitForLoad(viewTab);
    await sleep(700);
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
    /** A drag with the left button held, in steps; `during` runs before the button is let go. */
    const drag = async (x0: number, y0: number, x1: number, y1: number, during?: () => Promise<void>) => {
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
      await during?.();
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: x1,
        y: y1,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
    };
    const wheel = (x: number, y: number, deltaY: number) =>
      send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    const key = async (name: string, code: number, modifiers = 0) => {
      const event = { key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers };
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    };
    const layer = () => inPage(id, readLayerInPage, []);
    /** What a person sees now: the page, and the panel beside it (for the report; null when not taken). */
    const pagePicture = async () => {
      const shot = await send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
      return shot ? `data:image/png;base64,${(shot as { data: string }).data}` : null;
    };
    const panelPicture = () => chrome.tabs.captureVisibleTab(view!.id!, { format: 'png' }).catch(() => null);
    const box = (target: Target, bring = false) => inPage(id, boxInPage, [target, bring]);
    const heard = async () =>
      (await inMain(id, () => (window as unknown as { heard?: string[] }).heard?.slice() ?? null)) ?? [];
    const scrollY = async () => (await inMain(id, () => window.scrollY)) ?? 0;
    const tabRecord = async () => (await commentTabsStorage.get()).tabs[String(id)] ?? null;
    const body = async () => (await panel(id, 'read'))?.body ?? '';
    const say = async (label: string, extra: Record<string, unknown> = {}) =>
      (await panel(id, 'click', { label, ...extra })).ok;

    /** Whether pin `n` sits on the target now (the target is brought to the middle of the screen first). */
    const pinOn = async (n: number, target: Target, ms = 6_000): Promise<boolean> => {
      const read = async () => {
        const b = await box(target, true);
        await sleep(250);
        const now = await box(target);
        const pin = (await layer()).pins.find(p => p.n === n && p.shown);
        return (
          b.found &&
          !!pin &&
          pin.x >= now.left - 3 &&
          pin.x <= now.right + 3 &&
          pin.y >= now.top - 3 &&
          pin.y <= now.bottom + 3
        );
      };
      return until(read, Boolean, ms);
    };

    /** Whether two boxes are the same, give or take a few pixels. */
    const sameBox = (a: Rect | null | undefined, b: Rect, by = 4) =>
      !!a &&
      Math.abs(a.left - b.left) <= by &&
      Math.abs(a.top - b.top) <= by &&
      Math.abs(a.width - b.width) <= by &&
      Math.abs(a.height - b.height) <= by;

    /** Picks the target with a real click and writes a comment on it; `submit` presses the button or Ctrl+Enter. */
    const comment = async (target: Target, text: string, submit: 'button' | 'keys' = 'button'): Promise<boolean> => {
      const b = await box(target, true);
      if (!b.found) return false;
      await sleep(200);
      const now = await box(target);
      await click(now.cx, now.cy);
      return write(text, submit);
    };

    /** Writes the comment the picker just started (after a click or a drag) and sends it. */
    const write = async (text: string, submit: 'button' | 'keys' = 'button'): Promise<boolean> => {
      const open = await until(layer, l => l.card.shown && !!l.card.field, 4_000);
      if (!open.card.field) return false;
      const count = (await kept()).length;
      await send('Input.insertText', { text });
      await sleep(120);
      if (submit === 'keys') await key('Enter', 13, 2);
      else {
        const button = (await layer()).card.buttons.find(x => x.text === 'Comment');
        if (!button) return false;
        await click(button.x, button.y);
      }
      return (await until(kept, list => list.length === count + 1, 6_000)).length === count + 1;
    };

    const SAVE: Target = { sel: 'button.save' };
    const EDIT_2: Target = { sel: 'button.edit', index: 1 };
    const GUIDE: Target = { sel: 'a.guide' };
    const FOOT: Target = { sel: '#footnote' };
    const ENTRY: Target = { sel: '#activity li', index: 9 };
    const FRAME: Target = { sel: '#booking' };
    /** Where the embedded page's own button is, inside the frame. */
    const BOOK = { x: 94, y: 116 };
    /** The rectangle drawn on the frame, in the frame's own pixels. */
    const DRAWN = { left: 200, top: 40, width: 220, height: 120 };
    const cell = (text: string): Target => ({ sel: '#rows td', text });
    const report: Record<string, unknown> = {};

    try {
      // 1. Add comment turns the page into a picker; a click there is the picker's, and the page still scrolls.
      report.viewOpens = await say('Comments');
      await sleep(500);
      report.addComment = await say('Add comment');
      report.pickerOn = (await until(layer, l => l.bar, 6_000)).bar;
      if (!report.pickerOn) {
        throw new Error(
          `the picker did not start: ${JSON.stringify({ panel: await body(), tab: await tabRecord(), layer: await layer() })}`,
        );
      }
      const save = await box(SAVE, true);
      await move(save.cx, save.cy);
      report.hoverOutline = (await until(layer, l => l.highlight, 3_000)).highlight;
      report.c1 = await comment(SAVE, 'Make this button blue');
      report.clickNotHeard = !(await heard()).includes('Save changes');
      report.pin1 = await pinOn(1, SAVE);
      // Two buttons say "Edit": the comment is on the second one. Sent with Ctrl+Enter.
      report.c2 = await comment(EDIT_2, 'This should say Rename', 'keys');
      report.pin2OnSecondEdit = (await pinOn(2, EDIT_2)) && !(await pinOn(2, { sel: 'button.edit', index: 0 }, 600));
      report.c3 = await comment(cell('42'), 'Is this number right?');
      report.c4 = await comment(GUIDE, 'This link goes to the old guide');
      report.linkNotFollowed = (await chrome.tabs.get(id)).url === PAGE;
      const top = await scrollY();
      await wheel(300, 300, 900);
      report.scrollsWhilePicking = (await until(scrollY, y => y > top + 200, 3_000)) > top + 200;
      report.c5 = await comment(FOOT, 'Fix the footnote');
      // Inside a box that scrolls by itself.
      const list = await box({ sel: '#activity' }, true);
      await sleep(200);
      const listNow = await box({ sel: '#activity' });
      await wheel(listNow.cx, listNow.cy, 330);
      await sleep(400);
      report.c6 = list.found && (await comment(ENTRY, 'Entry ten is wrong'));
      report.pin6 = await pinOn(6, ENTRY);

      // 1b. An embedded page from another site. The pointer over it outlines the frame; a click on the button inside
      // it is the picker's, so the embedded page never hears it, and the pin sits on that spot of the frame.
      await box(FRAME, true);
      await sleep(300);
      const f = await box(FRAME);
      const frameRect = { left: f.left, top: f.top, width: f.right - f.left, height: f.bottom - f.top };
      await move(f.left + 300, f.top + 180);
      report.frameOutlined = sameBox((await until(layer, l => sameBox(l.hl, frameRect), 3_000)).hl, frameRect);
      await click(f.left + BOOK.x, f.top + BOOK.y);
      report.cFrame = await write('The booking button is too small');
      await sleep(400);
      report.frameNotPressed = !(await heard()).some(line => line.startsWith('frame:'));
      const framePin = (await until(layer, l => l.pins.some(p => p.n === 7 && p.shown), 4_000)).pins.find(
        p => p.n === 7,
      );
      report.pinOnFrameSpot =
        !!framePin && Math.abs(framePin.x - (f.left + BOOK.x)) <= 4 && Math.abs(framePin.y - (f.top + BOOK.y)) <= 4;

      // 1c. A drag draws a rectangle on the frame: shown while it is drawn, kept as parts of the frame's box.
      const drawn = {
        left: f.left + DRAWN.left,
        top: f.top + DRAWN.top,
        width: DRAWN.width,
        height: DRAWN.height,
      };
      await drag(drawn.left, drawn.top, drawn.left + drawn.width, drawn.top + drawn.height, async () => {
        report.drawnWhileDragging = sameBox((await layer()).drawing, drawn);
      });
      report.cRect = await write('This whole area is cut off');
      await sleep(300);
      report.dragNotPressed = !(await heard()).some(line => line.startsWith('frame:'));
      const rectKept = (await kept()).find(c => c.body === 'This whole area is cut off');
      const part = rectKept?.anchor?.shape;
      report.rectKept =
        rectKept?.anchor?.tag === 'iframe' &&
        part?.kind === 'rect' &&
        Math.abs(part.x - DRAWN.left / frameRect.width) < 0.02 &&
        Math.abs(part.y - DRAWN.top / frameRect.height) < 0.02 &&
        Math.abs(part.w - DRAWN.width / frameRect.width) < 0.02 &&
        Math.abs(part.h - DRAWN.height / frameRect.height) < 0.02;
      report.rectDrawn = (
        await until(layer, l => l.marks.some(m => !m.ellipse && sameBox(m, drawn)), 4_000)
      ).marks.some(m => !m.ellipse && sameBox(m, drawn));
      report.rectNumbered = (await layer()).pins.some(
        p => p.n === 8 && p.shown && Math.abs(p.x - (drawn.left + drawn.width)) <= 6 && Math.abs(p.y - drawn.top) <= 12,
      );

      // 1d. The circle, on the page itself: around two column headings of the table.
      const circleTool = (await layer()).tools.find(t => t.label === 'Circle');
      if (circleTool) await click(circleTool.x, circleTool.y);
      report.circlePicked =
        (await until(layer, l => !!l.tools.find(t => t.label === 'Circle')?.pressed, 3_000)).tools.find(
          t => t.label === 'Circle',
        )?.pressed === true;
      await box({ sel: 'thead th', index: 1 }, true);
      await sleep(300);
      const [leads, cost] = [await box({ sel: 'thead th', index: 1 }), await box({ sel: 'thead th', index: 2 })];
      const oval = {
        left: leads.left + 6,
        top: leads.top + 4,
        width: cost.right - leads.left - 12,
        height: leads.bottom - leads.top - 8,
      };
      await drag(oval.left, oval.top, oval.left + oval.width, oval.top + oval.height);
      report.cCircle = await write('These two columns should swap');
      const ovalKept = (await kept()).find(c => c.body === 'These two columns should swap');
      report.circleKept = ovalKept?.anchor?.tag === 'tr' && ovalKept.anchor.shape?.kind === 'ellipse';
      report.circleDrawn = (
        await until(layer, l => l.marks.some(m => m.ellipse && sameBox(m, oval)), 4_000)
      ).marks.some(m => m.ellipse && sameBox(m, oval));

      // 1e. Every comment made has a picture of the part of the page it is on: the layer's own boxes are not in it,
      // what the comment is on is outlined, and the card number on the page is painted over.
      const made = await until(kept, list => list.filter(c => c.picture).length >= 9, 6_000);
      report.everyCommentHasPicture = made.length === 9 && made.every(c => c.picture);
      const shots = {
        save: await pictureOf(made.find(c => c.body === 'Make this button blue')),
        foot: await pictureOf(made.find(c => c.body === 'Fix the footnote')),
        frame: await pictureOf(made.find(c => c.body === 'The booking button is too small')),
        rect: await pictureOf(made.find(c => c.body === 'This whole area is cut off')),
        circle: await pictureOf(made.find(c => c.body === 'These two columns should swap')),
      };
      report.shots = shots;
      const all5 = Object.values(shots);
      report.picturesAreJpegs = all5.every(
        p => !!p && p.type === 'image/jpeg' && p.width >= 300 && p.width <= 1_280 && p.height >= 200,
      );
      report.layerNotInPictures = all5.every(p => !!p && p.box < 60);
      report.markInPictures = all5.every(p => !!p && p.blue > 400);
      report.cardPaintedOver = (shots.save?.mask ?? 0) > 400 && (shots.foot?.mask ?? 1_000) < 40;

      // 2. Escape leaves the picker, and the page is itself again.
      await key('Escape', 27);
      report.escLeaves = !(await until(layer, l => !l.bar, 3_000)).bar && (await tabRecord())?.picking === false;
      const again = await box(SAVE, true);
      await sleep(200);
      await click((await box(SAVE)).cx, again.found ? (await box(SAVE)).cy : 0);
      report.pageHearsAfter = (await until(heard, h => h.includes('Save changes'), 3_000)).includes('Save changes');
      // The embedded page takes presses again too (beside the pin that sits on its button).
      await box(FRAME, true);
      await sleep(300);
      const frameNow = await box(FRAME);
      await click(frameNow.left + 44, frameNow.top + 128);
      report.frameHearsAfter = (await until(heard, h => h.includes('frame:Book now'), 3_000)).includes(
        'frame:Book now',
      );

      // 3. Pins follow a scroll, and one inside a scrolling box hides when its element is scrolled out of the box.
      await inMain(id, () => window.scrollTo(0, 0));
      await inMain(id, () => window.scrollBy(0, 120));
      await sleep(400);
      const followed = await box(SAVE);
      const pin1 = (await layer()).pins.find(p => p.n === 1);
      report.followsScroll =
        !!pin1 && pin1.shown && pin1.y >= followed.top - 3 && pin1.y <= followed.bottom + 3 && followed.top < 400;
      await box({ sel: '#activity' }, true);
      await inMain(id, () => document.getElementById('activity')!.scrollTo(0, 0));
      report.hiddenWhenClipped = !(await until(layer, l => !l.pins.find(p => p.n === 6)?.shown, 3_000)).pins.find(
        p => p.n === 6,
      )?.shown;
      report.backWhenShown = await pinOn(6, ENTRY);

      // 4. A reload: the worker puts the layer back, and every pin finds its element again.
      await chrome.tabs.reload(id);
      await waitForLoad(id);
      report.afterReload = {
        save: await pinOn(1, SAVE, 10_000),
        edit: await pinOn(2, EDIT_2),
        cell: await pinOn(3, cell('42')),
        guide: await pinOn(4, GUIDE),
        foot: await pinOn(5, FOOT),
        frame: await pinOn(7, FRAME),
        // The shapes are found again where they were drawn: on the frame, and around the two headings.
        rect: await (async () => {
          await box(FRAME, true);
          await sleep(300);
          const now = await box(FRAME);
          const want = { ...DRAWN, left: now.left + DRAWN.left, top: now.top + DRAWN.top };
          return (await until(layer, l => l.marks.some(m => !m.ellipse && sameBox(m, want)), 5_000)).marks.some(
            m => !m.ellipse && sameBox(m, want),
          );
        })(),
        circle: await (async () => {
          await box({ sel: 'thead th', index: 1 }, true);
          await sleep(300);
          const now = await box({ sel: 'thead th', index: 1 });
          const want = { ...oval, left: now.left + 6, top: now.top + 4 };
          return (await until(layer, l => l.marks.some(m => m.ellipse && sameBox(m, want)), 5_000)).marks.some(
            m => m.ellipse && sameBox(m, want),
          );
        })(),
      };
      report.reloadOk = Object.values(report.afterReload as Record<string, boolean>).every(Boolean);
      // The box's own scroll started over, so its entry is out of sight, and so is its pin.
      await box({ sel: '#activity' }, true);
      await sleep(300);
      report.clippedAfterReload = !(await layer()).pins.find(p => p.n === 6)?.shown;

      // 5. The page changes under the pins.
      const press = async (target: Target) => {
        await box(target, true);
        await sleep(200);
        const b = await box(target);
        await click(b.cx, b.cy);
        await sleep(300);
      };
      await press({ sel: '#resort' });
      report.afterResort = await pinOn(3, cell('42'));
      await press({ sel: '#redraw' });
      report.afterRedraw = await pinOn(3, cell('45'));
      report.movedMark = (await layer()).pins.find(p => p.n === 3)?.moved === true;
      await press({ sel: '#rename' });
      report.afterRename = await pinOn(1, SAVE);
      await press({ sel: '#drop' });
      const all = await kept();
      const guideId = all.find(c => c.body.startsWith('This link'))?.id ?? '';
      report.missingReported = (await until(tabRecord, r => !!r?.missing.includes(guideId), 5_000))?.missing.includes(
        guideId,
      );
      report.noPinForMissing = !(await layer()).pins.find(p => p.n === 4)?.shown;
      report.panelSaysNotHere = (await until(body, b => b.includes('Not on the page now'), 4_000)).includes(
        'Not on the page now',
      );

      // 6. A thread: a reply, then Done takes the pin off the page.
      await box(EDIT_2, true);
      await sleep(300);
      const two = (await layer()).pins.find(p => p.n === 2)!;
      await click(two.cx, two.cy);
      const thread = await until(layer, l => l.card.shown && l.card.text.includes('This should say Rename'), 4_000);
      report.threadOpens = thread.card.shown && thread.card.text.includes('Casey Check');
      // The thread shows the comment's picture under its words; a press opens it large, and a press closes it.
      const withPicture = await until(layer, l => !!l.card.picture, 6_000);
      report.threadShowsPicture = (withPicture.card.picture?.width ?? 0) >= 300;
      if (withPicture.card.picture) await click(withPicture.card.picture.x, withPicture.card.picture.y);
      report.pictureOpensLarge = (await until(layer, l => l.zoom, 3_000)).zoom;
      await click(20, 20);
      report.pictureCloses = !(await until(layer, l => !l.zoom, 3_000)).zoom;
      // What a person sees now: the page with its pins and the open thread.
      const shot = await send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
      report.image = shot ? `data:image/png;base64,${(shot as { data: string }).data}` : null;
      // Back in the reply box, as a person would be after looking at the picture.
      const replyBox = (await layer()).card.field;
      if (replyBox) await click(replyBox.x, replyBox.y);
      await sleep(150);
      await send('Input.insertText', { text: 'On it' });
      const reply = (await layer()).card.buttons.find(b => b.text === 'Reply');
      if (reply) await click(reply.x, reply.y);
      report.replyKept =
        (
          await until(
            kept,
            l => l.find(c => c.number === 2 && c.pageKey === pageKeyOf(PAGE))?.replies.length === 1,
            5_000,
          )
        )
          .find(c => c.body === 'This should say Rename')
          ?.replies.map(r => r.body)
          .join() === 'On it';
      report.replyShown = (await until(layer, l => l.card.text.includes('On it'), 3_000)).card.text.includes('On it');
      const done = (await layer()).card.buttons.find(b => b.text === 'Mark done');
      if (done) await click(done.x, done.y);
      report.doneKept =
        (await until(kept, l => l.some(c => c.body === 'This should say Rename' && c.status === 'done'), 5_000)).find(
          c => c.body === 'This should say Rename',
        )?.status === 'done';
      report.donePinGone = !(await until(layer, l => !l.pins.some(p => p.n === 2), 3_000)).pins.some(p => p.n === 2);
      const counts = await until(body, b => b.includes('Open 8') && b.includes('Done 1'), 5_000);
      report.panelCounts = counts.includes('Open 8') && counts.includes('Done 1');
      // The checklist shows each comment's picture under it, and a press opens it large.
      const rowPicture = 'Screenshot of comment 1';
      report.panelShowsPicture = (
        await until(
          async () => (await panel(id, 'read')).buttons ?? [],
          b => b.includes(rowPicture),
          8_000,
        )
      ).includes(rowPicture);
      await panel(id, 'press', { label: rowPicture });
      report.panelPictureOpens = (
        await until(
          async () => (await panel(id, 'read')).dialog,
          d => d.includes(rowPicture),
          3_000,
        )
      ).includes(rowPicture);
      await panel(id, 'key', { key: 'Escape' });
      report.panelPictureCloses = !(
        await until(
          async () => (await panel(id, 'read')).dialog,
          d => !d.includes(rowPicture),
          3_000,
        )
      ).includes(rowPicture);

      // 7. Another view of the same app, under a hash route, is another page with its own pins.
      await press({ sel: '#route' });
      report.routeIsAnotherPage =
        (await until(tabRecord, r => r?.pageKey === pageKeyOf(`${PAGE}#/details`), 5_000))?.pageKey ===
        pageKeyOf(`${PAGE}#/details`);
      report.noPinsThere = (await until(layer, l => l.pins.length === 0, 4_000)).pins.length === 0;
      await say('Add comment');
      await until(layer, l => l.bar, 5_000);
      report.c7 = await comment({ sel: 'button.approve' }, 'Approve needs a confirm step');
      await key('Escape', 27);
      report.ownNumbering = (await kept()).find(c => c.body.startsWith('Approve needs'))?.number === 1;

      // 8. The checklist: a row opens its page and its pin.
      report.mineScope = await say('From me');
      const mine = await until(body, b => b.includes('Fix the footnote') && b.includes('Approve needs'), 5_000);
      report.mineListsBothPages = mine.includes('Lead details') && mine.includes('Weekly report');
      await say('Fix the footnote');
      report.rowOpensPage =
        (await until(
          async () => (await chrome.tabs.get(id)).url ?? '',
          u => pageKeyOf(u) === pageKeyOf(PAGE),
          8_000,
        )) !== '' && pageKeyOf((await chrome.tabs.get(id)).url) === pageKeyOf(PAGE);
      const opened = await until(
        layer,
        l => l.card.shown && l.card.text.includes('Fix the footnote') && !!l.pins.find(p => p.n === 5)?.shown,
        8_000,
      );
      report.rowOpensPin = opened.card.shown && (opened.pins.find(p => p.n === 5)?.shown ?? false);
      report.rowScrolledThere = (await until(scrollY, y => y > 600, 3_000)) > 600;
      await key('Escape', 27);

      // 9. Send to a teammate.
      await panel(id, 'press', { label: 'Pick comment 5' });
      await panel(id, 'press', { label: 'Pick comment 3' });
      await say('Send');
      await until(body, b => b.includes('Devon Builder'), 5_000);
      await panel(id, 'select', { label: 'Pick a teammate', value: 'm-dev' });
      await say('Send');
      const sent = await until(body, b => b.includes('Sent to Devon Builder'), 6_000);
      report.sendSays = sent.includes('Sent to Devon Builder');
      report.sendKept = (await kept()).filter(c => c.assignee?.id === 'm-dev').length === 2;
      await say('Close');

      // 10. A share link: pictures of both pages with the pins numbered, taken now; then switched off.
      await inMain(id, () => window.scrollTo(0, 0));
      await sleep(300);
      const pressed = await panel(id, 'press', { label: 'Pick comment 1', all: true });
      await panel(id, 'press', { label: 'Pick comment 5' });
      report.pickedBothPages = (pressed as unknown as { pressed?: number }).pressed === 2;
      await say('Share link');
      const ready = await until(body, b => b.includes('Create link'), 60_000);
      report.picturesTaken = ready.includes('Create link');
      report.scrollBackAfterPictures = (await until(scrollY, y => y < 5, 3_000)) < 5;
      report.scrollTrace = [await scrollY(), (await sleep(800), await scrollY())];
      await panel(id, 'fill', { label: 'Link title', text: 'Review of the report' });
      await say('Create link');
      report.linkReady = (await until(body, b => b.includes('Link ready'), 30_000)).includes('Link ready');
      const shares = (
        await api<{ shares: Array<{ id: string; path: string; pictures: number; comments: number }> }>('/shares')
      ).shares;
      const share = shares[0];
      report.share = share && { pictures: share.pictures, comments: share.comments };
      report.shareHasPictures = !!share && share.comments === 3 && share.pictures >= 3;
      const link = `${base.replace(/\/+$/, '')}${share?.path ?? ''}`;
      const shown = await (await fetch(link)).text();
      report.linkOpens = shown.includes('Review of the report');
      if (standIn) {
        const state = (await (await fetch(`${base}/state`)).json()) as {
          shares: Array<{ pictures: Array<{ numbers: number[]; width: number; bytes: number; page: string }> }>;
        };
        const pictures = state.shares[0]?.pictures ?? [];
        report.pictures = pictures.map(p => ({
          page: pageKeyOf(p.page),
          numbers: p.numbers,
          width: p.width,
          kb: Math.round(p.bytes / 1024),
        }));
        report.picturesGood =
          pictures.length >= 3 &&
          pictures.every(p => p.numbers.length > 0 && p.width > 200 && p.width <= 1_600 && p.bytes > 3_000) &&
          pictures.some(p => pageKeyOf(p.page) === pageKeyOf(`${PAGE}#/details`)) &&
          [1, 5].every(n => pictures.some(p => pageKeyOf(p.page) === pageKeyOf(PAGE) && p.numbers.includes(n)));
      }
      report.backOnThePage = pageKeyOf((await chrome.tabs.get(id)).url) === pageKeyOf(PAGE);
      await say('Close');
      // `--args '{"keepLink":true}'` leaves the link open, to look at the page it opens by hand.
      if (args.keepLink === true) {
        report.link = link;
        report.linkOff = true;
      } else {
        await say('Links 1');
        await say('Turn off');
        const off = await until(
          async () => (await api<{ shares: Array<{ state: string }> }>('/shares')).shares[0]?.state,
          s => s === 'off',
          5_000,
        );
        report.linkOff = off === 'off' && !(await (await fetch(link)).text()).includes('Review of the report');
      }

      // 12. Who a comment is for. The box of a new comment starts on no one; Devon is picked, and Command Center
      // keeps it and would tell him. The next box starts on Devon.
      const pickFor = (value: string) => inPage(id, pickForInPage, [value]);
      const TOOLTIP: Target = { sel: '#resort' };
      await say('Add comment');
      await until(layer, l => l.bar, 5_000);
      const tip = await box(TOOLTIP, true);
      await sleep(200);
      await click((await box(TOOLTIP)).cx, tip.found ? (await box(TOOLTIP)).cy : 0);
      const fresh = await until(layer, l => l.card.forWho !== null, 5_000);
      report.boxStartsOnNoOne = fresh.card.forWho === 'No one';
      report.pickedDevon = await pickFor('m-dev');
      report.cFor = await write('Needs a tooltip');
      const forDevon = (await kept()).find(c => c.body === 'Needs a tooltip');
      report.keptForDevon = forDevon?.assignee?.id === 'm-dev';
      if (standIn) {
        const state = (await (await fetch(`${base}/state`)).json()) as {
          notices: Array<{ to: string; ids: string[] }>;
        };
        report.devonTold = state.notices.some(n => n.to === 'm-dev' && n.ids.includes(forDevon?.id ?? '-'));
      }
      report.pickRemembered = (await commentsForStorage.get()).to === 'm-dev';
      const next = await box({ sel: '#redraw' }, true);
      await sleep(200);
      await click((await box({ sel: '#redraw' })).cx, next.found ? (await box({ sel: '#redraw' })).cy : 0);
      report.nextBoxStartsOnDevon =
        (await until(layer, l => l.card.forWho === 'Devon Builder', 5_000)).card.forWho === 'Devon Builder';
      report.imageBox = await pagePicture();
      await key('Escape', 27);
      await key('Escape', 27);
      await until(layer, l => !l.bar && !l.card.shown, 3_000);

      // 12b. The thread changes who it is for: to the person (an amber pin), then to no one.
      const tipNumber = forDevon?.number ?? 0;
      await box(TOOLTIP, true);
      await sleep(300);
      const tipPin = (await until(layer, l => l.pins.some(p => p.n === tipNumber && p.shown), 4_000)).pins.find(
        p => p.n === tipNumber,
      );
      if (tipPin) await click(tipPin.cx, tipPin.cy);
      report.threadSaysDevon =
        (await until(layer, l => l.card.shown && l.card.forWho === 'Devon Builder', 5_000)).card.forWho ===
        'Devon Builder';
      await pickFor('m-self');
      report.reassignedToMe =
        (await until(kept, l => l.find(c => c.body === 'Needs a tooltip')?.assignee?.id === 'm-self', 5_000)).find(
          c => c.body === 'Needs a tooltip',
        )?.assignee?.id === 'm-self';
      report.pinAmberForMe = !!(await until(layer, l => !!l.pins.find(p => p.n === tipNumber)?.forMe, 4_000)).pins.find(
        p => p.n === tipNumber,
      )?.forMe;
      // The list is pressed again once the change is kept (it is off while one is on its way).
      report.clearPicked = await until(() => pickFor(''), Boolean, 4_000);
      report.clearedToNoOne =
        (await until(kept, l => l.find(c => c.body === 'Needs a tooltip')?.assignee === null, 5_000)).find(
          c => c.body === 'Needs a tooltip',
        )?.assignee === null;
      report.pinNotAmberAfter = !(
        await until(layer, l => !l.pins.find(p => p.n === tipNumber)?.forMe, 4_000)
      ).pins.find(p => p.n === tipNumber)?.forMe;
      await key('Escape', 27);

      // 12c. A teammate sends a comment to the person. Once the list of pages is read again (here: the tab is
      // reloaded after the list went stale), the rail's Comments icon has a dot and the pin is amber; the view opens
      // on For me, which lists it, and the dot goes.
      if (standIn) {
        await say('Chat');
        const firstId = (await kept()).find(c => c.body === 'Make this button blue')?.id;
        await fetch(`${base}/from-teammate`, {
          method: 'POST',
          body: JSON.stringify({
            pageUrl: PAGE,
            pageTitle: 'Weekly report',
            body: 'Check the totals',
            anchorOf: firstId,
          }),
        });
        const stale = await commentPagesStorage.get();
        if (stale) await commentPagesStorage.set({ ...stale, at: 0 });
        await chrome.tabs.reload(id);
        await waitForLoad(id);
        report.railDot = (
          await until(
            async () => ((await panel(id, 'read')) as { fresh?: string[] }).fresh ?? [],
            f => f.includes('comments'),
            8_000,
          )
        ).includes('comments');
        // Its pin is on the element of the first comment, which the reload may have left off the screen.
        await box(SAVE, true);
        report.teammatePinAmber = (await until(layer, l => l.pins.some(p => p.forMe && p.shown), 6_000)).pins.some(
          p => p.forMe && p.shown,
        );
        await say('Comments');
        const forMeList = await until(body, b => b.includes('Check the totals'), 6_000);
        report.opensOnForMe = forMeList.includes('Check the totals') && !forMeList.includes('Fix the footnote');
        report.imageForMe = await panelPicture();
        report.seenKept =
          (
            await until(
              () => commentsSeenStorage.get(),
              v => !!v.forMe,
              3_000,
            )
          ).forMe !== null;
        await say('Chat');
        await sleep(400);
        report.dotGone = !(((await panel(id, 'read')) as { fresh?: string[] }).fresh ?? []).includes('comments');
        await say('Comments');
      }
      // From me lists by the teammate each comment is for.
      await say('From me');
      const fromMe = await until(body, b => b.includes('Not sent to anyone') && b.includes('Devon Builder'), 5_000);
      report.fromMeByTeammate = fromMe.includes('Not sent to anyone') && fromMe.includes('Devon Builder');
      report.imageFromMe = await panelPicture();

      // 11. While the agent works in the tab, the pins are out of its way; they come back when it is done.
      await call('session.detach', { tabId: id }).catch(() => undefined);
      await seedFixtureModel();
      await scriptReplies([
        { toolCalls: [{ name: 'read', input: {} }], delayMs: 2_500 },
        { text: 'Looked.', delayMs: 1_500 },
      ]);
      report.pinsBeforeRun = (await layer()).pins.some(p => p.shown);
      await panel(id, 'type-send', { text: 'Look at the page' });
      report.hiddenWhileAgentWorks = (await until(layer, l => l.hidden, 8_000)).hidden;
      const after = await until(
        async () => ({ status: (await panel(id, 'read')).status, hidden: (await layer()).hidden }),
        s => s.status === 'Done' && !s.hidden,
        20_000,
      );
      report.backAfterRun = after.status === 'Done' && !after.hidden;

      const skip = new Set([
        'afterReload',
        'share',
        'pictures',
        'image',
        'imageBox',
        'imageForMe',
        'imageFromMe',
        'scrollTrace',
        'link',
        'shots',
      ]);
      const failed = Object.entries(report).filter(([name, value]) => !skip.has(name) && value !== true);
      if (failed.length)
        throw new Error(`failed: ${failed.map(([name]) => name).join(', ')} ${JSON.stringify(withoutImages(report))}`);
      return report;
    } catch (error) {
      // What was proved before it stopped says where it stopped.
      if (error instanceof Error && !error.message.startsWith('failed:')) {
        error.message = `${error.message} after ${JSON.stringify(withoutImages(report))}`;
      }
      throw error;
    } finally {
      await call('session.detach', { tabId: id }).catch(() => undefined);
      await chrome.windows.remove(view!.id!).catch(() => undefined);
      await chrome.tabs.remove(id).catch(() => undefined);
      await commandCenterStorage.set(before);
      await commentPagesStorage.set(null);
      await commentsForStorage.set({ to: null });
      await commentsSeenStorage.set({ forMe: null });
      if (standIn) await fetch(`${base}/reset`, { method: 'POST' }).catch(() => undefined);
    }
  },
});
