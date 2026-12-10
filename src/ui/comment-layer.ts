// Page comments, on the page (Aaron 2026-12-08: "a Markup clone … I want everything to be live and also
// interactive. When a person scrolls and gets the experience, it gets the exact context"). The worker puts this
// script into the top frame of a page that has comments, or where the person wants to add one
// (src/extension/comments.ts). It draws a numbered pin on each comment's element and keeps it there while the page
// scrolls, resizes and redraws; a click on a pin opens its thread (reply, done, edit, remove); in pick mode a click on
// any element of the page starts a new comment on it, and a drag draws a rectangle or a circle to comment on instead
// (Aaron that evening: "For the embedded frames, allow user to draw a circle or rectangle instead of a pin"). Everything
// it shows lives in one element on <html> with a closed shadow root, so the page's styles and scripts do not reach it.
// It keeps nothing itself: the comments come from the worker, and every change goes back through it to Command Center.
//
// The page stays live under it: nothing covers the page, so it scrolls and hovers as always. In pick mode only the
// press itself is taken from the page (a click on a button comments on the button instead of pressing it). An
// embedded frame is another document the layer cannot see into and whose presses never reach the page, so in pick
// mode frames take no presses: a press over one comes to the page, and marks the frame (a shape, or a pin on the
// spot) instead of pressing what is inside it.
//
// When a comment is made, the worker takes a picture of the part of the screen it is on ("under the comment section,
// also show the screenshot for context comparison"): the layer hides itself but the mark for that moment, and says
// which boxes to paint over. A thread shows its comment's picture under the words.
//
// A comment is for one teammate, or for no one (Aaron 2026-12-09: "it should also be assigned to other people, to
// other staff members as well"): the box of a new comment has a "For" choice that starts on the last pick, and a
// thread has one that anyone can change. The team is asked of the worker only when a box or a thread opens. A pin sent
// to the person is amber, as its row is in the checklist.
import {
  FRAMES,
  LAYER_ATTR,
  anchorOf,
  anchorOfShape,
  boxOf,
  clipsOf,
  excerptOf,
  findAnchor,
  isFrame,
  isOurs,
  maskBoxes,
  pickTarget,
  shapeHost,
} from './comment-dom';
import { SHAPE_MIN, overlap, pictureRegion, shapeBox } from '@src/store/pin-anchor';
import type { Box, PinAnchor, PinShape, PinState } from '@src/store/pin-anchor';
import type { CommentPerson, CommentsPageMessage, CommentsTabCommand, PageComment } from '@src/store/page-comments';

/** The words the layer shows, in the person's language (the worker sends them: the catalogues stay out of pages). */
export type LayerLabels = Record<
  | 'comment'
  | 'commentPlaceholder'
  | 'reply'
  | 'replyPlaceholder'
  | 'cancel'
  | 'done'
  | 'reopen'
  | 'edit'
  | 'save'
  | 'remove'
  | 'removeSure'
  | 'close'
  | 'picking'
  | 'stop'
  | 'moved'
  | 'failed'
  | 'rectangle'
  | 'circle'
  | 'picture'
  | 'forWho'
  | 'nobody'
  | 'me',
  string
>;

export const DEFAULT_LABELS: LayerLabels = {
  comment: 'Comment',
  commentPlaceholder: 'Comment…',
  reply: 'Reply',
  replyPlaceholder: 'Reply…',
  cancel: 'Cancel',
  done: 'Mark done',
  reopen: 'Reopen',
  edit: 'Edit',
  save: 'Save',
  remove: 'Remove',
  removeSure: 'Yes, remove',
  close: 'Close',
  picking: 'Commenting',
  stop: 'Done',
  moved: 'May have moved',
  failed: "That didn't save. Try again.",
  rectangle: 'Rectangle',
  circle: 'Circle',
  picture: 'Screenshot',
  forWho: 'For',
  nobody: 'No one',
  me: 'Me',
};

interface Pin {
  comment: PageComment;
  el: Element | null;
  state: PinState;
  clips: Element[];
  node: HTMLButtonElement;
  /** The outline of a comment that is a drawn shape. */
  mark: HTMLDivElement | null;
  /** In a share's pictures already. */
  captured: boolean;
  /** Where its point is in the viewport now, and whether it can be seen. */
  x: number;
  y: number;
  seen: boolean;
}

interface Draft {
  el: Element;
  anchor: PinAnchor;
  excerpt: string;
  x: number;
  y: number;
}

const PIN = 26;
/**
 * An element this small (a button, a link, a badge) wears its pin on its top right corner, where it covers nothing of
 * the label; on anything bigger the pin stays where the person clicked.
 */
const SMALL = { width: 220, height: 64 };
const CARD_WIDTH = 304;
/** After the page last moved, pins follow it every frame for this long; then a few times a second. */
const FOLLOW_MS = 1_500;
const IDLE_MS = 220;
const SEARCH_GAP_MS = 350;

