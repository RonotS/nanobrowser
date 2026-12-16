import { describe, expect, it } from 'vitest';
import { instantCommand, REPEAT_MS } from '../instant-command';
import type { InstantCommand, LastInstant } from '../instant-command';

const down = { kind: 'scroll', direction: 'down', pages: 0.8 } as const;
const up = { kind: 'scroll', direction: 'up', pages: 0.8 } as const;

describe('instantCommand', () => {
  it.each<[string, InstantCommand]>([
    ['scroll down', down],
    ['Scroll down.', down],
    ['Okay, Bash AI, can you please scroll down for me?', down],
    ['Can you scroll down?', down],
    ['scroll', down],
    ['keep scrolling', down],
    ['page down', down],
    ['scroll down the page', down],
    ['Scroll down on this page, please.', down],
    ['scroll down again', down],
    ['scroll down more', down],
    ['Scroll back up.', up],
    ['scroll down a bit', { ...down, pages: 0.35 }],
    ['scroll up just a little', { ...up, pages: 0.35 }],
    ['scroll down a little bit more', { ...down, pages: 0.35 }],
    ['scroll down half a page', { ...down, pages: 0.5 }],
    ['scroll down a lot', { ...down, pages: 2.5 }],
    ['scroll down two pages', { ...down, pages: 1.8 }],
    ['scroll down 3 times', { ...down, pages: 3 * 0.8 }],
    ['scroll down 99 pages', { ...down, pages: 10 }],
    ['scroll to the bottom', { kind: 'scroll-to', to: 'bottom' }],
    ['Scroll all the way down.', { kind: 'scroll-to', to: 'bottom' }],
    ['scroll down to the bottom of the page', { kind: 'scroll-to', to: 'bottom' }],
    ['scroll to the end of this page', { kind: 'scroll-to', to: 'bottom' }],
    ['go to the top', { kind: 'scroll-to', to: 'top' }],
    ['scroll up to the top', { kind: 'scroll-to', to: 'top' }],
    ['Back to the top', { kind: 'scroll-to', to: 'top' }],
    ['go back', { kind: 'back' }],
    ['Go back, please.', { kind: 'back' }],
    ['go back to the previous page', { kind: 'back' }],
    ['go forward one page', { kind: 'forward' }],
    ['reload', { kind: 'reload' }],
    ['Refresh the page', { kind: 'reload' }],
    ['next tab', { kind: 'tab', step: 1 }],
    ['Switch to the next tab.', { kind: 'tab', step: 1 }],
    ['go to the previous tab', { kind: 'tab', step: -1 }],
    ['open a new tab', { kind: 'new-tab' }],
    ['zoom in', { kind: 'zoom', step: 1 }],
    ['zoom out a bit', { kind: 'zoom', step: -1 }],
    ['reset the zoom', { kind: 'zoom', step: 0 }],
  ])('%s', (text, command) => {
    expect(instantCommand(text)).toEqual(command);
  });

  // Each of these asks for something else as well, or for something else: the main agent's, as before.
  it.each([
    '',
    'scroll down and read me the last row',
    'scroll down to the leads table',
    'scroll down until you see Harbor Tile',
    'scroll the list on the left',
    'scroll up to the bottom',
    "don't scroll down",
    'can you not scroll down',
    'why did you scroll down',
    'I scrolled down',
    'go back to the campaigns page',
    'go back and fix the second one',
    'go back to what you were doing',
    'back up the sheet',
    'next page',
    'previous page',
    'refresh it',
    'refresh the numbers',
    'refresh the brief for Harbor Tile',
    'last tab',
    'close this tab',
    'close the next tab',
    'open the ClickUp tab',
    'open a new tab with Harbor Tile',
    'open https://example.com',
    'zoom',
    'join the Zoom',
    'go down the list and call each lead',
    'go up in budget',
    'stop',
    'again',
    'more',
    'up',
    'scroll down 0 pages',
    // Answers to what the agent may have asked.
    'go down',
    'go up',
    'go down a bit',
    'go forward',
    'back',
    'refresh',
    'new tab',
    'a new tab',
    'scroll down. What does it say?',
    'baja un poco',
    '"scroll down"',
  ])('leaves "%s" to the main agent', text => {
    expect(instantCommand(text)).toBeNull();
  });

  describe('right after one', () => {
    const after = (command: InstantCommand, ms = 3_000): [LastInstant, number] => [{ command, at: 1_000 }, 1_000 + ms];

    it('"again" does the same', () => {
      expect(instantCommand('Again.', ...after({ ...down, pages: 0.35 }))).toEqual({ ...down, pages: 0.35 });
      expect(instantCommand('one more time', ...after({ kind: 'tab', step: 1 }))).toEqual({ kind: 'tab', step: 1 });
      expect(instantCommand('again', ...after({ kind: 'back' }))).toEqual({ kind: 'back' });
    });

    it('"more" goes on the same way, "a bit more" a little', () => {
      expect(instantCommand('more', ...after(up))).toEqual(up);
      expect(instantCommand('keep going', ...after({ ...down, pages: 0.35 }))).toEqual(down);
      expect(instantCommand('a little more', ...after(down))).toEqual({ ...down, pages: 0.35 });
      expect(instantCommand('a bit more', ...after({ kind: 'zoom', step: 1 }))).toEqual({ kind: 'zoom', step: 1 });
    });

    it('"back up" turns around', () => {
      expect(instantCommand('back up', ...after(down))).toEqual(up);
      expect(instantCommand('go back up a little', ...after(down))).toEqual({ ...up, pages: 0.35 });
      expect(instantCommand('down', ...after({ kind: 'scroll-to', to: 'top' }))).toEqual(down);
    });

    it('but not after a page was changed, at the end of it, or a while later', () => {
      expect(instantCommand('more', ...after({ kind: 'back' }))).toBeNull();
      expect(instantCommand('again', ...after({ kind: 'scroll-to', to: 'bottom' }))).toBeNull();
      expect(instantCommand('again', ...after({ kind: 'new-tab' }))).toBeNull();
      expect(instantCommand('again', ...after(down, REPEAT_MS))).toBeNull();
      expect(instantCommand('go down', ...after(down, REPEAT_MS))).toBeNull();
      expect(instantCommand('go down', ...after({ kind: 'reload' }))).toBeNull();
      expect(instantCommand('back up the sheet', ...after(down))).toBeNull();
    });
  });
});
