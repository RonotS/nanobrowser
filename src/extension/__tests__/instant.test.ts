// What an instant command does in the browser, with a stand-in for chrome.tabs. The scrolling itself runs in a page:
// the check `instant` (src/background/checks/instant.ts) covers it in Chrome.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextZoom, runInstant, scrollThrough } from '../instant';
import type { InstantPorts, ScrollAsk, ScrollReport } from '../instant';

const free: InstantPorts = { working: async () => false, blocked: async () => false };

interface FakeTab {
  id: number;
  index: number;
  windowId: number;
  active: boolean;
  url: string;
}

let tabs: FakeTab[];
let calls: string[];
let zoom: number;
let history: boolean;
/** Pages the tab's own history has that Chrome's Back passes over, as nobody clicked in them. */
let untouched: boolean;
let onUpdated: Array<(id: number, change: { status?: string }) => void>;
let page: ScrollReport | Error;

beforeEach(() => {
  tabs = [
    { id: 11, index: 0, windowId: 1, active: true, url: 'https://app.example.com/leads' },
    { id: 12, index: 1, windowId: 1, active: false, url: 'https://example.com/' },
    { id: 13, index: 2, windowId: 1, active: false, url: 'https://example.org/' },
    { id: 21, index: 0, windowId: 2, active: true, url: 'https://example.net/' },
  ];
  calls = [];
  zoom = 1;
  history = true;
  untouched = false;
  onUpdated = [];
  page = { outcome: 'moved' };
  const move = (what: string) => async (id: number) => {
    if (!history) throw new Error('Cannot find a next page in history.');
    calls.push(`${what} ${id}`);
  };
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal('chrome', {
    tabs: {
      get: async (id: number) => {
        const tab = tabs.find(t => t.id === id);
        if (!tab) throw new Error(`No tab with id: ${id}.`);
        return tab;
      },
      query: async (q: { windowId: number; active?: boolean }) =>
        tabs.filter(t => t.windowId === q.windowId && (q.active === undefined || t.active === q.active)).reverse(),
      update: async (id: number) => {
        calls.push(`front ${id}`);
        for (const t of tabs) if (t.windowId === 1) t.active = t.id === id;
      },
      create: async (o: { windowId: number }) => calls.push(`new in ${o.windowId}`),
      goBack: move('back'),
      goForward: move('forward'),
      reload: async (id: number) => calls.push(`reload ${id}`),
      getZoom: async () => zoom,
      onUpdated: {
        addListener: (f: (typeof onUpdated)[number]) => onUpdated.push(f),
        removeListener: (f: (typeof onUpdated)[number]) => (onUpdated = onUpdated.filter(x => x !== f)),
      },
      setZoom: async (id: number, z: number) => calls.push(`zoom ${id} ${z}`),
    },
    scripting: {
      executeScript: async (o: { target: { tabId: number }; args: [ScrollAsk | number] }) => {
        if (page instanceof Error) throw page;
        if (typeof o.args[0] === 'number') {
          calls.push(`history ${o.target.tabId} ${o.args[0]}`);
          if (untouched) for (const f of onUpdated) f(o.target.tabId, { status: 'loading' });
          return [{}];
        }
        calls.push(`scroll ${o.target.tabId} ${o.args[0].direction} ${o.args[0].pages}`);
        return [{ result: page }];
      },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('runInstant', () => {
  it('goes round the tabs of the panel’s own window', async () => {
    expect(await runInstant({ kind: 'tab', step: 1 }, 11, free)).toBe('done');
    expect(await runInstant({ kind: 'tab', step: 1 }, 11, free)).toBe('done');
    expect(await runInstant({ kind: 'tab', step: 1 }, 11, free)).toBe('done');
    expect(await runInstant({ kind: 'tab', step: -1 }, 11, free)).toBe('done');
    expect(calls).toEqual(['front 12', 'front 13', 'front 11', 'front 13']);
    expect(await runInstant({ kind: 'tab', step: 1 }, 21, free)).toBe('one-tab');
  });

  it('works on the tab in front, which may not be the panel’s', async () => {
    await runInstant({ kind: 'tab', step: 1 }, 11, free);
    await runInstant({ kind: 'scroll', direction: 'down', pages: 0.8 }, 11, free);
    await runInstant({ kind: 'scroll-to', to: 'top' }, 11, free);
    await runInstant({ kind: 'back' }, 11, free);
    await runInstant({ kind: 'reload' }, 11, free);
    await runInstant({ kind: 'new-tab' }, 11, free);
    expect(calls.slice(1)).toEqual(['scroll 12 down 0.8', 'scroll 12 up all', 'back 12', 'reload 12', 'new in 1']);
  });

  it('goes back over pages nobody clicked in, which Chrome says are not there', async () => {
    history = false;
    untouched = true;
    expect(await runInstant({ kind: 'back' }, 11, free)).toBe('done');
    expect(await runInstant({ kind: 'forward' }, 11, free)).toBe('done');
    expect(calls).toEqual(['history 11 -1', 'history 11 1']);
    expect(onUpdated).toEqual([]);
  });

  it('says when there is nothing left to do', async () => {
    history = false;
    expect(await runInstant({ kind: 'back' }, 11, free)).toBe('no-back');
    expect(await runInstant({ kind: 'forward' }, 11, free)).toBe('no-forward');
    page = { outcome: 'end' };
    expect(await runInstant({ kind: 'scroll', direction: 'down', pages: 0.8 }, 11, free)).toBe('bottom');
    expect(await runInstant({ kind: 'scroll', direction: 'up', pages: 0.8 }, 11, free)).toBe('top');
  });

  it('leaves to the agent what it cannot do, and a tab it must not touch', async () => {
    const scroll = { kind: 'scroll', direction: 'down', pages: 0.8 } as const;
    page = { outcome: 'none' };
    expect(await runInstant(scroll, 11, free)).toBe('pass');
    page = new Error('Cannot access a chrome:// URL');
    expect(await runInstant(scroll, 11, free)).toBe('pass');
    expect(await runInstant(scroll, 99, free)).toBe('pass');
    calls = [];
    for (const command of [scroll, { kind: 'back' }, { kind: 'reload' }, { kind: 'zoom', step: 1 }] as const) {
      expect(await runInstant(command, 11, { ...free, working: async id => id === 11 })).toBe('pass');
      expect(await runInstant(command, 11, { ...free, blocked: async url => url.includes('app.example') })).toBe(
        'pass',
      );
    }
    expect(calls).toEqual([]);
  });

  it('zooms by Chrome’s steps', async () => {
    await runInstant({ kind: 'zoom', step: 1 }, 11, free);
    zoom = 1.1;
    await runInstant({ kind: 'zoom', step: -1 }, 11, free);
    await runInstant({ kind: 'zoom', step: 0 }, 11, free);
    expect(calls).toEqual(['zoom 11 1.1', 'zoom 11 1', 'zoom 11 0']);
    expect([nextZoom(5, 1), nextZoom(0.25, -1), nextZoom(0.33, 1), nextZoom(1.2, -1)]).toEqual([5, 0.25, 0.5, 1.1]);
  });
});

describe('scrollThrough', () => {
  const size = { width: 800, height: 600 };
  /** A page with an embedded frame in the middle: what each answers. */
  const run = (inside: ScrollReport['outcome'] | null, around: ScrollReport['outcome']) => {
    const asked: string[] = [];
    const outcome = scrollThrough(
      async request => {
        asked.push(request.frame ? 'frame' : request.around ? 'around' : 'page');
        if (request.frame) return inside ? { outcome: inside } : null;
        return request.around ? { outcome: around } : { outcome: 'none', inner: size };
      },
      { direction: 'down', pages: 1 },
    );
    return outcome.then(o => [o, asked.join(' ')]);
  };

  it('moves the frame in the middle first, then what is around it', async () => {
    expect(await run('moved', 'moved')).toEqual(['moved', 'page frame']);
    expect(await run('end', 'moved')).toEqual(['moved', 'page frame around']);
    expect(await run('end', 'none')).toEqual(['end', 'page frame around']);
    expect(await run('none', 'end')).toEqual(['end', 'page frame around']);
    // A frame nothing answers for (its own page is kept from extensions).
    expect(await run(null, 'none')).toEqual(['none', 'page frame around']);
  });

  it('does not follow frames for ever', async () => {
    let asked = 0;
    const outcome = await scrollThrough(
      async request => {
        asked += 1;
        return request.around ? { outcome: 'none' } : { outcome: 'none', inner: size };
      },
      { direction: 'down', pages: 1 },
    );
    expect([outcome, asked]).toEqual(['none', 8]);
  });
});
