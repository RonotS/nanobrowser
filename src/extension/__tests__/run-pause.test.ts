// One run's pause while the person uses the page it works in (run-pause.ts).
import { describe, expect, it } from 'vitest';
import type { Session } from '@src/browser-control';
import { actedTab, layerPort } from '../agent-session';
import { RunPause } from '../run-pause';

function setup() {
  const state = { working: true, answering: false };
  const cards: string[] = [];
  const listening: string[] = [];
  let letGo: () => void = () => undefined;
  const pause = new RunPause({
    working: () => state.working,
    answering: () => state.answering,
    open: use => {
      cards.push(`${use.how} in ${use.tabId}`);
      return new Promise<void>(resolve => (letGo = resolve));
    },
    close: () => letGo(),
    watch: async tabId => void listening.push(`on ${tabId}`),
    unwatch: tabId => void listening.push(`off ${tabId}`),
  });
  /** Whether `enter` is still waiting a moment later, and what it answered once it did. */
  const entering = (pageAction: boolean) => {
    const e: { waits: boolean; use?: unknown; done: Promise<void> } = { waits: true, done: Promise.resolve() };
    e.done = pause.enter(pageAction).then(use => {
      e.waits = false;
      e.use = use;
    });
    return e;
  };
  return { pause, state, cards, listening, entering, continued: () => letGo() };
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

describe('RunPause', () => {
  it('pauses at once where the run has changed something, and goes on with Continue', async () => {
    const s = setup();
    await s.pause.acts(1, 'click');
    const before = s.pause.signal;
    s.pause.used({ how: 'click', tabId: 1 });
    expect(s.cards).toEqual(['click in 1']);
    expect(before.aborted).toBe(true);
    // Everything waits, reads too.
    const read = s.entering(false);
    await settled();
    expect(read.waits).toBe(true);
    s.continued();
    await read.done;
    expect(read.use).toEqual({ how: 'click', tabId: 1 });
    // Told once, and the next action has a signal of its own.
    expect(await s.pause.enter(true)).toBeNull();
    expect(s.pause.signal.aborted).toBe(false);
  });

  it('more clicks while it is paused open no second card', async () => {
    const s = setup();
    await s.pause.acts(1, 'type');
    for (let i = 0; i < 3; i++) s.pause.used({ how: 'type', tabId: 1 });
    expect(s.cards).toHaveLength(1);
  });

  it('on a page it only opened or read, waits with the pause until its next page action', async () => {
    const s = setup();
    await s.pause.acts(1, 'navigate');
    s.pause.used({ how: 'click', tabId: 1 });
    expect(s.cards).toEqual([]);
    expect(s.pause.signal.aborted).toBe(false);
    expect(await s.pause.enter(false)).toBeNull();
    expect(s.cards).toEqual([]);
    const act = s.entering(true);
    await settled();
    expect(s.cards).toEqual(['click in 1']);
    expect(act.waits).toBe(true);
    s.continued();
    await act.done;
    expect(act.use).toEqual({ how: 'click', tabId: 1 });
  });

  it('does not break into an answer being written', async () => {
    const s = setup();
    await s.pause.acts(1, 'click');
    s.state.answering = true;
    s.pause.used({ how: 'click', tabId: 1 });
    expect(s.cards).toEqual([]);
  });

  it('goes on with a message, whether the pause showed or was kept in mind', async () => {
    const shown = setup();
    await shown.pause.acts(1, 'click');
    shown.pause.used({ how: 'click', tabId: 1 });
    shown.pause.goOn();
    expect(await shown.pause.enter(true)).toEqual({ how: 'click', tabId: 1 });
    const kept = setup();
    await kept.pause.acts(1, 'scroll');
    kept.pause.used({ how: 'type', tabId: 1 });
    expect(kept.pause.take()).toBeNull();
    kept.pause.goOn();
    expect(kept.pause.take()).toEqual({ how: 'type', tabId: 1 });
    expect(kept.pause.take()).toBeNull();
    expect(kept.cards).toEqual([]);
  });

  it('a message with nothing paused changes nothing', async () => {
    const s = setup();
    s.pause.goOn();
    expect(await s.pause.enter(true)).toBeNull();
  });

  it('listens only where it acts: a click elsewhere, or after it moved on, does not count', async () => {
    const s = setup();
    await s.pause.acts(1, 'click');
    s.pause.used({ how: 'click', tabId: 2 });
    await s.pause.acts(2, 'scroll');
    s.pause.used({ how: 'click', tabId: 1 });
    expect(s.cards).toEqual([]);
    // It changed something in tab 1, not in tab 2.
    s.pause.used({ how: 'click', tabId: 2 });
    expect(s.cards).toEqual([]);
    s.pause.end();
    expect(s.listening).toEqual(['on 1', 'off 1', 'on 2', 'off 2']);
  });

  it('does not count while a card already waits for the person, or after the run', async () => {
    const s = setup();
    await s.pause.acts(1, 'click');
    s.state.working = false;
    s.pause.used({ how: 'click', tabId: 1 });
    s.state.working = true;
    s.pause.end();
    s.pause.used({ how: 'click', tabId: 1 });
    expect(s.cards).toEqual([]);
  });
});

describe('where a page action acts', () => {
  const session = (dialog = false) => {
    const called: string[] = [];
    const s = {
      activeTabId: 1,
      hasTab: (tabId: number) => tabId < 9,
      controller: {
        registry: { get: (ref: string) => (ref === 'e5' ? { tabId: 7 } : undefined) },
        tabState: () => ({ pending: dialog ? [{ kind: 'dialog' }] : [] }),
      },
      call: async (tool: string) => {
        called.push(tool);
        return { ok: true, text: tool };
      },
    };
    return { s: s as unknown as Session, called };
  };

  it('is the target’s tab, then tabId, then the active tab', () => {
    const { s } = session();
    expect(actedTab(s, { target: { ref: 'e5' }, tabId: 2 })).toBe(7);
    expect(actedTab(s, { fields: [{ target: { ref: 'e5' } }] })).toBe(7);
    expect(actedTab(s, { target: { name: 'Save' }, tabId: 2 })).toBe(2);
    expect(actedTab(s, {})).toBe(1);
    expect(actedTab(s, { target: { ref: 'gone' } })).toBeNull();
  });

  it('is told to the pause before the action begins, and not for a read or a tab that is not the run’s', async () => {
    const { s, called } = session();
    const told: string[] = [];
    const port = layerPort(s, undefined, undefined, {
      acts: async (tabId, tool) => {
        await settled();
        told.push(`${tool} in ${tabId}, after ${called.length} calls`);
      },
    });
    await port.call('snapshot', {});
    await port.call('click', { target: { ref: 'e5' } });
    await port.call('click', { tabId: 9 });
    expect(told).toEqual(['click in 7, after 1 calls']);
    expect(called).toEqual(['snapshot', 'click', 'click']);
  });

  it('does not wait on a page that a dialog holds', async () => {
    const { s, called } = session(true);
    const port = layerPort(s, undefined, undefined, { acts: () => new Promise(() => undefined) });
    await port.call('handle_dialog', { accept: true });
    expect(called).toEqual(['handle_dialog']);
  });
});
