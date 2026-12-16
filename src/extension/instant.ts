// Instant commands done in the worker (Aaron 2026-12-15): what src/store/instant-command.ts read from the person's
// words, done at once in the tab they look at, with no model and without the layer, so Chrome's debugger bar does not
// come up for a scroll. It is the person's own step, like a key they press: it reads nothing from the page and changes
// nothing in it. Whatever cannot be done here is answered `pass`, and the message goes to the main agent as before.
import type { InstantCommand, InstantOutcome } from '@src/store/instant-command';

export interface InstantPorts {
  /** The agent (this chat's, another's or a helper) works in this tab: nothing moves under it. */
  working(tabId: number): Promise<boolean>;
  /** The person blocked Bash AI on this site. */
  blocked(url: string): Promise<boolean>;
}

/** Chrome's own zoom steps. */
const ZOOMS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** The next zoom in a direction; the same one at either end. */
export function nextZoom(zoom: number, step: 1 | -1): number {
  const near = 0.01;
  return step > 0
    ? (ZOOMS.find(z => z > zoom + near) ?? ZOOMS[ZOOMS.length - 1])
    : (ZOOMS.findLast(z => z < zoom - near) ?? ZOOMS[0]);
}

interface Size {
  width: number;
  height: number;
}

export interface ScrollAsk {
  direction: 'up' | 'down';
  /** How far, in heights of what scrolls. No null here or below: Chrome leaves it out of what a page is given. */
  pages: number | 'all';
  /** Only the embedded frame that shows at this size answers; without it, the page itself. */
  frame?: Size;
  /** The frame in the middle was tried and could not move: what is around it. */
  around?: boolean;
}

export interface ScrollReport {
  /** `end`: it scrolls, but is already there. `none`: nothing here scrolls. */
  outcome: 'moved' | 'end' | 'none';
  /** An embedded frame fills the middle: it goes first. */
  inner?: Size;
}

/**
 * Runs in the page, in the extension's isolated world, passed whole to chrome.scripting.executeScript: it must not use
 * anything from outside its own body. It moves what a mouse wheel in the middle of the screen would: the list or the
 * panel there, then what is around it, then the page. When nothing there scrolls (a map, an empty column), the largest
 * part of the screen that does.
 */
export function scrollPage(ask: ScrollAsk): ScrollReport | null {
  const { direction, pages, frame } = ask;
  if (
    frame &&
    (window === window.top || Math.abs(innerWidth - frame.width) > 2 || Math.abs(innerHeight - frame.height) > 2)
  )
    return null;
  const root = document.scrollingElement ?? document.documentElement;
  const overflow = (el: Element) => getComputedStyle(el).overflowY;
  // A page behind an open dialog is often locked (overflow hidden on the page): a wheel would not move it either.
  const locked = /hidden|clip/.test(
    overflow(document.documentElement) === 'visible' && document.body
      ? overflow(document.body)
      : overflow(document.documentElement),
  );
  const scrolls = (el: Element): boolean => {
    if (el.scrollHeight <= el.clientHeight + 1) return false;
    return el === root ? !locked : /auto|scroll|overlay/.test(overflow(el));
  };
  const large = (el: Element, part: number): boolean => {
    if (el === root) return true;
    const r = el.getBoundingClientRect();
    const width = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
    const height = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return width >= innerWidth * part && height >= innerHeight * part;
  };
  const canMove = (el: Element): boolean =>
    direction === 'up' ? el.scrollTop > 1 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  const move = (el: Element): ScrollReport => {
    const far = pages === 'all' || pages > 3 || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = far ? 'instant' : 'smooth';
    if (pages === 'all') el.scrollTo({ top: direction === 'up' ? 0 : el.scrollHeight, behavior });
    else el.scrollBy({ top: (direction === 'up' ? -1 : 1) * Math.max(1, el.clientHeight * pages), behavior });
    return { outcome: 'moved' };
  };

  let at = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  while (at?.shadowRoot) {
    const deeper = at.shadowRoot.elementFromPoint(innerWidth / 2, innerHeight / 2);
    if (!deeper || deeper === at) break;
    at = deeper;
  }
  if (at && !ask.around && (at instanceof HTMLIFrameElement || at.tagName === 'FRAME') && large(at, 0.3)) {
    const style = getComputedStyle(at);
    const inside = (a: string, b: string) => (parseFloat(a) || 0) + (parseFloat(b) || 0);
    return {
      outcome: 'none',
      inner: {
        width: at.clientWidth - inside(style.paddingLeft, style.paddingRight),
        height: at.clientHeight - inside(style.paddingTop, style.paddingBottom),
      },
    };
  }

  // From the middle outwards. Something fixed over the page does not move with it, so the page is not part of its way.
  const way: Element[] = [];
  let fixed = false;
  for (let el: Element | null = at; el && el !== root;) {
    if (!(el instanceof HTMLTextAreaElement) && large(el, 0.2) && scrolls(el)) way.push(el);
    if (getComputedStyle(el).position === 'fixed') fixed = true;
    const parent: Node | null = el.assignedSlot ?? el.parentElement ?? el.getRootNode();
    el = parent instanceof Element ? parent : parent instanceof ShadowRoot ? parent.host : null;
  }
  if (!fixed && scrolls(root)) way.push(root);
  const next = way.find(canMove);
  if (next) return move(next);
  if (way.length) return { outcome: 'end' };

  const others = [...document.querySelectorAll('*')].filter(
    el => el.scrollHeight > el.clientHeight + 1 && el !== document.body && large(el, 0.3) && scrolls(el),
  );
  const area = (el: Element) => el.clientWidth * el.clientHeight;
  others.sort((a, b) => area(b) - area(a));
  const other = others.find(canMove);
  if (other) return move(other);
  return { outcome: others.length ? 'end' : 'none' };
}

