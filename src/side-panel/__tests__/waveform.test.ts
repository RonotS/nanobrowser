import { describe, expect, it } from 'vitest';
import { barHeight, waveTarget } from '../Waveform';

describe('the voice wave', () => {
  it('follows the sound while listening and speaking, and stays low otherwise', () => {
    expect(waveTarget('listening', 0.5, 0)).toBeCloseTo(0.65);
    expect(waveTarget('listening', 0, 0)).toBe(0.1);
    expect(waveTarget('speaking', 1, 0)).toBe(1);
    // Idle breathes softly, whatever the sound.
    expect(waveTarget('idle', 1, 0)).toBeCloseTo(0.13);
    expect(waveTarget('idle', 1, Math.PI / 2.8)).toBeCloseTo(0.18);
    expect(waveTarget('thinking', 0, 0)).toBe(0.3);
  });

  it('is tallest in the middle, and the thinking glow travels across', () => {
    const n = 41;
    const still = (i: number) => barHeight(i, n, 1, 'speaking', 0, true);
    expect(still(20)).toBeGreaterThan(still(0));
    const peak = (t: number) => {
      const heights = Array.from({ length: n }, (_, i) => barHeight(i, n, 1, 'thinking', t, false));
      return heights.indexOf(Math.max(...heights));
    };
    expect(peak(0)).not.toBe(peak(1));
  });

  it('never draws a bar of nothing', () => {
    expect(barHeight(0, 40, 0, 'idle', 0, true)).toBeGreaterThan(0);
  });
});

describe('smooth streaming', () => {
  it('reveals at a steady pace, faster with a backlog, and never past what arrived', async () => {
    const { nextShown, revealRate } = await import('../SmoothText');
    expect(revealRate(10)).toBe(90);
    expect(revealRate(1000)).toBe(3500);
    // 16 ms at 90 characters a second is about 1.4 characters.
    expect(nextShown(0, 10, 16)).toBeCloseTo(1.44);
    // A big backlog clears within about a third of a second.
    let shown = 0;
    for (let i = 0; i < 20; i++) shown = nextShown(shown, 1000, 16);
    expect(shown).toBeGreaterThan(600);
    expect(nextShown(990, 1000, 1000)).toBe(1000);
    expect(nextShown(1000, 1000, 16)).toBe(1000);
  });

  it('reveals a long answer that arrived whole in under two seconds, and lands exactly on its end', async () => {
    const { nextShown } = await import('../SmoothText');
    const frames = (total: number) => {
      let shown = 0;
      let n = 0;
      // The frame loop stops when this is false.
      while (shown < total) {
        shown = nextShown(shown, total, 1000 / 60);
        n++;
      }
      expect(shown).toBe(total);
      return n;
    };
    expect(frames(2000) / 60).toBeLessThan(2);
    expect(frames(20_000) / 60).toBeLessThan(2.5);
    // A short line still reads as typed, not as a flash.
    expect(frames(40) / 60).toBeGreaterThan(0.3);
  });

  it('never cuts an emoji in half', async () => {
    const { revealCut } = await import('../SmoothText');
    const text = 'Done 🎉 now';
    const at = text.indexOf('🎉');
    expect(revealCut(text, at + 1)).toBe('Done ');
    expect(revealCut(text, at + 2)).toBe('Done 🎉');
    expect(revealCut(text, 99)).toBe(text);
  });

  it('shows a web address whole as soon as it has arrived', async () => {
    const { wholeAddress } = await import('../SmoothText');
    const text = 'The page: https://a.example/p/page-1 and more.\nhttps://b.example';
    const cut = (n: number) => wholeAddress(text.slice(0, n), text);
    expect(cut(8)).toBe('The page');
    expect(cut(14)).toBe('The page: http');
    expect(cut(20)).toBe('The page: https://a.example/p/page-1');
    expect(cut(40)).toBe(text.slice(0, 40));
    expect(cut(text.length - 3)).toBe(text);
    expect(wholeAddress('[docs](https://a.ex', '[docs](https://a.example/x) now')).toBe('[docs](https://a.example/x)');
  });
});
