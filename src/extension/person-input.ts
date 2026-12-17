// Whose click was that? When the person clicks or types on the page a run works in, the run pauses (./run-pause). A
// small listener in the page says when a press or a key arrived, and the worker tells the person's from Bash AI's own.
//
// The page cannot tell them apart: what the layer sends through the debugger arrives as trusted input, like a hand on
// the mouse. So the worker notes when it sends each press and each key (markOwnInput), from just before it goes out to
// just after Chrome answered, and an event of that kind made in that time is Bash AI's. Any other is the person's. A
// pause for Bash AI's own click would be worse than a click of the person's missed, so the time is wide.
//
// One press makes one click event in the page. So a press accounts for one click and no more: a second click in that
// time is the person's, and the run pauses at once. (Until 0.4.12 it was missed, and the person had to click again.)
// Which of the two the page told first does not matter: there are two, and only one was sent. Keys are not counted: the
// page reports a burst of them as one, and the person's next key says as much.
//
// Only what uses the page counts: a press of the main button, and keys that type or act. Moving the mouse, scrolling
// (the wheel, a scrollbar, the arrow and page keys with nothing focused), copying and a right click do not. The page
// says that a key was pressed, never which.
import type { PersonUse } from '@src/agent/ports';
import type { Attacher, CdpPort } from '@src/browser-control';
import { override } from './override';

export type PersonHow = PersonUse['how'];

/** The message from a page: the kind of input, and when it was made, on the clock the worker reads too. */
export const PERSON_INPUT = 'kai-person-input';

/** An event made this long before the worker noted the send, or after Chrome's answer to it, is still the send's. */
export const EARLY_MS = 50;
export const LATE_MS = 250;
/** How long a send is kept: a page that was busy tells of an event long after it was made. */
const KEEP_MS = 60_000;
/** How long a page action waits for the listener to be in the page; past it, the action goes ahead. */
export const WATCH_WAIT_MS = 300;

/** One press or key that was sent. `told`: the page has reported the click this press made. */
interface Sent {
  how: PersonHow;
  from: number;
  to: number;
  told: boolean;
}

/** When Bash AI's own presses and keys went to each tab. */
export class OwnInput {
  #sent = new Map<number, Sent[]>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** A press or a key is about to be sent; the function returned is called once Chrome answered, or gave up. */
  begin(tabId: number, how: PersonHow): () => void {
    const from = this.now();
    const sent = this.#sent.get(tabId) ?? [];
    while (sent.length && sent[0].to < from - KEEP_MS) sent.shift();
    const entry: Sent = { how, from, to: Infinity, told: false };
    sent.push(entry);
    this.#sent.set(tabId, sent);
    return () => {
      entry.to = this.now();
    };
  }

  /** Whether an event made at `at` in this tab was Bash AI's. Asked once for each event: a click uses up its press. */
  claim(tabId: number, how: PersonHow, at: number): boolean {
    const near = (this.#sent.get(tabId) ?? []).filter(
      s => s.how === how && !s.told && at >= s.from - EARLY_MS && at <= s.to + LATE_MS,
    );
    if (!near.length) return false;
    if (how === 'click') {
      // Two presses close together (a double click) can both fit: the click is the one's it was made nearest to.
      const off = (s: Sent) => Math.max(s.from - at, at - s.to, 0);
      near.reduce((best, s) => (off(s) < off(best) ? s : best)).told = true;
    }
    return true;
  }

  forget(tabId: number): void {
    this.#sent.delete(tabId);
  }
}

/** What an input command makes in the page, of what the listener reports; null for a move, a wheel or a release. */
function madeBy(method: string, params?: object): PersonHow | null {
  const { type, button } = (params ?? {}) as { type?: string; button?: string };
  // The listener reports the main button only: a press of another one must not stand for a click of the person's.
  if (method === 'Input.dispatchMouseEvent') return type === 'mousePressed' && button === 'left' ? 'click' : null;
  if (method === 'Input.dispatchKeyEvent') return type === 'keyDown' || type === 'rawKeyDown' ? 'type' : null;
  return null;
}

/**
 * The attacher with every press and key it sends noted in `own`. The layer sends them two ways: presses as commands on
 * `cdp`, keys through the page port (Puppeteer's keyboard), so both are watched.
 */
export function markOwnInput(attacher: Attacher, own: OwnInput): Attacher {
  return {
    async attach(tabId) {
      const attachment = await attacher.attach(tabId);
      const noted = async <T>(how: PersonHow, send: () => Promise<T>): Promise<T> => {
        const end = own.begin(attachment.tabId, how);
        try {
          return await send();
        } finally {
          end();
        }
      };
      const { cdp, page } = attachment;
      const send: CdpPort['send'] = <T>(...args: Parameters<CdpPort['send']>) => {
        const how = madeBy(args[1], args[2]);
        return how ? noted(how, () => cdp.send<T>(...args)) : cdp.send<T>(...args);
      };
      return override(attachment, {
        cdp: override(cdp, { send }),
        page: override(page, { keyDown: key => noted('type', () => page.keyDown(key)) }),
      });
    },
  };
}

export interface WatchPorts {
  /** Runs `watchPerson(on)` in every frame of a tab, or in one document of it. */
  inject(tabId: number, on: boolean, documentId?: string): Promise<unknown>;
  /** The person clicked or typed in a watched tab. */
  used(tabId: number, how: PersonHow): void;
}

/** The listeners in the tabs where runs act, and what they say. */
export class PersonWatch {
  #tabs = new Set<number>();

  constructor(
    private readonly ports: WatchPorts,
    private readonly own: OwnInput,
  ) {}

