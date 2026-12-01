// The Videos side view: its helpers, and what it shows. Text from Command Center and the render machine is plain text,
// and only https links are played or opened.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { askedLabel, hasUnfinished, playableFiles, safeVideoUrl, sizeLabel } from '../side-view';
import { Videos } from '../SideView';
import { PanelRail } from '../PanelRail';
import type { PanelVideoJob, PanelVideos } from '@src/store/command-center';

const job = (over: Partial<PanelVideoJob> = {}): PanelVideoJob => ({
  id: 'j1',
  client: 'Lux Design Builds',
  by: 'Johana',
  mine: true,
  source: { kind: 'script', ref: 'Your kitchen, done in 10 days.' },
  style: 'karaoke',
  voice: 'Rachel',
  sizes: ['9x16', '1x1'],
  status: 'done',
  files: [
    { size: '9x16', url: 'https://cdn.example.com/a.mp4' },
    { size: '1x1', url: 'https://cdn.example.com/b.mp4' },
  ],
  error: null,
  review: 'none',
  createdAt: '2026-12-01T15:00:00.000Z',
  updatedAt: '2026-12-01T15:05:00.000Z',
  ...over,
});

const data = (jobs: PanelVideoJob[], canReview = false): PanelVideos => ({
  jobs,
  canReview,
  voicesReady: true,
  connected: true,
  quota: { limit: 10, used: 1 },
  url: 'https://cc.example/b2c/creatives/lab',
});

const render = (d: PanelVideos, query = '') =>
  renderToStaticMarkup(<Videos data={d} query={query} onChanged={() => undefined} />);

describe('the Videos view helpers', () => {
  it('reads again only while a video is queued or rendering', () => {
    expect(hasUnfinished([job({ status: 'queued' })])).toBe(true);
    expect(hasUnfinished([job({ status: 'rendering' }), job({ status: 'done' })])).toBe(true);
    expect(hasUnfinished([job({ status: 'done' }), job({ status: 'failed' })])).toBe(false);
    expect(hasUnfinished([])).toBe(false);
  });

  it('plays and opens https links only', () => {
    expect(safeVideoUrl('https://cdn.example.com/a.mp4')).toBe('https://cdn.example.com/a.mp4');
    expect(safeVideoUrl('http://cdn.example.com/a.mp4')).toBeNull();
    expect(safeVideoUrl('javascript:alert(1)')).toBeNull();
    expect(safeVideoUrl('https://user:pw@cdn.example.com/a.mp4')).toBeNull();
    expect(safeVideoUrl(42)).toBeNull();
    expect(playableFiles(job({ files: [{ size: '9x16', url: 'file:///etc/passwd' }] }))).toEqual([]);
    expect(playableFiles(job({ status: 'rendering' }))).toEqual([]);
  });

  it('writes sizes as ratios and the time asked as a time today, else a date', () => {
    expect(sizeLabel('9x16')).toBe('9:16');
    expect(sizeLabel('odd')).toBe('odd');
    const now = new Date('2026-12-01T20:00:00.000Z');
    expect(askedLabel('2026-11-20T15:00:00.000Z', now)).toBe('Nov 20');
    expect(askedLabel(now.toISOString(), now)).toMatch(/\d{1,2}:\d{2}\s?[AP]M/);
  });
});

describe('the Videos view', () => {
  it('shows a finished video inline with a link per size, and its status', () => {
    const html = render(data([job()]));
    expect(html).toContain('src="https://cdn.example.com/a.mp4"');
    expect(html).toMatch(/<video[^>]*controls/);
    expect(html).toContain('data-video-file="9x16"');
    expect(html).toContain('data-video-file="1x1"');
    expect(html).toContain('Open 9:16');
    expect(html).toContain('>Done<');
    expect(html).toContain('karaoke · Rachel · 9:16 1:1');
  });

  it('shows the render machine’s words as text, and no player for a video that is not done', () => {
    const html = render(
      data([job({ status: 'failed', files: [], error: '<img src=x onerror=alert(1)> ffmpeg failed' })]),
    );
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; ffmpeg failed');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<video');
    expect(render(data([job({ status: 'rendering', files: [] })]))).toContain('>Rendering<');
  });

  it("plays a Drive file through Command Center's signed link, and opens the Drive link itself", () => {
    const drive = 'https://drive.google.com/file/d/1c-VEu19eJtzgbgtgtAaJcHYtzx2m1bpp/preview';
    const play = 'https://cc.example/api/video-file/j1/9x16?exp=1764590400&sig=ab';
    const html = render(data([job({ files: [{ size: '9x16', url: drive, play }] })]));
    expect(html).toContain(`src="${play.replace(/&/g, '&amp;')}"`);
    expect(html).not.toContain(`src="${drive}"`);
    expect(html).toContain('data-video-file="9x16"');
    expect(playableFiles(job({ files: [{ size: '9x16', url: drive, play }] }))).toEqual([
      { size: '9x16', url: drive, play },
    ]);
    // No play link (Command Center could not sign one): no player, the file is still linked.
    const unsigned = render(data([job({ files: [{ size: '9x16', url: drive, play: null }] })]));
    expect(unsigned).not.toContain('<video');
    expect(unsigned).toContain('data-video-file="9x16"');
    // A play link that is not https is never played.
    expect(
      playableFiles(job({ files: [{ size: '9x16', url: drive, play: 'javascript:alert(1)' }] }))[0].play,
    ).toBeNull();
    // An older Command Center sends no play link: the url plays, as before.
    expect(playableFiles(job())[0].play).toBe('https://cdn.example.com/a.mp4');
  });

  it('never plays a link that is not https', () => {
    const html = render(data([job({ files: [{ size: '9x16', url: 'http://cdn.example.com/a.mp4' }] })]));
    expect(html).not.toContain('<video');
    expect(html).not.toContain('data-video-file');
  });

  it('gives a manager Approve and Needs changes on a finished video, and nobody else', () => {
    expect(render(data([job()]))).not.toContain('data-video-approve');
    const html = render(data([job({ review: 'approved', mine: false })], true));
    expect(html).toContain('data-video-approve');
    expect(html).toContain('data-video-changes');
    // Someone else's video says whose it is.
    expect(html).toContain('· Johana');
    expect(html).toContain('>Approved<');
    expect(render(data([job({ status: 'queued', files: [] })], true))).not.toContain('data-video-approve');
  });

  it('filters by words, and says when there is nothing', () => {
    expect(render(data([job()]), 'remodel')).toContain('Nothing matches.');
    expect(render(data([]))).toContain('Nothing here.');
    expect(render(data([job()]), 'lux karaoke')).toContain('Lux Design Builds');
  });
});

describe('the rail', () => {
  const rail = (current: 'chat' | 'videos', fresh: Array<'videos'>) =>
    renderToStaticMarkup(
      <PanelRail views={['tasks', 'videos']} current={current} onPick={() => undefined} fresh={fresh} />,
    );

  it('puts a dot on the Videos icon after an ad video was asked for, until the view is open', () => {
    expect(rail('chat', ['videos'])).toContain('data-fresh="videos"');
    expect(rail('videos', ['videos'])).not.toContain('data-fresh');
    expect(rail('chat', [])).not.toContain('data-fresh');
    expect(rail('chat', [])).toContain('aria-label="Ad videos"');
  });
});
