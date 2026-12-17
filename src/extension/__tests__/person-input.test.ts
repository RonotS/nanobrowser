// Whose click was it: the person's, or Bash AI's own (person-input.ts). What the page itself reports is checked in a
// real Chrome (src/background/checks/page-pause.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CdpPort, TabAttachment } from '@src/browser-control';
import { EARLY_MS, LATE_MS, markOwnInput, OwnInput, PersonWatch, WATCH_WAIT_MS } from '../person-input';
import type { PersonHow } from '../person-input';

afterEach(() => vi.useRealTimers());

function clock(start = 100_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

describe('OwnInput', () => {
  /** One press sent at the clock's time and answered 80 ms later. */
  function pressed() {
    const c = clock();
    const own = new OwnInput(c.now);
    const sentAt = c.t;
    const answered = own.begin(1, 'click');
    c.t += 80;
    answered();
    return { c, own, sentAt };
  }

  it('takes what was made around a send for Bash AI’s own, and nothing before or after', () => {
    for (const [after, mine] of [
      [-EARLY_MS, true],
      [40, true],
      [80 + LATE_MS, true],
      [-EARLY_MS - 1, false],
      [80 + LATE_MS + 1, false],
    ] as const) {
      const { own, sentAt } = pressed();
      expect(own.claim(1, 'click', sentAt + after)).toBe(mine);
    }
  });

  it('takes one click for one press: a second one right after is the person’s, whichever the page tells first', () => {
    const { own, sentAt } = pressed();
    expect(own.claim(1, 'click', sentAt + 10)).toBe(true);
    expect(own.claim(1, 'click', sentAt + 90)).toBe(false);
    const other = pressed();
    expect(other.own.claim(1, 'click', other.sentAt + 90)).toBe(true);
    expect(other.own.claim(1, 'click', other.sentAt + 10)).toBe(false);
  });

  it('takes both clicks of a double click for its own, told in either order, and a third for the person’s', () => {
    for (const order of [
      [5, 125],
      [125, 5],
    ]) {
      const { c, own, sentAt } = pressed();
      c.t = sentAt + 120;
      own.begin(1, 'click')();
      expect(order.map(after => own.claim(1, 'click', sentAt + after))).toEqual([true, true]);
      expect(own.claim(1, 'click', sentAt + 130)).toBe(false);
    }
  });

  it('does not count keys: the page tells of a burst as one, and of one press more than once', () => {
    const c = clock();
    const own = new OwnInput(c.now);
    own.begin(1, 'type')();
    expect([own.claim(1, 'type', c.t), own.claim(1, 'type', c.t + 100)]).toEqual([true, true]);
  });

  it('tells clicks from keys, and one tab from another', () => {
    const c = clock();
    const own = new OwnInput(c.now);
    own.begin(1, 'type')();
    expect(own.claim(1, 'type', c.t)).toBe(true);
    expect(own.claim(1, 'click', c.t)).toBe(false);
    expect(own.claim(2, 'type', c.t)).toBe(false);
  });

  it('is its own for as long as Chrome has not answered, and when a busy page tells of it late', () => {
    const c = clock();
    const own = new OwnInput(c.now);
    const madeAt = c.t + 10;
    const answered = own.begin(1, 'click');
    c.t += 5_000;
    answered();
    // The page was frozen: it says so 20 s later, with the time the event was made, after a later press was sent.
    c.t += 20_000;
    own.begin(1, 'click')();
    expect(own.claim(1, 'click', madeAt)).toBe(true);
    expect(own.claim(1, 'click', c.t)).toBe(true);
    const waiting = new OwnInput(c.now);
    waiting.begin(1, 'click');
    c.t += 5_000;
    expect(waiting.claim(1, 'click', c.t)).toBe(true);
  });

  it('forgets a tab', () => {
    const c = clock();
    const own = new OwnInput(c.now);
    own.begin(1, 'click')();
    own.forget(1);
    expect(own.claim(1, 'click', c.t)).toBe(false);
  });
});

describe('markOwnInput', () => {
  /** A connection with private state, as the real one has: its methods must keep it as their `this`. */
  class Connection {
    #log: string[] = [];
    readonly tabId = 7;
    readonly cdp = {
      send: async (_: unknown, method: string, params?: { type?: string }) => {
        this.#log.push(`${method} ${params?.type ?? ''}`.trim());
        if (params?.type === 'mousePressed' && this.fail) throw new Error('detached');
      },
    };
    readonly page = { keyDown: async (key: string) => void this.#log.push(`key ${key}`) };
    fail = false;
    log(): string[] {
      return this.#log;
    }
  }

  async function attached() {
    const c = clock();
    const own = new OwnInput(c.now);
    const connection = new Connection();
    const attachment = await markOwnInput({ attach: async () => connection as unknown as TabAttachment }, own).attach(
      7,
    );
    const send = (method: string, params: object) =>
      (attachment.cdp.send as CdpPort['send'])(undefined, method as never, params as never);
    return { c, own, connection, attachment, send };
  }

  it('notes a press of the main button, and a key on either way out; not a move, a wheel, a release or a right click', async () => {
    const { c, own, connection, attachment, send } = await attached();
    for (const type of ['mouseMoved', 'mouseWheel', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'right' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp' });
    await send('Page.reload', {});
    expect(own.claim(7, 'click', c.t) || own.claim(7, 'type', c.t)).toBe(false);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left' });
    expect(own.claim(7, 'click', c.t)).toBe(true);
    expect(own.claim(7, 'type', c.t)).toBe(false);
    await attachment.page.keyDown('a' as never);
    expect(own.claim(7, 'type', c.t)).toBe(true);
    // All of it went out, and the rest of the attachment still works.
    expect((attachment as unknown as Connection).log()).toEqual(connection.log());
    expect(connection.log()).toHaveLength(8);
  });

  it('closes the moment when the send fails, and passes the failure on', async () => {
    const { c, own, connection, send } = await attached();
    connection.fail = true;
    await expect(send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left' })).rejects.toThrow(
      'detached',
    );
    expect(own.claim(7, 'click', c.t + LATE_MS + 1)).toBe(false);
  });
});

describe('PersonWatch', () => {
  function setup(inject: () => Promise<unknown> = async () => undefined) {
    const c = clock();
    const own = new OwnInput(c.now);
    const injected: Array<[number, boolean, string?]> = [];
    const used: Array<[number, PersonHow]> = [];
    const watch = new PersonWatch(
      {
        inject: (tabId, on, documentId) => {
          injected.push(documentId ? [tabId, on, documentId] : [tabId, on]);
          return inject();
        },
        used: (tabId, how) => used.push([tabId, how]),
      },
      own,
    );
    return { c, own, watch, injected, used };
  }

  it('listens once per tab, again in each new document, and no more after the run', async () => {
    const { watch, injected } = setup();
    await watch.watch(1);
    await watch.watch(1);
    watch.committed(1, 'doc-2');
    watch.committed(2, 'doc-9');
    watch.unwatch(1);
    watch.unwatch(1);
    watch.committed(1, 'doc-3');
    expect(injected).toEqual([
      [1, true],
      [1, true, 'doc-2'],
      [1, false],
    ]);
  });

  it('passes on the person’s click and drops Bash AI’s own', async () => {
    const { c, own, watch, used } = setup();
    await watch.watch(1);
    own.begin(1, 'click')();
    watch.heard(1, 'click', c.t + 10);
    expect(used).toEqual([]);
    watch.heard(1, 'click', c.t + LATE_MS + 100);
    expect(used).toEqual([[1, 'click']]);
  });

  it('passes on the person’s click made right after Bash AI’s own', async () => {
    const { c, own, watch, used } = setup();
    await watch.watch(1);
    own.begin(1, 'click')();
    watch.heard(1, 'click', c.t + 2);
    watch.heard(1, 'click', c.t + 60);
    expect(used).toEqual([[1, 'click']]);
  });

  it('takes away a listener nobody asked for, and says nothing', async () => {
    const { c, watch, used, injected } = setup();
    watch.heard(4, 'click', c.t);
    expect(used).toEqual([]);
    expect(injected).toEqual([[4, false]]);
  });

  it('does not hold up the action for a page that cannot be listened to, or is slow', async () => {
    const refused = setup(async () => Promise.reject(new Error('Cannot access a chrome:// URL')));
    await expect(refused.watch.watch(1)).resolves.toBeUndefined();
    vi.useFakeTimers();
    const slow = setup(() => new Promise(() => undefined));
    let ready = false;
    void slow.watch.watch(1).then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(WATCH_WAIT_MS - 1);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ready).toBe(true);
  });
});
