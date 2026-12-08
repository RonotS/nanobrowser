// Page comments, on the page (Aaron 2026-12-08: "a Markup clone … I want everything to be live and also
// interactive. When a person scrolls and gets the experience, it gets the exact context"). The worker puts this
// script into the top frame of a page that has comments, or where the person wants to add one
// (src/extension/comments.ts). It draws a numbered pin on each comment's element and keeps it there while the page
// scrolls, resizes and redraws; a click on a pin opens its thread (reply, done, edit, remove); in pick mode a click on
// any element of the page starts a new comment on it. Everything it shows lives in one element on <html> with a closed
// shadow root, so the page's styles and scripts do not reach it. It keeps nothing itself: the comments come from the
// worker, and every change goes back through it to Command Center.
//
// The page stays live under it: nothing covers the page, so it scrolls and hovers as always. In pick mode only the
// press itself is taken from the page (a click on a button comments on the button instead of pressing it).
import { clipsOf, LAYER_ATTR, anchorOf, excerptOf, findAnchor, isOurs, pickTarget } from './comment-dom';
import type { PinAnchor, PinState } from '@src/store/pin-anchor';
import type { CommentsPageMessage, CommentsTabCommand, PageComment } from '@src/store/page-comments';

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
  | 'failed',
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
};

interface Pin {
  comment: PageComment;
  el: Element | null;
  state: PinState;
  clips: Element[];
  node: HTMLButtonElement;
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
.pin.done { background: #059669; }
.pin.flash { animation: flash 1.4s ease-out 1; }
@keyframes flash { 0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.9); } 100% { box-shadow: 0 0 0 26px rgba(37, 99, 235, 0); } }
.bar { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); display: none; align-items: center; gap: 10px; padding: 6px 6px 6px 14px; border-radius: 999px; background: #0F1538; border: 1px solid rgba(148, 163, 216, 0.35); box-shadow: 0 6px 24px rgba(10, 14, 39, 0.5); pointer-events: auto; font-weight: 600; }
.bar .dot { width: 8px; height: 8px; border-radius: 50%; background: #2563EB; box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.25); }
.card { position: fixed; left: 0; top: 0; width: ${CARD_WIDTH}px; max-height: min(70vh, 460px); display: none; flex-direction: column; border-radius: 12px; background: #0F1538; border: 1px solid rgba(148, 163, 216, 0.35); box-shadow: 0 12px 36px rgba(10, 14, 39, 0.6); pointer-events: auto; overflow: hidden; }
.head { display: flex; align-items: center; gap: 8px; padding: 10px 10px 8px 12px; border-bottom: 1px solid rgba(148, 163, 216, 0.18); }
.badge { flex: none; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: #2563EB; color: #FFFFFF; font-weight: 700; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; }
.badge.done { background: #059669; }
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
`;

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
  const pinBox = h('div');
  const bar = h('div', { class: 'bar', role: 'status' });
  const card = h('div', { class: 'card', role: 'dialog' });
  root.append(highlight, pinBox, bar, card);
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

  function setComments(next: PageComment[]): void {
    comments = next;
    const keep = new Set(comments.filter(drawn).map(c => c.id));
    for (const [id, pin] of pins) {
      if (keep.has(id)) continue;
      pin.node.remove();
      pins.delete(id);
    }
    for (const comment of comments) {
      if (!keep.has(comment.id)) continue;
      const pin = pins.get(comment.id);
      if (pin) {
        // The same comment pinned to another element is looked for again.
        if (JSON.stringify(pin.comment.anchor) !== JSON.stringify(comment.anchor)) pin.el = null;
        pin.comment = comment;
        pin.node.textContent = String(comment.number);
        pin.node.setAttribute('aria-label', `${labels.comment} ${comment.number}: ${comment.body.slice(0, 80)}`);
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
      pins.set(comment.id, {
        comment,
        el: null,
        state: 'missing',
        clips: [],
        node,
        captured: false,
        x: 0,
        y: 0,
        seen: false,
      });
    }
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
    for (const pin of pins.values()) {
      const anchor = pin.comment.anchor;
      let seen = false;
      if (pin.el?.isConnected && anchor) {
        const r = pin.el.getBoundingClientRect();
        if (r.width || r.height) {
          const small = r.width <= SMALL.width && r.height <= SMALL.height;
          pin.x = small ? r.right - 2 : r.left + anchor.at.x * r.width;
          pin.y = small ? r.top + 6 : r.top + anchor.at.y * r.height;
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
      pin.node.classList.toggle('open', pin.comment.id === openId);
    }
    const marked = draft?.el ?? (picking ? hover : null);
    if (marked?.isConnected && !only) {
      const r = marked.getBoundingClientRect();
      highlight.style.display = 'block';
      highlight.style.transform = `translate(${Math.round(r.left)}px, ${Math.round(r.top)}px)`;
      highlight.style.width = `${Math.round(r.width)}px`;
      highlight.style.height = `${Math.round(r.height)}px`;
    } else highlight.style.display = 'none';
    placeCard();
  }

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
      point = { x: r.left + draft.anchor.at.x * r.width, y: r.top + draft.anchor.at.y * r.height };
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
  const working = () => pins.size > 0 || picking || draft !== null;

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

  function renderCard(): void {
    const focused = (shadow.activeElement as HTMLElement | null)?.dataset.field ?? null;
    card.replaceChildren();
    if (only || hidden || (!draft && !openId)) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'flex';
    const error = lastError ? h('p', { class: 'err', role: 'alert', text: lastError }) : null;

    if (draft) {
      const box = area(labels.commentPlaceholder, draftText, v => (draftText = v));
      box.dataset.field = 'draft';
      card.append(
        h('div', { class: 'foot' }, [
          box,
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
          h('span', { class: `badge${done ? ' done' : ''}`, text: String(comment.number) }),
          h('span', { class: 'who' }, [
            document.createTextNode(comment.author.name),
            h('span', { class: 'when', text: ` · ${day(comment.createdAt)}` }),
          ]),
          h('button', { class: 'x', type: 'button', 'aria-label': labels.close, text: '×', onclick: closeCard }),
        ]),
        h('div', { class: 'scroll' }, [
          body,
          pin?.state === 'moved' ? h('p', { class: 'note', text: labels.moved }) : null,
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
    if (!draft || !body) return;
    const { anchor, excerpt } = draft;
    void change(
      {
        type: 'kai-comments-page',
        op: 'create',
        pageUrl: location.href,
        pageTitle: document.title,
        anchor,
        excerpt,
        body,
      },
      () => {
        draft = null;
        draftText = '';
      },
    );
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
    bar.append(
      h('span', { class: 'dot' }),
      h('span', { text: labels.picking }),
      button(labels.stop, () => setPicking(false, true), 'primary'),
    );
  }

  const cursorStyle = h('style', { [LAYER_ATTR]: 'cursor', text: '* { cursor: crosshair !important; }' });

  function setPicking(on: boolean, tell: boolean): void {
    if (picking === on) {
      renderBar();
      return;
    }
    picking = on;
    hover = null;
    if (on) document.documentElement.append(cursorStyle);
    else {
      cursorStyle.remove();
      if (draft) cancelDraft();
    }
    renderBar();
    follow();
    if (tell) void send({ type: 'kai-comments-page', op: 'picking', on });
  }

  // Touches are left alone, so a touch screen still scrolls the page; the click a tap ends in is taken.
  const PRESSES = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'];

  /** In pick mode a press on the page is the layer's: the first click picks the element, and the page never sees it. */
  function onPress(event: Event): void {
    const target = event.target;
    if (!picking || hidden || only || !(target instanceof Element) || isOurs(target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    const mouse = event as MouseEvent;
    const el = pickTarget(target);
    draft = {
      el,
      anchor: anchorOf(el, mouse.clientX, mouse.clientY),
      excerpt: excerptOf(el),
      x: mouse.clientX,
      y: mouse.clientY,
    };
    openId = null;
    lastError = '';
    renderCard();
    place();
    (card.querySelector('[data-field="draft"]') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  function onMove(event: Event): void {
    if (!picking || draft) return;
    const target = event.target;
    const next = target instanceof Element && !isOurs(target) ? pickTarget(target) : null;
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
    if (key.type === 'keydown' && key.key === 'Escape' && (draft || openId || picking)) {
      if (draft) cancelDraft();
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

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(null)));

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
  async function captureNext(): Promise<{ numbers: number[]; more: boolean }> {
    const left = [...pins.values()]
      .filter(p => p.el && !p.captured)
      .sort((a, b) => a.comment.number - b.comment.number);
    const pin = left[0];
    if (!pin) return { numbers: [], more: false };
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
    return { numbers: numbers.sort((a, b) => a - b), more: [...pins.values()].some(p => p.el && !p.captured) };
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
      if (hidden) cursorStyle.remove();
      else if (picking) document.documentElement.append(cursorStyle);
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
    cursorStyle.remove();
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
