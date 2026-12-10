// How loud the voice plays on a call (voice-playback.ts), sampled every 100 ms as the call does.
import { describe, expect, it } from 'vitest';
import { DUCK_AFTER_MS, HOLD_QUIET_MS, MAX_TOLD_HOLD_MS, Playback, UNHEARD_RESTORE_MS } from '../voice-playback';
import type { PlaybackLevel } from '../voice-playback';

/** A call: `run` samples the microphone and the voice for a while, and answers the levels it played at. */
function call() {
  const p = new Playback();
  let t = 0;
  const run = (ms: number, talking: boolean, sounding: boolean): PlaybackLevel[] => {
    const levels: PlaybackLevel[] = [];
    for (let i = 0; i < ms; i += 100) levels.push(p.sample((t += 100), talking, sounding));
    return levels;
  };
  return { p, run, now: () => t };
}

describe('talking over the voice', () => {
  it('turns it down after a moment of talking over it, not for talking while it is quiet', () => {
    const c = call();
    c.run(2_000, false, true);
    expect(c.run(DUCK_AFTER_MS - 100, true, true).at(-1)).toBe('full');
    expect(c.run(100, true, true).at(-1)).toBe('duck');
    const q = call();
    q.run(2_000, false, false);
    expect(q.run(2_000, true, false).at(-1)).toBe('full');
  });

  it('takes talking that starts in a pause between its sentences for talking over it', () => {
    const c = call();
    c.run(2_000, false, true);
    c.run(500, false, false);
    c.run(100, true, false);
    expect(c.run(300, true, true).at(-1)).toBe('duck');
  });

  it('turns it back up once the person stopped and their words came in a moment ago ("uh huh")', () => {
    const c = call();
    c.run(1_000, false, true);
    c.run(600, true, true);
    c.run(1_000, false, true);
    c.p.words(c.now());
    expect(c.run(1_900, false, true).at(-1)).toBe('duck');
    expect(c.run(200, false, true).at(-1)).toBe('full');
  });

  it('waits longer for words that never come, and stops turning it down for noise that keeps coming back', () => {
    const c = call();
    c.run(1_000, false, true);
    for (let i = 0; i < 3; i++) {
      // Each one a little longer: the wait grows after each turn-down that came to nothing.
      c.run(DUCK_AFTER_MS * (i + 1), true, true);
      expect(c.p.level).toBe('duck');
      expect(c.run(UNHEARD_RESTORE_MS - 100, false, true).at(-1)).toBe('duck');
      expect(c.run(100, false, true).at(-1)).toBe('full');
    }
    expect(c.run(3_000, true, true).at(-1)).toBe('full');
  });
});

describe('stopping the voice', () => {
  it('after a talk-over: off at once, and on again once the voice has been quiet a moment', () => {
    const c = call();
    c.run(1_000, false, true);
    c.p.hold(c.now(), 'quiet');
    expect(c.p.level).toBe('off');
    // GPT-Live goes on a little, with pauses between sentences: still off.
    expect(c.run(1_500, false, true).every(l => l === 'off')).toBe(true);
    expect(c.run(HOLD_QUIET_MS - 100, false, false).at(-1)).toBe('off');
    expect(c.run(100, false, false).at(-1)).toBe('full');
  });

  it('after "stop": off until the panel gives it something to say, even when it is quiet', () => {
    const c = call();
    c.run(1_000, false, true);
    c.p.hold(c.now(), 'told');
    c.run(1_000, false, true);
    expect(c.run(5_000, false, false).at(-1)).toBe('off');
    c.p.sayingNew(c.now());
    expect(c.p.level).toBe('full');
  });

  it('after "stop", something new given while it still talks is heard once it goes quiet', () => {
    const c = call();
    c.run(1_000, false, true);
    c.p.hold(c.now(), 'told');
    c.run(200, false, true);
    c.p.sayingNew(c.now());
    expect(c.p.level).toBe('off');
    expect(c.run(HOLD_QUIET_MS, false, false).at(-1)).toBe('full');
  });

  it('does not take talking while the voice is off and quiet for talking over it', () => {
    const c = call();
    c.run(1_000, false, true);
    c.p.hold(c.now(), 'told');
    c.run(2_000, false, false);
    expect(c.run(1_000, true, false).at(-1)).toBe('full');
    // Its answer starts while the person is still finishing: not turned down for that.
    expect(c.run(1_000, true, true).at(-1)).toBe('full');
  });

  it('after "stop", the person talking again lets its answer to them be heard', () => {
    const c = call();
    c.run(1_000, false, true);
    c.p.hold(c.now(), 'told');
    c.run(1_000, false, false);
    c.run(1_000, true, false);
    expect(c.run(HOLD_QUIET_MS, false, false).at(-1)).toBe('full');
  });

  it('never stays off for good', () => {
    const c = call();
    c.p.hold(c.now(), 'told');
    expect(c.run(MAX_TOLD_HOLD_MS - 1_000, false, false).at(-1)).toBe('off');
    expect(c.run(2_000, false, false).at(-1)).toBe('full');
  });
});