  /** A run begins to act in a tab: the listener is in its pages before the action, or after WATCH_WAIT_MS at most. */
  async watch(tabId: number): Promise<void> {
    if (this.#tabs.has(tabId)) return;
    this.#tabs.add(tabId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.ports.inject(tabId, true).catch(() => undefined),
      new Promise<void>(resolve => (timer = setTimeout(resolve, WATCH_WAIT_MS))),
    ]);
    clearTimeout(timer);
  }

  unwatch(tabId: number): void {
    if (!this.#tabs.delete(tabId)) return;
    this.own.forget(tabId);
    void this.ports.inject(tabId, false).catch(() => undefined);
  }

  /** A new document in a tab, in any frame: the listener went with the old one. */
  committed(tabId: number, documentId?: string): void {
    if (this.#tabs.has(tabId)) void this.ports.inject(tabId, true, documentId).catch(() => undefined);
  }

  /** A page says that a press or a key arrived. */
  heard(tabId: number, how: PersonHow, at: number): void {
    if (!this.#tabs.has(tabId)) {
      // Nothing acts there: a listener left by a worker that stopped during a run, or on a page that Back brought back.
      void this.ports.inject(tabId, false).catch(() => undefined);
      return;
    }
    if (!this.own.claim(tabId, how, at)) this.ports.used(tabId, how);
  }
}

/**
 * Runs in the page, in the extension's isolated world, passed whole to chrome.scripting.executeScript: it must not use
 * anything from outside its own body. The page's own script cannot see the listener, reach the message, or make an
 * event that passes `isTrusted`.
 */
export function watchPerson(on: boolean, type: string): void {
  const KEY = '__bashAiPerson';
  const g = globalThis as unknown as Record<string, (() => void) | undefined>;
  g[KEY]?.();
  g[KEY] = undefined;
  if (!on) return;
  /** Keys come fast, and one says as much as ten. */
  const KEY_GAP_MS = 100;
  /** About a scrollbar's width, for the ones that float over the page and take no room of their own. */
  const BAR_PX = 17;
  let lastKey = 0;
  const tell = (how: 'click' | 'type', e: Event) => {
    // The extension was updated or removed: this listener is nobody's.
    if (!globalThis.chrome?.runtime?.id) {
      stop();
      return;
    }
    // When the event was made, not when a busy page got to it, on the clock the worker reads. The page's own start time
    // is not used: it drifts from the clock when the computer sleeps.
    const at = Date.now() - Math.max(0, performance.now() - e.timeStamp);
    void chrome.runtime.sendMessage({ type, how, at }).catch(() => undefined);
  };
  /** A press on the scrollbar of the page or of a box in it. */
  const onScrollbar = (e: PointerEvent): boolean => {
    const el = e.composedPath()[0];
    if (!(el instanceof Element)) return false;
    const root = el === document.documentElement;
    const style = root ? null : getComputedStyle(el);
    const scrolls = (overflow?: string) => root || overflow === 'auto' || overflow === 'scroll';
    const box = root ? { right: innerWidth, bottom: innerHeight } : el.getBoundingClientRect();
    return (
      (el.scrollHeight > el.clientHeight && scrolls(style?.overflowY) && e.clientX >= box.right - BAR_PX) ||
      (el.scrollWidth > el.clientWidth && scrolls(style?.overflowX) && e.clientY >= box.bottom - BAR_PX)
    );
  };
  const onPointer = (e: PointerEvent) => {
    if (e.isTrusted && e.button === 0 && !onScrollbar(e)) tell('click', e);
  };
  const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '];
  const ACTING_KEYS = ['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'Dead', 'Process'];
  /** With Ctrl or Cmd: what changes a page. Copying, finding and switching tabs do not. */
  const ACTING_CHORDS = ['v', 'x', 'z', 'y', 'enter', 'backspace', 'delete'];
  const onKey = (e: KeyboardEvent) => {
    // Chrome's autofill makes key events that are no KeyboardEvent.
    if (!e.isTrusted || !(e instanceof KeyboardEvent) || e.repeat) return;
    const { key } = e;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (!ACTING_CHORDS.includes(key.toLowerCase())) return;
    } else if (SCROLL_KEYS.includes(key)) {
      const el = e.composedPath()[0];
      if (el === document.body || el === document.documentElement || el === document) return;
    } else if (key.length !== 1 && !ACTING_KEYS.includes(key)) return;
    const now = performance.now();
    if (now - lastKey < KEY_GAP_MS) return;
    lastKey = now;
    tell('type', e);
  };
  const stop = () => {
    removeEventListener('pointerdown', onPointer, true);
    removeEventListener('keydown', onKey, true);
  };
  addEventListener('pointerdown', onPointer, true);
  addEventListener('keydown', onKey, true);
  g[KEY] = stop;
}

/** Puts `watchPerson(on)` into every frame of a tab, or into one document of it. */
export async function injectPersonWatch(tabId: number, on: boolean, documentId?: string): Promise<void> {
  await chrome.scripting.executeScript({
    target: documentId ? { tabId, documentIds: [documentId] } : { tabId, allFrames: true },
    func: watchPerson,
    args: [on, PERSON_INPUT],
    injectImmediately: true,
  });
}

/** The pages' messages, and new documents in any frame. Registered at worker start. */
export function listenForPerson(watch: PersonWatch): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    const m = message as { type?: string; how?: unknown; at?: unknown } | null;
    if (m?.type !== PERSON_INPUT || sender.id !== chrome.runtime.id || sender.tab?.id === undefined) return;
    if ((m.how === 'click' || m.how === 'type') && typeof m.at === 'number') watch.heard(sender.tab.id, m.how, m.at);
  });
  chrome.webNavigation.onCommitted.addListener(details => watch.committed(details.tabId, details.documentId));
}