const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; }
.root { position: fixed; inset: 0; pointer-events: none; font: 13px/1.45 Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #F1F5FF; -webkit-font-smoothing: antialiased; }
.root[hidden] { display: none; }
.hl { position: fixed; left: 0; top: 0; border: 2px solid #2563EB; background: rgba(37, 99, 235, 0.10); border-radius: 4px; pointer-events: none; display: none; transition: width 60ms, height 60ms; }
.pin { position: fixed; left: 0; top: 0; width: ${PIN}px; height: ${PIN}px; padding: 0; border: 2px solid #FFFFFF; border-radius: 50% 50% 50% 3px; background: #2563EB; color: #FFFFFF; font: 700 12px/1 Inter, ui-sans-serif, system-ui, sans-serif; display: flex; align-items: center; justify-content: center; cursor: pointer; pointer-events: auto; box-shadow: 0 2px 8px rgba(10, 14, 39, 0.45); will-change: transform; }
.pin:hover, .pin.open { background: #1D4ED8; z-index: 2; }
.pin:focus-visible { outline: 2px solid #06B6D4; outline-offset: 2px; }
.pin.moved { border-style: dashed; border-color: #FBBF24; }
.pin.forme { background: #D97706; }
.pin.forme:hover, .pin.forme.open { background: #B45309; }
.pin.done { background: #059669; }
.pin.flash { animation: flash 1.4s ease-out 1; }
@keyframes flash { 0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.9); } 100% { box-shadow: 0 0 0 26px rgba(37, 99, 235, 0); } }
.bar { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); display: none; align-items: center; gap: 10px; padding: 6px 6px 6px 14px; border-radius: 999px; background: #0F1538; border: 1px solid rgba(148, 163, 216, 0.35); box-shadow: 0 6px 24px rgba(10, 14, 39, 0.5); pointer-events: auto; font-weight: 600; }
.bar .dot { width: 8px; height: 8px; border-radius: 50%; background: #2563EB; box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.25); }
.card { position: fixed; left: 0; top: 0; width: ${CARD_WIDTH}px; max-height: min(70vh, 460px); display: none; flex-direction: column; border-radius: 12px; background: #0F1538; border: 1px solid rgba(148, 163, 216, 0.35); box-shadow: 0 12px 36px rgba(10, 14, 39, 0.6); pointer-events: auto; overflow: hidden; }
.head { display: flex; align-items: center; gap: 8px; padding: 10px 10px 8px 12px; border-bottom: 1px solid rgba(148, 163, 216, 0.18); }
.badge { flex: none; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: #2563EB; color: #FFFFFF; font-weight: 700; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; }
.badge.forme { background: #D97706; }
.badge.done { background: #059669; }
.for { display: flex; align-items: center; gap: 8px; color: #8FA0C7; font-size: 12px; }
select.who-for { flex: 1; min-width: 0; padding: 4px 8px; border-radius: 8px; border: 1px solid rgba(148, 163, 216, 0.35); background: #0A0E27; color: #F1F5FF; font: inherit; font-size: 12px; outline: none; cursor: pointer; }
select.who-for:focus { border-color: #2563EB; }
select.who-for:disabled { opacity: 0.5; cursor: default; }
.who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.when { color: #8FA0C7; font-weight: 400; }
.x { flex: none; width: 24px; height: 24px; border: 0; border-radius: 6px; background: transparent; color: #8FA0C7; font-size: 16px; line-height: 1; cursor: pointer; }
.x:hover { background: rgba(148, 163, 216, 0.16); color: #F1F5FF; }
.scroll { overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
.text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.note { margin: 0; color: #FBBF24; font-size: 12px; }
.err { margin: 0; color: #FCA5A5; font-size: 12px; }
.replyrow { padding-left: 10px; border-left: 2px solid rgba(148, 163, 216, 0.3); }
.replyrow .meta { color: #8FA0C7; font-size: 12px; margin: 0 0 2px; }
.foot { padding: 10px 12px 12px; border-top: 1px solid rgba(148, 163, 216, 0.18); display: flex; flex-direction: column; gap: 8px; }
textarea { width: 100%; min-height: 58px; max-height: 160px; resize: vertical; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(148, 163, 216, 0.35); background: #0A0E27; color: #F1F5FF; font: inherit; outline: none; }
textarea:focus { border-color: #2563EB; }
textarea::placeholder { color: #6B7BA6; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.grow { flex: 1; }
button.b { border: 1px solid rgba(148, 163, 216, 0.35); border-radius: 8px; background: transparent; color: #F1F5FF; font: inherit; font-weight: 500; padding: 5px 10px; cursor: pointer; }
button.b:hover { background: rgba(148, 163, 216, 0.16); }
button.b.primary { background: #2563EB; border-color: #2563EB; color: #FFFFFF; }
button.b.primary:hover { background: #1D4ED8; }
button.b.quiet { border-color: transparent; color: #8FA0C7; padding: 5px 6px; }
button.b.danger { color: #FCA5A5; }
button.b:disabled { opacity: 0.5; cursor: default; }
.mark, .draw { position: fixed; left: 0; top: 0; border: 2px solid #2563EB; background: rgba(37, 99, 235, 0.06); border-radius: 4px; pointer-events: none; display: none; }
.draw { background: rgba(37, 99, 235, 0.12); }
.mark.ellipse, .draw.ellipse, .hl.ellipse { border-radius: 50%; }
.mark.moved { border-style: dashed; border-color: #FBBF24; }
.mark.done { border-color: #059669; background: rgba(5, 150, 105, 0.06); }
.tools { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: rgba(148, 163, 216, 0.14); }
.tool { width: 26px; height: 24px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #8FA0C7; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.tool:hover { color: #F1F5FF; }
.tool[aria-pressed="true"] { background: #2563EB; color: #FFFFFF; }
.tool i { display: block; width: 14px; height: 10px; border: 2px solid currentColor; border-radius: 2px; }
.tool.ellipse i { width: 12px; height: 12px; border-radius: 50%; }
canvas.shot { display: block; width: 100%; height: auto; flex: none; border-radius: 8px; border: 1px solid rgba(148, 163, 216, 0.3); background: #0A0E27; cursor: zoom-in; }
.zoom { position: fixed; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(5, 8, 22, 0.72); pointer-events: auto; cursor: zoom-out; }
.zoom canvas { max-width: 92vw; max-height: 88vh; border-radius: 10px; box-shadow: 0 16px 48px rgba(0, 0, 0, 0.6); }
.root.shoot .pin, .root.shoot .mark, .root.shoot .draw, .root.shoot .bar, .root.shoot .card, .root.shoot .zoom { display: none !important; }
.root.shoot .hl { background: transparent; transition: none; }
.spot { position: fixed; left: 0; top: 0; width: ${PIN}px; height: ${PIN}px; border: 2px solid #FFFFFF; border-radius: 50% 50% 50% 3px; background: #2563EB; box-shadow: 0 2px 8px rgba(10, 14, 39, 0.45); pointer-events: none; display: none; }
.root.shoot .spot.on { display: block; }
`;

/** The bytes of a `data:` URL (the store's own copy would bring Command Center's code into the page). */
function bytesOf(dataUrl: string): Uint8Array<ArrayBuffer> {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const within = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

type Props = Record<string, string | boolean | ((event: Event) => void) | undefined>;

/** A small element builder: `class`, `text`, attributes, and `on…` listeners. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  children: Array<Node | null> = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'text') el.textContent = String(value);
    else if (key === 'class') el.className = String(value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

const day = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  });
};

/** Starts the layer in this document. A copy left by an extension that was reloaded is removed first. */
export function startCommentLayer(): void {
  // A copy already here is stopped first: after the extension was reloaded the old copy cannot hear the worker any
  // more, and the new one takes its place.
  const slot = window as unknown as { __bashAiCommentLayer?: () => void };
  slot.__bashAiCommentLayer?.();
  slot.__bashAiCommentLayer = stop;
  document.querySelectorAll(`[${LAYER_ATTR}]`).forEach(old => old.remove());

  let labels: LayerLabels = DEFAULT_LABELS;
  let comments: PageComment[] = [];
  let show = true;
  let hidden = false;
  let picking = false;
  /** A share's pictures are being taken: only these comments' pins are drawn, and nothing else of the layer. */
  let only: Set<string> | null = null;
  let openId: string | null = null;
  /** A comment drawn only while its thread is looked at: a done one, or any while the pins are switched off. */
  let peek: string | null = null;
  /** Where the page was scrolled before a share's pictures moved it. */
  let scrollBack: { x: number; y: number } | null = null;
  let draft: Draft | null = null;
  let hover: Element | null = null;
  /** The shape a drag draws, and a drag under way: where it began and is now, and whether it moved far enough to be one. */
  let tool: PinShape['kind'] = 'rect';
  let drag: { x0: number; y0: number; x: number; y: number; moved: boolean } | null = null;
  /** The click that ends a drag is not a pick. */
  let swallowUntil = 0;
  /** The worker is taking a comment's picture: the layer shows only the mark. */
  let shooting = false;
  /**
   * A comment is on its way to Command Center (its picture, then the comment itself: about a second on a real
   * connection). A press on the page meanwhile is still the layer's, and starts nothing: the box of a comment started
   * then would close under the person's hands when this one is kept.
   */
  let sending = false;
  /** Comments' pictures, read once for a thread. */
  const pictures = new Map<string, { bitmap: ImageBitmap | null }>();
  /** The team a comment can be for: asked of the worker when a box or a thread first opens. */
  let people: CommentPerson[] | null = null;
  let peopleAsked = false;
  /** Who the comment being written is for (a teammate's id, null for no one), and whether the person picked it. */
  let draftTo: string | null = null;
  let draftToPicked = false;
  let zoomId: string | null = null;
  let busy = false;
  let lastError = '';
  /** The thread's reply box and its edit box keep their words across a redraw. */
  let replyText = '';
  let editing: string | null = null;
  let removing = false;
  let stopped = false;
  let url = location.href;
  let followUntil = 0;
  let searchAt = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let reported = '';
  const pins = new Map<string, Pin>();

  const host = h('div', { [LAYER_ATTR]: '' });
  host.style.cssText =
    'all: initial; position: fixed; inset: 0; z-index: 2147483646; pointer-events: none; display: block;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const root = h('div', { class: 'root' });
  const highlight = h('div', { class: 'hl' });
  /** Where the next comment's pin will sit: drawn only for the comment's picture, which the real pin comes after. */
  const spot = h('div', { class: 'spot' });
  const draw = h('div', { class: 'draw' });
  const markBox = h('div');
  const pinBox = h('div');
  const bar = h('div', { class: 'bar', role: 'status' });
  const card = h('div', { class: 'card', role: 'dialog' });
  const zoom = h('div', { class: 'zoom', onclick: () => showZoom(null) });
  root.append(highlight, spot, draw, markBox, pinBox, bar, card, zoom);
  shadow.append(h('style', { text: STYLE }), root);
  document.documentElement.append(host);

  /* ── Talking to the worker ─────────────────────────────────────────── */

  type Answer = {
    ok: boolean;
    error?: string;
    comments?: PageComment[];
    show?: boolean;
    picking?: boolean;
    labels?: Partial<LayerLabels>;
    /** A picture just taken, by its token; a comment's picture as a data URL. */
    shot?: string | null;
    picture?: string | null;
    /** The team, and who the last comment was for. */
    people?: CommentPerson[];
    to?: string | null;
  };

  async function send(message: CommentsPageMessage): Promise<Answer> {
    try {
      return ((await chrome.runtime.sendMessage(message)) as Answer | undefined) ?? { ok: false };
    } catch {
      // The extension was reloaded or removed: this copy of the layer is an orphan.
      stop();
      return { ok: false };
    }
  }

  function take(answer: Answer): void {
    if (answer.labels) labels = { ...DEFAULT_LABELS, ...answer.labels };
    if (answer.show !== undefined) show = answer.show;
    if (answer.comments) setComments(answer.comments);
    if (answer.picking !== undefined) setPicking(answer.picking, false);
  }

  /** A change sent to Command Center through the worker; the answer is the page's comments as they are now. */
  async function change(message: CommentsPageMessage, after?: () => void): Promise<void> {
    if (busy) return;
    busy = true;
    lastError = '';
    renderCard();
    const answer = await send(message);
    busy = false;
    if (answer.ok) {
      after?.();
      if (peek && peek !== openId) peek = null;
      take(answer);
    } else lastError = answer.error || labels.failed;
    renderCard();
  }

  /* ── Pins ──────────────────────────────────────────────────────────── */

  const drawn = (c: PageComment) =>
    Boolean(c.anchor) && (only ? only.has(c.id) : c.id === peek || (show && c.status === 'open'));

  /** A peeked comment goes back out of sight once its thread is closed. */
  function dropPeek(): void {
    if (!peek || peek === openId) return;
    peek = null;
    setComments(comments);
  }

  /** A comment that is a drawn shape has its outline; one that is a pin has none. */
  function syncMark(pin: Pin): void {
    const shape = pin.comment.anchor?.shape;
    if (!shape) {
      pin.mark?.remove();
      pin.mark = null;
      return;
    }
    if (!pin.mark) {
      pin.mark = h('div', { class: 'mark' });
      markBox.append(pin.mark);
    }
    pin.mark.classList.toggle('ellipse', shape.kind === 'ellipse');
  }

  function setComments(next: PageComment[]): void {
    comments = next;
    const keep = new Set(comments.filter(drawn).map(c => c.id));
    for (const [id, pin] of pins) {
      if (keep.has(id)) continue;
      pin.node.remove();
      pin.mark?.remove();
      pins.delete(id);
    }
    for (const comment of comments) {
      if (!keep.has(comment.id)) continue;
      const known = pins.get(comment.id);
      if (known) {
        // The same comment pinned to another element is looked for again.
        if (JSON.stringify(known.comment.anchor) !== JSON.stringify(comment.anchor)) known.el = null;
        known.comment = comment;
        known.node.textContent = String(comment.number);
        known.node.setAttribute('aria-label', `${labels.comment} ${comment.number}: ${comment.body.slice(0, 80)}`);
        syncMark(known);
        continue;
      }
      const node = h('button', {
        class: 'pin',
        type: 'button',
        text: String(comment.number),
        'aria-label': `${labels.comment} ${comment.number}: ${comment.body.slice(0, 80)}`,
        onclick: () => openThread(comment.id),
      });
      node.style.display = 'none';
      pinBox.append(node);
      const pin: Pin = {
        comment,
        el: null,
        state: 'missing',
        clips: [],
        node,
        mark: null,
        captured: false,
        x: 0,
        y: 0,
        seen: false,
      };
      syncMark(pin);
      pins.set(comment.id, pin);
    }
    for (const id of [...pictures.keys()]) {
      if (comments.some(c => c.id === id)) continue;
      pictures.get(id)?.bitmap?.close();
      pictures.delete(id);
    }
    if (zoomId && !pictures.has(zoomId)) showZoom(null);
    if (openId && !comments.some(c => c.id === openId)) openId = null;
    search(true);
    renderCard();
    follow();
  }

  /** Looks for every pin whose element is not on the page (never found, or redrawn away), and says what was found. */
  function search(now = false): void {
    if (stopped) return;
    const wait = searchAt + SEARCH_GAP_MS - Date.now();
    if (!now && wait > 0) {
      searchTimer ??= setTimeout(() => {
        searchTimer = null;
        search(true);
      }, wait);
      return;
    }
    searchAt = Date.now();
    for (const pin of pins.values()) {
      if (pin.el?.isConnected) continue;
      const anchor = pin.comment.anchor;
      const found = anchor ? findAnchor(anchor) : { el: null, state: 'missing' as PinState };
      pin.el = found.el;
      pin.state = found.state;
      pin.clips = found.el ? clipsOf(found.el) : [];
      pin.node.classList.toggle('moved', found.state === 'moved');
      pin.mark?.classList.toggle('moved', found.state === 'moved');
    }
    report();
  }

  function report(): void {
    if (only) return;
    const open = comments.filter(c => c.status === 'open' && c.anchor);
    const missing = open.filter(c => !pins.get(c.id)?.el).map(c => c.id);
    const moved = open.filter(c => pins.get(c.id)?.el && pins.get(c.id)?.state === 'moved').map(c => c.id);
    const key = `${location.href}|${missing.join(',')}|${moved.join(',')}`;
    if (key === reported) return;
    reported = key;
    void send({ type: 'kai-comments-page', op: 'report', url: location.href, missing: show ? missing : [], moved });
  }

  /** Puts every pin, the highlight and the open card where their elements are now. */
  function place(): void {
    const [vw, vh] = [window.innerWidth, window.innerHeight];
    const screen = { x: 0, y: 0, w: vw, h: vh };
    for (const pin of pins.values()) {
      const anchor = pin.comment.anchor;
      let seen = false;
      /** A shape's whole box, and the part of it that can be seen. */
      let shape: { box: Box; shown: Box } | null = null;
      if (pin.el?.isConnected && anchor) {
        const r = pin.el.getBoundingClientRect();
        if ((r.width || r.height) && anchor.shape) {
          // A shape is seen while any of it is on the screen and inside the scrolling boxes around its element; its
          // number sits on its top right corner, kept on the part that shows.
          const box = shapeBox(boxOf(pin.el), anchor.shape);
          let shown = overlap(box, screen);
          for (const clip of pin.clips) shown = shown && overlap(shown, boxOf(clip));
          if (shown) {
            shape = { box, shown };
            seen = true;
            pin.x = within(box.x + box.w - 2, shown.x, shown.x + shown.w);
            pin.y = within(box.y + 6, shown.y + 6, shown.y + shown.h);
          }
        } else if (r.width || r.height) {
          ({ x: pin.x, y: pin.y } = pinPoint(pin.el, anchor));
          seen = pin.x >= -1 && pin.y >= -1 && pin.x <= vw + 1 && pin.y <= vh + 1;
          for (const clip of pin.clips) {
            if (!seen) break;
            const c = clip.getBoundingClientRect();
            seen = pin.x >= c.left - 1 && pin.x <= c.right + 1 && pin.y >= c.top - 1 && pin.y <= c.bottom + 1;
          }
        }
      }
      pin.seen = seen;
      pin.node.style.display = seen ? '' : 'none';
      if (seen) pin.node.style.transform = `translate(${Math.round(pin.x)}px, ${Math.round(pin.y - PIN)}px)`;
      pin.node.classList.toggle('done', pin.comment.status === 'done');
      pin.node.classList.toggle('forme', pin.comment.forMe && pin.comment.status === 'open');
      pin.node.classList.toggle('open', pin.comment.id === openId);
      if (pin.mark) {
        pin.mark.style.display = shape ? 'block' : 'none';
        pin.mark.classList.toggle('done', pin.comment.status === 'done');
        if (shape) {
          const { box, shown } = shape;
          putBox(pin.mark, box);
          // What is scrolled out of a list or off the screen is cut off, as the element itself is.
          const cut = [
            shown.y - box.y,
            box.x + box.w - (shown.x + shown.w),
            box.y + box.h - (shown.y + shown.h),
            shown.x - box.x,
          ];
          pin.mark.style.clipPath = cut.some(n => n > 0.5)
            ? `inset(${cut.map(n => `${Math.max(0, Math.round(n))}px`).join(' ')})`
            : '';
        }
      }
    }
    // What the next comment is on: the drawn shape, the picked element, or (in pick mode) what the pointer is over.
    const marked = draft?.el ?? (picking && !drag?.moved ? hover : null);
    if (marked?.isConnected && !only) {
      const drawn = draft?.anchor.shape;
      highlight.style.display = 'block';
      highlight.classList.toggle('ellipse', drawn?.kind === 'ellipse');
      putBox(highlight, drawn ? shapeBox(boxOf(marked), drawn) : boxOf(marked));
    } else highlight.style.display = 'none';
    // A pin (not a shape) being written: where it will sit, as a saved pin does.
    const point = draft?.el.isConnected && !draft.anchor.shape && !only ? pinPoint(draft.el, draft.anchor) : null;
    spot.classList.toggle('on', Boolean(point));
    if (point) spot.style.transform = `translate(${Math.round(point.x)}px, ${Math.round(point.y - PIN)}px)`;
    if (drag?.moved && picking && !only) {
      draw.style.display = 'block';
      draw.classList.toggle('ellipse', tool === 'ellipse');
      putBox(draw, drawnBox(drag));
    } else draw.style.display = 'none';
    placeCard();
  }

  /** Where a pin sits on its element: its top right corner when it is small, else where the person clicked. */
  function pinPoint(el: Element, anchor: PinAnchor): { x: number; y: number } {
    const r = el.getBoundingClientRect();
    const small = r.width <= SMALL.width && r.height <= SMALL.height;
    return small
      ? { x: r.right - 2, y: r.top + 6 }
      : { x: r.left + anchor.at.x * r.width, y: r.top + anchor.at.y * r.height };
  }

  function putBox(node: HTMLElement, box: Box): void {
    node.style.transform = `translate(${Math.round(box.x)}px, ${Math.round(box.y)}px)`;
    node.style.width = `${Math.round(box.w)}px`;
    node.style.height = `${Math.round(box.h)}px`;
  }

  const drawnBox = (d: { x0: number; y0: number; x: number; y: number }): Box => ({
    x: Math.min(d.x0, d.x),
    y: Math.min(d.y0, d.y),
    w: Math.abs(d.x - d.x0),
    h: Math.abs(d.y - d.y0),
  });

  function placeCard(): void {
    if (card.style.display === 'none') return;
    let point: { x: number; y: number } | null = null;
    if (draft) {
      if (!draft.el.isConnected) {
        draft = null;
        renderCard();
        return;
      }
      const r = draft.el.getBoundingClientRect();
      const drawn = draft.anchor.shape ? shapeBox(boxOf(draft.el), draft.anchor.shape) : null;
      point = drawn
        ? { x: drawn.x + drawn.w, y: drawn.y }
        : { x: r.left + draft.anchor.at.x * r.width, y: r.top + draft.anchor.at.y * r.height };
    } else if (openId) {
      const pin = pins.get(openId);
      // A thread whose pin is scrolled out of sight waits at the edge it left by.
      if (pin) point = { x: pin.x, y: pin.y };
    }
    if (!point) return;
    const height = card.offsetHeight || 200;
    const x = Math.min(Math.max(8, point.x + 14), window.innerWidth - CARD_WIDTH - 8);
    const y = Math.min(Math.max(8, point.y + 6), Math.max(8, window.innerHeight - height - 8));
    card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  /* ── The loop: pins follow the page ────────────────────────────────── */

  let frame = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;
  const working = () => pins.size > 0 || picking || draft !== null || drag !== null;

  function tick(): void {
    frame = 0;
    if (stopped) return;
    if (location.href !== url) {
      // The page changed its address without loading (an app's own navigation): its comments are another page's.
      url = location.href;
      reported = '';
      draft = null;
      openId = null;
      peek = null;
      setComments([]);
      void send({ type: 'kai-comments-page', op: 'ready', url }).then(take);
    }
    // A page that rebuilds its whole document takes the layer out with it.
    if (!host.isConnected) document.documentElement.append(host);
    if (!hidden && working()) place();
    schedule();
  }

  function schedule(): void {
    if (stopped || frame || idle) return;
    if (!working() || document.hidden) {
      idle = setTimeout(() => {
        idle = null;
        tick();
      }, 600);
      return;
    }
    if (Date.now() < followUntil) frame = requestAnimationFrame(tick);
    else
      idle = setTimeout(() => {
        idle = null;
        tick();
      }, IDLE_MS);
  }

  /** The page moved (a scroll, a resize, a redraw): follow it closely for a moment. */
  function follow(): void {
    followUntil = Date.now() + FOLLOW_MS;
    if (idle) {
      clearTimeout(idle);
      idle = null;
    }
    schedule();
  }

  /* ── The card: a new comment, or a thread ──────────────────────────── */

  function button(text: string, onclick: () => void, kind = '', disabled = false): HTMLButtonElement {
    return h('button', { class: `b ${kind}`.trim(), type: 'button', text, disabled, onclick });
  }

  function area(placeholder: string, value: string, oninput: (value: string) => void): HTMLTextAreaElement {
    const el = h('textarea', { placeholder, 'aria-label': placeholder });
    el.value = value;
    el.addEventListener('input', () => oninput(el.value));
    return el;
  }

  let draftText = '';
  let editText = '';

  /* ── A comment's picture ───────────────────────────────────────────── */

  function drawPicture(bitmap: ImageBitmap, props: Props): HTMLCanvasElement {
    const canvas = h('canvas', { role: 'img', 'aria-label': labels.picture, ...props });
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    return canvas;
  }

  /**
   * The picture of a comment for its thread: what the page looked like where the comment is, when it was made. Read
   * from the worker the first time the thread opens, and drawn on a canvas from its bytes, so the page's own rules
   * about where pictures may come from have no say. A click shows it large.
   */
  function pictureOf(comment: PageComment): HTMLCanvasElement | null {
    if (!comment.picture) return null;
    const known = pictures.get(comment.id);
    if (!known) {
      pictures.set(comment.id, { bitmap: null });
      void loadPicture(comment.id);
      return null;
    }
    return known.bitmap ? drawPicture(known.bitmap, { class: 'shot', onclick: () => showZoom(comment.id) }) : null;
  }

  async function loadPicture(id: string): Promise<void> {
    const answer = await send({ type: 'kai-comments-page', op: 'picture', id });
    const known = pictures.get(id);
    if (!known || !answer.ok || !answer.picture) return;
    try {
      known.bitmap = await createImageBitmap(new Blob([bytesOf(answer.picture)], { type: 'image/jpeg' }));
    } catch {
      // A picture this browser cannot read: the thread goes without.
      return;
    }
    if (openId === id) renderCard();
  }

  function showZoom(id: string | null): void {
    zoomId = id;
    const bitmap = id ? pictures.get(id)?.bitmap : null;
    zoom.replaceChildren();
    zoom.style.display = bitmap ? 'flex' : 'none';
    if (bitmap) zoom.append(drawPicture(bitmap, {}));
  }

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(null)));

  /**
   * Has the worker take the picture for the comment being written: the part of the screen it is on, with room around
   * it. For that moment the layer shows only the outline of what the comment is on. Answers the picture's token, or
   * null when there is none (the page is not on screen, or the browser would not take it).
   */
  async function shoot(): Promise<string | null> {
    if (!draft?.el.isConnected || document.hidden) return null;
    const el = boxOf(draft.el);
    const view = { w: window.innerWidth, h: window.innerHeight };
    const region = pictureRegion(draft.anchor.shape ? shapeBox(el, draft.anchor.shape) : el, view);
    if (!region) return null;
    shooting = true;
    root.classList.add('shoot');
    place();
    // Two frames, so what was hidden is off the screen before the picture; a page that draws no frames is not waited for.
    for (let i = 0; i < 2; i++) await Promise.race([nextFrame(), sleep(150)]);
    try {
      const answer = await send({ type: 'kai-comments-page', op: 'shoot', region, masks: maskBoxes(region), view });
      return answer.ok ? (answer.shot ?? null) : null;
    } finally {
      shooting = false;
      root.classList.remove('shoot');
    }
  }

  /** The team, asked of the worker once; a list that could not be read is asked again the next time. */
  async function loadPeople(): Promise<void> {
    if (peopleAsked) return;
    peopleAsked = true;
    const answer = await send({ type: 'kai-comments-page', op: 'people' });
    if (stopped) return;
    if (!answer.ok || !answer.people) {
      peopleAsked = false;
      return;
    }
    people = answer.people;
    if (!draftToPicked) draftTo = answer.to ?? null;
    if (draft || openId) renderCard();
  }

  /**
   * "For [teammate]": who a comment is for. `current` is a teammate's id or null; one who left the team is still
   * shown by name. Nothing is drawn until the team is read, but who it is for in words.
   */
  function forRow(
    current: { id: string; name: string } | null,
    field: string,
    onpick: (to: string | null) => void,
  ): HTMLElement | null {
    if (!people) {
      return current ? h('div', { class: 'for' }, [h('span', { text: `${labels.forWho} ${current.name}` })]) : null;
    }
    const select = h('select', { class: 'who-for', 'aria-label': labels.forWho, disabled: busy });
    select.dataset.field = field;
    const option = (value: string, text: string) => {
      const el = h('option', { value, text });
      el.selected = value === (current?.id ?? '');
      return el;
    };
    select.append(option('', labels.nobody));
    for (const person of people)
      select.append(option(person.id, person.me ? `${labels.me} · ${person.name}` : person.name));
    if (current && !people.some(p => p.id === current.id)) select.append(option(current.id, current.name));
    select.addEventListener('change', () => onpick(select.value || null));
    return h('label', { class: 'for' }, [h('span', { text: labels.forWho }), select]);
  }

  function renderCard(): void {
    const focused = (shadow.activeElement as HTMLElement | null)?.dataset.field ?? null;
    card.replaceChildren();
    if (zoomId && zoomId !== openId) showZoom(null);
    if (only || hidden || (!draft && !openId)) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'flex';
    const error = lastError ? h('p', { class: 'err', role: 'alert', text: lastError }) : null;
    if (!people) void loadPeople();

    if (draft) {
      const box = area(labels.commentPlaceholder, draftText, v => (draftText = v));
      box.dataset.field = 'draft';
      const picked = people?.find(p => p.id === draftTo) ?? null;
      card.append(
        h('div', { class: 'foot' }, [
          box,
          forRow(picked, 'draft-for', to => {
            draftTo = to;
            draftToPicked = true;
          }),
          error,
          h('div', { class: 'row' }, [
            h('span', { class: 'grow' }),
            button(labels.cancel, cancelDraft, 'quiet'),
            button(labels.comment, submitDraft, 'primary', busy),
          ]),
        ]),
      );
    } else {
      const comment = comments.find(c => c.id === openId);
      if (!comment) {
        openId = null;
        card.style.display = 'none';
        return;
      }
      const pin = pins.get(comment.id);
      const done = comment.status === 'done';
      const isEditing = editing === comment.id;
      const body = isEditing
        ? area(labels.commentPlaceholder, editText, v => (editText = v))
        : h('p', { class: 'text', text: comment.body });
      if (isEditing) (body as HTMLElement).dataset.field = 'edit';
      const reply = area(labels.replyPlaceholder, replyText, v => (replyText = v));
      reply.dataset.field = 'reply';
      card.append(
        h('div', { class: 'head' }, [
          h('span', {
            class: `badge${done ? ' done' : comment.forMe ? ' forme' : ''}`,
            text: String(comment.number),
          }),
          h('span', { class: 'who' }, [
            document.createTextNode(comment.author.name),
            h('span', { class: 'when', text: ` · ${day(comment.createdAt)}` }),
          ]),
          h('button', { class: 'x', type: 'button', 'aria-label': labels.close, text: '×', onclick: closeCard }),
        ]),
        h('div', { class: 'scroll' }, [
          body,
          forRow(comment.assignee, 'for', to => assign(comment.id, to)),
          pin?.state === 'moved' ? h('p', { class: 'note', text: labels.moved }) : null,
          pictureOf(comment),
          ...comment.replies.map(r =>
            h('div', { class: 'replyrow' }, [
              h('p', { class: 'meta', text: `${r.author.name} · ${day(r.createdAt)}` }),
              h('p', { class: 'text', text: r.body }),
            ]),
          ),
        ]),
        h('div', { class: 'foot' }, [
          isEditing ? null : reply,
          error,
          isEditing
            ? h('div', { class: 'row' }, [
                h('span', { class: 'grow' }),
                button(
                  labels.cancel,
                  () => {
                    editing = null;
                    renderCard();
                  },
                  'quiet',
                ),
                button(labels.save, () => saveEdit(comment.id), 'primary', busy),
              ])
            : removing
              ? h('div', { class: 'row' }, [
                  h('span', { class: 'grow' }),
                  button(
                    labels.cancel,
                    () => {
                      removing = false;
                      renderCard();
                    },
                    'quiet',
                  ),
                  button(labels.removeSure, () => removeOne(comment.id), 'danger', busy),
                ])
              : h('div', { class: 'row' }, [
                  comment.canEdit
                    ? button(
                        labels.edit,
                        () => {
                          editing = comment.id;
                          editText = comment.body;
                          renderCard();
                        },
                        'quiet',
                      )
                    : null,
                  comment.canRemove
                    ? button(
                        labels.remove,
                        () => {
                          removing = true;
                          renderCard();
                        },
                        'quiet danger',
                      )
                    : null,
                  h('span', { class: 'grow' }),
                  button(
                    done ? labels.reopen : labels.done,
                    () => setStatus(comment.id, done ? 'open' : 'done'),
                    '',
                    busy,
                  ),
                  button(labels.reply, () => sendReply(comment.id), 'primary', busy),
                ]),
        ]),
      );
    }
    placeCard();
    if (focused) (card.querySelector(`[data-field="${focused}"]`) as HTMLElement | null)?.focus();
  }

  function openThread(id: string): void {
    draft = null;
    openId = openId === id ? null : id;
    replyText = '';
    editing = null;
    removing = false;
    lastError = '';
    dropPeek();
    renderCard();
    place();
    if (openId) (card.querySelector('[data-field="reply"]') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  function closeCard(): void {
    draft = null;
    openId = null;
    editing = null;
    removing = false;
    lastError = '';
    dropPeek();
    renderCard();
    place();
  }

  function cancelDraft(): void {
    draft = null;
    draftText = '';
    lastError = '';
    renderCard();
    place();
  }

  function submitDraft(): void {
    const body = draftText.trim();
    if (!draft || !body || busy) return;
    const { anchor, excerpt } = draft;
    const pageUrl = location.href;
    // The picture first, of the page as the comment found it; then the comment, which takes the picture with it.
    busy = true;
    sending = true;
    lastError = '';
    renderCard();
    void shoot()
      .catch(() => null)
      .then(shot => {
        busy = false;
        if (stopped) return;
        return change(
          {
            type: 'kai-comments-page',
            op: 'create',
            pageUrl,
            pageTitle: document.title,
            anchor,
            excerpt,
            body,
            shot,
            to: draftTo,
          },
          () => {
            draft = null;
            draftText = '';
          },
        );
      })
      .catch(() => undefined)
      .then(() => {
        sending = false;
      });
  }

  /** Who a comment is for now; Command Center tells the teammate. */
  function assign(id: string, to: string | null): void {
    void change({ type: 'kai-comments-page', op: 'assign', id, to });
  }

  function sendReply(id: string): void {
    const body = replyText.trim();
    if (!body) return;
    void change({ type: 'kai-comments-page', op: 'reply', id, body }, () => (replyText = ''));
  }

  function setStatus(id: string, status: 'open' | 'done'): void {
    // Done takes the pin off the page, so its thread closes with it.
    void change({ type: 'kai-comments-page', op: 'status', id, status }, () => {
      if (status === 'done') openId = null;
    });
  }

  function saveEdit(id: string): void {
    const body = editText.trim();
    if (!body) return;
    void change({ type: 'kai-comments-page', op: 'edit', id, body }, () => (editing = null));
  }

  function removeOne(id: string): void {
    void change({ type: 'kai-comments-page', op: 'remove', id }, () => {
      removing = false;
      openId = null;
    });
  }

  /* ── Pick mode ─────────────────────────────────────────────────────── */

  function renderBar(): void {
    bar.replaceChildren();
    bar.style.display = picking && !only && !hidden ? 'flex' : 'none';
    if (!picking) return;
    const shapeTool = (kind: PinShape['kind'], label: string) =>
      h(
        'button',
        {
          class: `tool ${kind}`,
          type: 'button',
          'aria-label': label,
          title: label,
          'aria-pressed': String(tool === kind),
          onclick: () => {
            tool = kind;
            renderBar();
          },
        },
        [h('i')],
      );
    bar.append(
      h('span', { class: 'dot' }),
      h('span', { text: labels.picking }),
      // What a drag draws; a click still pins the element.
      h('span', { class: 'tools', role: 'group' }, [
        shapeTool('rect', labels.rectangle),
        shapeTool('ellipse', labels.circle),
      ]),
      button(labels.stop, () => setPicking(false, true), 'primary'),
    );
  }

  // In pick mode nothing on the page is selected by a drag, and an embedded frame takes no presses: a press over a
  // frame comes to the page (and marks the frame) instead of pressing what is inside it.
  const cursorStyle = h('style', {
    [LAYER_ATTR]: 'cursor',
    text: '* { cursor: crosshair !important; -webkit-user-select: none !important; user-select: none !important; }',
  });
  const frameStyle = h('style', { [LAYER_ATTR]: 'frames', text: `${FRAMES} { pointer-events: none !important; }` });

  function pickStyles(on: boolean): void {
    if (on) document.documentElement.append(cursorStyle, frameStyle);
    else {
      cursorStyle.remove();
      frameStyle.remove();
    }
  }

  /**
   * The embedded frame drawn at a point of the screen, when a frame is what is on top there. Frames take no presses
   * in pick mode, so the page is asked with them taking presses again for the moment.
   */
  function frameUnder(x: number, y: number): Element | null {
    let near = false;
    for (const frame of document.querySelectorAll(FRAMES)) {
      const r = frame.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        near = true;
        break;
      }
    }
    if (!near) return null;
    const sheet = frameStyle.sheet;
    if (sheet) sheet.disabled = true;
    const top = document.elementFromPoint(x, y);
    if (sheet) sheet.disabled = false;
    return top && isFrame(top) && !isOurs(top) ? top : null;
  }

  function setPicking(on: boolean, tell: boolean): void {
    if (picking === on) {
      renderBar();
      return;
    }
    picking = on;
    hover = null;
    drag = null;
    pickStyles(on);
    if (!on && draft) cancelDraft();
    renderBar();
    follow();
    if (tell) void send({ type: 'kai-comments-page', op: 'picking', on });
  }

  // Touches are left alone, so a touch screen still scrolls the page; the click a tap ends in is taken.
  const PRESSES = [
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'click',
    'dblclick',
    'auxclick',
    'contextmenu',
    'dragstart',
    'selectstart',
  ];
  /** A drag this long, in pixels, draws a shape; shorter is a click. */
  const DRAG_START = 6;

  function startDraft(next: Draft): void {
    draft = next;
    openId = null;
    lastError = '';
    renderCard();
    place();
    (card.querySelector('[data-field="draft"]') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  /**
   * In pick mode a press on the page is the layer's, and the page never sees it: a click picks the element under it
   * (on an embedded frame: that spot of the frame), and a drag draws a shape to comment on.
   */
  function onPress(event: Event): void {
    const target = event.target;
    if (!picking || hidden || only || !(target instanceof Element) || isOurs(target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // While a comment is being kept the press is taken from the page all the same, and nothing starts.
    if (shooting || sending) {
      drag = null;
      return;
    }
    const mouse = event as MouseEvent;
    if (event.type === 'pointerdown') {
      // A finger scrolls the page; a mouse or a pen may draw.
      const pointer = event as PointerEvent;
      drag =
        pointer.pointerType !== 'touch' && pointer.button === 0
          ? { x0: mouse.clientX, y0: mouse.clientY, x: mouse.clientX, y: mouse.clientY, moved: false }
          : null;
      return;
    }
    if (event.type === 'pointerup') {
      const ended = drag;
      drag = null;
      if (ended?.moved) {
        swallowUntil = Date.now() + 500;
        finishShape({ ...ended, x: mouse.clientX, y: mouse.clientY });
      }
      follow();
      return;
    }
    if (event.type !== 'click') return;
    if (Date.now() < swallowUntil) {
      swallowUntil = 0;
      return;
    }
    const el = frameUnder(mouse.clientX, mouse.clientY) ?? pickTarget(target);
    startDraft({
      el,
      anchor: anchorOf(el, mouse.clientX, mouse.clientY),
      excerpt: excerptOf(el),
      x: mouse.clientX,
      y: mouse.clientY,
    });
  }

  /** The drag ended: what was drawn becomes the next comment's shape, on the element it belongs to. */
  function finishShape(ended: { x0: number; y0: number; x: number; y: number }): void {
    const drawn = drawnBox(ended);
    if (drawn.w < SHAPE_MIN || drawn.h < SHAPE_MIN) return;
    const el = shapeHost(drawn, frameUnder(drawn.x + drawn.w / 2, drawn.y + drawn.h / 2));
    const anchor = anchorOfShape(el, drawn, tool);
    if (!anchor) return;
    startDraft({ el, anchor, excerpt: excerptOf(el), x: drawn.x + drawn.w, y: drawn.y });
  }

  function onMove(event: Event): void {
    if (!picking || hidden || only) return;
    const mouse = event as MouseEvent;
    if (drag) {
      // The button was let go where the page could not tell (outside the window): the drag is over.
      if (mouse.buttons === 0) drag = null;
      else {
        drag.x = mouse.clientX;
        drag.y = mouse.clientY;
        if (!drag.moved && Math.hypot(drag.x - drag.x0, drag.y - drag.y0) >= DRAG_START) drag.moved = true;
      }
      follow();
      return;
    }
    if (draft) return;
    const target = event.target;
    const next =
      target instanceof Element && !isOurs(target)
        ? (frameUnder(mouse.clientX, mouse.clientY) ?? pickTarget(target))
        : null;
    if (next === hover) return;
    hover = next;
    follow();
  }

  /**
   * Keys typed in the layer's own boxes are the layer's: the page must not read "j" in a comment as its shortcut.
   * Escape closes what is open, then leaves pick mode; Ctrl or Cmd with Enter sends.
   */
  function onKey(event: Event): void {
    const key = event as KeyboardEvent;
    const inLayer = key.target === host;
    if (key.type === 'keydown' && key.key === 'Escape' && (draft || openId || picking || zoomId)) {
      if (zoomId) showZoom(null);
      else if (drag) {
        drag = null;
        follow();
      } else if (draft) cancelDraft();
      else if (openId) closeCard();
      else setPicking(false, true);
      key.preventDefault();
      key.stopImmediatePropagation();
      return;
    }
    if (!inLayer) return;
    key.stopImmediatePropagation();
    if (key.type !== 'keydown' || key.key !== 'Enter' || !(key.metaKey || key.ctrlKey)) return;
    key.preventDefault();
    const field = (shadow.activeElement as HTMLElement | null)?.dataset.field;
    if (field === 'draft') submitDraft();
    else if (field === 'reply' && openId) sendReply(openId);
    else if (field === 'edit' && editing) saveEdit(editing);
  }

  /** A page that traps focus in its own dialog must not pull it out of a comment being written. */
  function onFocus(event: Event): void {
    if (event.target === host) event.stopImmediatePropagation();
  }

  // Presses inside the layer stop at it, so a page's "click outside to close" does not close what is being commented on.
  for (const type of ['pointerdown', 'mousedown', 'click', 'mouseup', 'pointerup', 'wheel']) {
    root.addEventListener(type, event => event.stopPropagation());
  }

  /* ── A share's pictures ────────────────────────────────────────────── */

  async function captureStart(ids: string[]): Promise<{ found: number[]; missing: number[] }> {
    // A smooth scroll still on its way (a pin just opened from the checklist) is stopped where it is.
    window.scrollTo({ left: window.scrollX, top: window.scrollY, behavior: 'instant' as ScrollBehavior });
    scrollBack ??= { x: window.scrollX, y: window.scrollY };
    only = new Set(ids);
    setPicking(false, false);
    draft = null;
    openId = null;
    renderBar();
    setComments(comments);
    for (const pin of pins.values()) {
      pin.captured = false;
      pin.node.classList.remove('flash');
    }
    // A page that is still drawing gets a few more looks before a pin counts as not there.
    for (let tries = 0; tries < 8 && [...pins.values()].some(p => !p.el); tries++) {
      await sleep(300);
      search(true);
    }
    const all = [...pins.values()];
    return {
      found: all.filter(p => p.el).map(p => p.comment.number),
      missing: comments.filter(c => only?.has(c.id) && !pins.get(c.id)?.el).map(c => c.number),
    };
  }

  /** Brings the next pin not yet in a picture to the middle of the screen, and says which pins the screen now shows. */
  async function captureNext(): Promise<{
    numbers: number[];
    more: boolean;
    masks: Box[];
    view: { w: number; h: number };
  }> {
    const view = { w: window.innerWidth, h: window.innerHeight };
    const left = [...pins.values()]
      .filter(p => p.el && !p.captured)
      .sort((a, b) => a.comment.number - b.comment.number);
    const pin = left[0];
    if (!pin) return { numbers: [], more: false, masks: [], view };
    pin.el?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
    await nextFrame();
    await sleep(350);
    place();
    await nextFrame();
    // The pin asked for counts as taken even when the page would not show it, so the pictures always end.
    pin.captured = true;
    const numbers: number[] = [];
    for (const other of pins.values()) {
      if (!other.seen) continue;
      other.captured = true;
      numbers.push(other.comment.number);
    }
    return {
      numbers: numbers.sort((a, b) => a - b),
      more: [...pins.values()].some(p => p.el && !p.captured),
      // The boxes of this screen the picture must not show (card numbers, codes).
      masks: maskBoxes({ x: 0, y: 0, ...view }),
      view,
    };
  }

  function captureEnd(): void {
    only = null;
    reported = '';
    if (scrollBack) window.scrollTo({ left: scrollBack.x, top: scrollBack.y, behavior: 'instant' as ScrollBehavior });
    scrollBack = null;
    setComments(comments);
    renderBar();
  }

  /* ── The worker's commands ─────────────────────────────────────────── */

  function onCommand(
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    reply: (answer: unknown) => void,
  ): boolean | undefined {
    const command = message as CommentsTabCommand;
    if (command?.type !== 'kai-comments-tab' || stopped) return undefined;
    if (command.op === 'ping') reply({ ok: true, url: location.href, picking });
    else if (command.op === 'show') {
      // The worker's list is for the address the page has now.
      url = location.href;
      take({ ok: true, comments: command.comments, show: command.show, labels: command.labels });
      reply({ ok: true });
    } else if (command.op === 'pick') {
      setPicking(command.on, false);
      reply({ ok: true });
    } else if (command.op === 'hide') {
      hidden = command.hidden;
      root.hidden = hidden;
      drag = null;
      pickStyles(picking && !hidden);
      renderBar();
      renderCard();
      follow();
      reply({ ok: true });
    } else if (command.op === 'focus') {
      reply({ ok: focusPin(command.id) });
    } else if (command.op === 'capture-start') {
      void captureStart(command.only).then(answer => reply({ ok: true, ...answer }));
      return true;
    } else if (command.op === 'capture-next') {
      void captureNext().then(answer => reply({ ok: true, ...answer }));
      return true;
    } else if (command.op === 'capture-end') {
      captureEnd();
      reply({ ok: true });
    }
    return undefined;
  }

  /** Scrolls a comment's pin to the middle of the screen, opens its thread and flashes it. False when it is not on the page. */
  function focusPin(id: string): boolean {
    if (!pins.has(id) && comments.some(c => c.id === id)) {
      peek = id;
      setComments(comments);
    }
    search(true);
    const pin = pins.get(id);
    if (!pin?.el) {
      dropPeek();
      return false;
    }
    // A page that is not on screen does not animate: there the scroll is at once.
    pin.el.scrollIntoView({
      block: 'center',
      inline: 'center',
      behavior: document.hidden ? ('instant' as ScrollBehavior) : 'smooth',
    });
    follow();
    if (openId !== id) openThread(id);
    pin.node.classList.remove('flash');
    // Restarting the animation needs the class to leave and come back in separate frames. The class goes when the
    // flash is over: left on, the flash would play again each time the pin scrolled back into view.
    requestAnimationFrame(() => pin.node.classList.add('flash'));
    setTimeout(() => pin.node.classList.remove('flash'), 1_600);
    return true;
  }

  /* ── Start and stop ────────────────────────────────────────────────── */

  const observer = new MutationObserver(() => {
    follow();
    if ([...pins.values()].some(p => !p.el?.isConnected)) search();
  });

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (slot.__bashAiCommentLayer === stop) slot.__bashAiCommentLayer = undefined;
    observer.disconnect();
    if (frame) cancelAnimationFrame(frame);
    if (idle) clearTimeout(idle);
    if (searchTimer) clearTimeout(searchTimer);
    for (const type of PRESSES) window.removeEventListener(type, onPress, true);
    for (const type of ['mousemove', 'pointermove']) window.removeEventListener(type, onMove, true);
    for (const type of ['keydown', 'keyup', 'keypress']) window.removeEventListener(type, onKey, true);
    for (const type of ['focusin', 'focusout']) window.removeEventListener(type, onFocus, true);
    window.removeEventListener('scroll', follow, true);
    window.removeEventListener('resize', follow);
    try {
      chrome.runtime.onMessage.removeListener(onCommand);
    } catch {
      // The extension is gone; so are its listeners.
    }
    pickStyles(false);
    for (const picture of pictures.values()) picture.bitmap?.close();
    host.remove();
  }

  for (const type of PRESSES) window.addEventListener(type, onPress, { capture: true, passive: false });
  for (const type of ['mousemove', 'pointermove'])
    window.addEventListener(type, onMove, { capture: true, passive: true });
  for (const type of ['keydown', 'keyup', 'keypress']) window.addEventListener(type, onKey, true);
  for (const type of ['focusin', 'focusout']) window.addEventListener(type, onFocus, true);
  window.addEventListener('scroll', follow, { capture: true, passive: true });
  window.addEventListener('resize', follow, { passive: true });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  chrome.runtime.onMessage.addListener(onCommand);

  void send({ type: 'kai-comments-page', op: 'ready', url }).then(take);
  schedule();
}
