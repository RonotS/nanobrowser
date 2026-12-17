// The worker is kept while something works in it, and only then. That it outlives a silence of minutes is checked in
// real Chrome (src/background/checks/long-answer.ts, `long-quiet`).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AWAKE_EVERY_MS, StayAwake } from '../stay-awake';

const getPlatformInfo = vi.fn(async () => ({}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('chrome', { runtime: { getPlatformInfo } });
  getPlatformInfo.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('staying awake', () => {
  it('calls Chrome well within its 30 seconds until the job ends, also when it fails', async () => {
    expect(AWAKE_EVERY_MS).toBeLessThan(30_000);
    for (const end of ['resolve', 'reject'] as const) {
      getPlatformInfo.mockClear();
      const job = Promise.withResolvers<void>();
      new StayAwake().keep(job.promise);
      await vi.advanceTimersByTimeAsync(AWAKE_EVERY_MS * 3);
      expect(getPlatformInfo).toHaveBeenCalledTimes(3);
      job[end]();
      await vi.advanceTimersByTimeAsync(AWAKE_EVERY_MS * 3);
      expect(getPlatformInfo).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('lets the worker stop while the run waits for the person, and goes on after', async () => {
    let status = 'running';
    const awake = new StayAwake();
    awake.keep(new Promise(() => undefined), () => status === 'running');
    await vi.advanceTimersByTimeAsync(AWAKE_EVERY_MS);
    status = 'waiting';
    await vi.advanceTimersByTimeAsync(AWAKE_EVERY_MS * 5);
    expect(getPlatformInfo).toHaveBeenCalledTimes(1);
    status = 'running';
    await vi.advanceTimersByTimeAsync(AWAKE_EVERY_MS);
    expect(getPlatformInfo).toHaveBeenCalledTimes(2);
  });

  it('stays for the job still going when another ends', async () => {
    const awake = new StayAwake();
    awake.keep(Promise.resolve());
    awake.keep(new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(AWAKE_EVERY_MS * 2);
    expect(getPlatformInfo).toHaveBeenCalledTimes(2);
  });
});