/** Asks the page, or the embedded frame of that size, to scroll. Null when no frame answers. */
async function ask(tabId: number, request: ScrollAsk): Promise<ScrollReport | null> {
  const results = await chrome.scripting.executeScript({
    target: request.frame ? { tabId, allFrames: true } : { tabId },
    func: scrollPage,
    args: [request],
    injectImmediately: true,
  });
  return results.map(r => r.result as ScrollReport | null | undefined).find(r => r) ?? null;
}

/** Frames inside frames are followed this deep. */
const MAX_FRAMES = 3;

type Ask = (request: ScrollAsk) => Promise<ScrollReport | null>;

/** Scrolls what is in the middle of the screen, inside an embedded frame when one is there, else around it. */
export async function scrollThrough(
  run: Ask,
  request: Pick<ScrollAsk, 'direction' | 'pages'>,
  frame?: Size,
  depth = 0,
): Promise<ScrollReport['outcome']> {
  const report = await run({ ...request, frame });
  if (!report) return 'none';
  if (!report.inner) return report.outcome;
  const inside = depth < MAX_FRAMES ? await scrollThrough(run, request, report.inner, depth + 1) : 'none';
  if (inside === 'moved') return 'moved';
  const around = (await run({ ...request, frame, around: true }))?.outcome ?? 'none';
  return around === 'none' ? inside : around;
}

/** How long a page may take to start leaving. */
const LEAVE_MS = 700;

/**
 * Back or forward as the page itself does it. Chrome's own Back passes over pages nobody has clicked in, and says there
 * is nothing to go back to when there are only such pages: the ones the agent opened by itself. Says whether the tab
 * went anywhere.
 */
async function goInPage(tabId: number, step: 1 | -1): Promise<boolean> {
  let end: (left: boolean) => void = () => undefined;
  const leaving = new Promise<boolean>(resolve => (end = resolve));
  const onUpdated = (id: number, change: { status?: string; url?: string }) => {
    if (id === tabId && (change.status === 'loading' || change.url)) end(true);
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  const timer = setTimeout(() => end(false), LEAVE_MS);
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (by: number) => history.go(by),
      args: [step],
      injectImmediately: true,
    });
    return await leaving;
  } catch {
    // A page extensions are kept out of: what Chrome said stands.
    return false;
  } finally {
    clearTimeout(timer);
    chrome.tabs.onUpdated.removeListener(onUpdated);
  }
}

/** Does the command in the tab the person looks at: the front tab of the window the panel is in. */
export async function runInstant(
  command: InstantCommand,
  panelTabId: number,
  ports: InstantPorts,
): Promise<InstantOutcome> {
  try {
    const { windowId } = await chrome.tabs.get(panelTabId);
    if (command.kind === 'new-tab') {
      await chrome.tabs.create({ windowId });
      return 'done';
    }
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (tab?.id === undefined) return 'pass';
    if (command.kind === 'tab') {
      const tabs = (await chrome.tabs.query({ windowId })).sort((a, b) => a.index - b.index);
      if (tabs.length < 2) return 'one-tab';
      const at = tabs.findIndex(x => x.id === tab.id);
      const next = tabs[(at + command.step + tabs.length) % tabs.length];
      if (next.id === undefined) return 'pass';
      await chrome.tabs.update(next.id, { active: true });
      return 'done';
    }
    const tabId = tab.id;
    if ((await ports.working(tabId)) || (tab.url && (await ports.blocked(tab.url)))) return 'pass';
    switch (command.kind) {
      case 'back':
      case 'forward':
        try {
          await (command.kind === 'back' ? chrome.tabs.goBack(tabId) : chrome.tabs.goForward(tabId));
          return 'done';
        } catch (error) {
          // "Cannot find a next page in history.", for both.
          if (!/history/i.test(String(error))) throw error;
          if (await goInPage(tabId, command.kind === 'back' ? -1 : 1)) return 'done';
          return command.kind === 'back' ? 'no-back' : 'no-forward';
        }
      case 'reload':
        await chrome.tabs.reload(tabId);
        return 'done';
      case 'zoom':
        // 0 sets the size the person chose as Chrome's default.
        await chrome.tabs.setZoom(tabId, command.step ? nextZoom(await chrome.tabs.getZoom(tabId), command.step) : 0);
        return 'done';
      case 'scroll':
      case 'scroll-to': {
        const direction = command.kind === 'scroll' ? command.direction : command.to === 'top' ? 'up' : 'down';
        const pages = command.kind === 'scroll' ? command.pages : 'all';
        const outcome = await scrollThrough(request => ask(tabId, request), { direction, pages });
        if (outcome === 'moved') return 'done';
        // Nothing the page's own scrolling can move (a sheet, a map, a PDF): the agent has a mouse wheel.
        return outcome === 'none' ? 'pass' : direction === 'up' ? 'top' : 'bottom';
      }
    }
  } catch (error) {
    // Chrome's own pages, the Web Store, a tab that closed meanwhile.
    console.warn('[instant] left to the agent', command.kind, error);
    return 'pass';
  }
}
