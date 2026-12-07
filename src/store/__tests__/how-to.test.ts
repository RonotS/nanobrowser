// How To video cards (src/store/how-to.ts): only Command Center's own links are kept, and a card knows when its signed
// links have run out.
import { describe, expect, it } from 'vitest';
import { howToCards, linkExpiry, linksStale, MAX_HOW_TO_CARDS } from '../how-to';

const CC = 'https://cc.example';
const EXP = 1_796_677_200;
const video = (over: Record<string, unknown> = {}) => ({
  id: 'churn-risk',
  title: 'How the Churn Risk Detector works',
  length: '2 min 34 s',
  aspect: '16 / 9',
  page: { name: 'Churn Risk Detector', url: `${CC}/clients?tab=churn-risk`, menu: 'Clients → Churn Risk Detector' },
  pages: ['Churn Risk Detector'],
  play: `${CC}/api/ai-browser/tutorials/churn-risk/video?exp=${EXP}&sig=${'a'.repeat(64)}`,
  poster: `${CC}/api/ai-browser/tutorials/churn-risk/poster?exp=${EXP}&sig=${'b'.repeat(64)}`,
  ...over,
});

describe('How To video cards', () => {
  it("keeps a video's title, length, shape, page and links", () => {
    expect(howToCards({ sure: true, videos: [video()] }, `${CC}/`)).toEqual([
      {
        videoId: 'churn-risk',
        title: 'How the Churn Risk Detector works',
        length: '2 min 34 s',
        aspect: '16 / 9',
        page: { name: 'Churn Risk Detector', url: `${CC}/clients?tab=churn-risk` },
        play: video().play,
        poster: video().poster,
      },
    ]);
  });

  it("drops any link that is not Command Center's own, and a video with no id or title", () => {
    const [card] = howToCards(
      {
        videos: [
          video({
            play: 'https://evil.example/x.mp4',
            poster: 'javascript:alert(1)',
            page: { name: 'X', url: 'http://cc.example/x' },
          }),
        ],
      },
      CC,
    );
    expect(card).toMatchObject({ play: null, poster: null, page: { name: 'X', url: '' } });
    expect(howToCards({ videos: [video({ id: '../x' }), video({ title: '' }), null, 'x'] }, CC)).toEqual([]);
  });

  it('takes a plain shape only, and at most a few cards', () => {
    expect(howToCards({ videos: [video({ aspect: 'calc(1px)' })] }, CC)[0].aspect).toBe('16 / 9');
    expect(howToCards({ videos: [video({ aspect: '16 / 10' })] }, CC)[0].aspect).toBe('16 / 10');
    expect(howToCards({ videos: Array.from({ length: 6 }, () => video()) }, CC)).toHaveLength(MAX_HOW_TO_CARDS);
  });

  it('makes no card from an answer with no videos, or with a bad Command Center address', () => {
    expect(howToCards({ sure: false, videos: [] }, CC)).toEqual([]);
    expect(howToCards(undefined, CC)).toEqual([]);
    expect(howToCards({ videos: [video()] }, 'not a url')).toEqual([]);
  });

  it('renews links with less than five minutes left, or none', () => {
    expect(linkExpiry(video().play as string)).toBe(EXP);
    expect(linksStale({ play: video().play as string }, EXP * 1000 - 3_600_000)).toBe(false);
    expect(linksStale({ play: video().play as string }, EXP * 1000 - 60_000)).toBe(true);
    expect(linksStale({ play: null })).toBe(true);
  });
});
