// The How To video card in the chat (Transcript's HowToCard): the still with a play button, the title, the length and
// Open page; nothing plays until it is pressed.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HowToCard } from '../Transcript';
import type { DisplayEntry } from '@src/ui/protocol';

const CC = 'https://cc.example';
const item = (
  over: Partial<Extract<DisplayEntry, { kind: 'how-to' }>> = {},
): Extract<DisplayEntry, { kind: 'how-to' }> => ({
  kind: 'how-to',
  id: 'e1',
  videoId: 'churn-risk',
  title: 'How the Churn Risk Detector works',
  length: '2 min 34 s',
  aspect: '16 / 9',
  page: { name: 'Churn Risk Detector', url: `${CC}/clients?tab=churn-risk` },
  play: `${CC}/api/ai-browser/tutorials/churn-risk/video?exp=4102444800&sig=${'a'.repeat(64)}`,
  poster: `${CC}/api/ai-browser/tutorials/churn-risk/poster?exp=4102444800&sig=${'b'.repeat(64)}`,
  at: '2026-12-07T15:00:00.000Z',
  ...over,
});

describe('the How To video card', () => {
  it('shows the still to press, the title, the length and Open page; the player waits for the press', () => {
    const html = renderToStaticMarkup(<HowToCard item={item()} />);
    expect(html).toContain('data-how-to="churn-risk"');
    expect(html).toContain('How the Churn Risk Detector works');
    expect(html).toContain('2 min 34 s');
    expect(html).toContain(`src="${item().poster!.replace(/&/g, '&amp;')}"`);
    expect(html).toContain('aria-label="Play How the Churn Risk Detector works"');
    expect(html).toContain('aspect-ratio:16 / 9');
    expect(html).toContain('Open page');
    expect(html).not.toContain('<video');
  });

  it('has no Open page without a page address, and no still without a poster', () => {
    const html = renderToStaticMarkup(<HowToCard item={item({ page: { name: 'X', url: '' }, poster: null })} />);
    expect(html).not.toContain('Open page');
    expect(html).not.toContain('<img');
  });
});
