// The Videos side view: its helpers, and what it shows. Text from Command Center and the render machine is plain text,
// and only https links are played or opened.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  askedLabel,
  hasUnfinished,
  playableFiles,
  revisionDetails,
  revisionSeed,
  revisionTopic,
  safeVideoUrl,
  sameVideo,
  sizeLabel,
  videoSections,
} from '../side-view';
import { VideoThumb, Videos, stillOf } from '../SideView';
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
  // Command Center marks a video changed in the last day as new: these show in the open "What's new" section.
  isNew: true,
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
  it('shows a finished video as a small picture with a link per size and its status, the player closed', () => {
    const html = render(data([job()]));
    expect(html).toContain('src="https://cdn.example.com/a.mp4#t=0.5"');
    expect(html).toContain('data-video-thumb');
    expect(html).toContain('aria-label="Play"');
    // The full player opens only when the picture is pressed, so many cards fit at once.
    expect(html).not.toMatch(/<video[^>]*controls/);
    expect(html).not.toContain('data-video-player');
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
    expect(html).toContain(`src="${play.replace(/&/g, '&amp;')}#t=0.5"`);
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

  it('pictures a video by its first frame, and the picture opens and closes the player', () => {
    const toggle = () => undefined;
    const closed = renderToStaticMarkup(
      <VideoThumb src="https://cdn.example.com/a.mp4" open={false} onToggle={toggle} />,
    );
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-label="Play"/);
    expect(closed).toMatch(/<video[^>]*src="https:\/\/cdn.example.com\/a.mp4#t=0.5"/);
    expect(closed).toMatch(/<video[^>]*muted/);
    expect(closed).not.toMatch(/<video[^>]*controls/);
    const opened = renderToStaticMarkup(<VideoThumb src="https://cdn.example.com/a.mp4" open onToggle={toggle} />);
    expect(opened).toMatch(/aria-expanded="true"[^>]*aria-label="Close player"/);
    // Half a second in (ads often open on black); the signed link's query is kept, and #t never reaches the server.
    expect(stillOf('https://cc.example/api/video-file/j1/9x16?exp=1&sig=ab')).toBe(
      'https://cc.example/api/video-file/j1/9x16?exp=1&sig=ab#t=0.5',
    );
    // Nothing to watch yet: an empty frame, pulsing while the video is made, and no button.
    const making = renderToStaticMarkup(<VideoThumb src={null} open={false} onToggle={toggle} working />);
    expect(making).toContain('data-video-thumb="empty"');
    expect(making).toContain('animate-pulse');
    expect(making).not.toContain('<button');
    expect(making).not.toContain('<video');
    expect(renderToStaticMarkup(<VideoThumb src={null} open={false} onToggle={toggle} />)).not.toContain(
      'animate-pulse',
    );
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

describe('sections, folders and revisions', () => {
  const two = [
    job({
      id: 'a',
      clientId: 'c1',
      client: 'BathPlanet',
      isNew: true,
      unreviewed: true,
      review: 'none',
      updatedAt: '2026-12-01T16:00:00.000Z',
    }),
    job({ id: 'b', clientId: 'c2', client: 'Granite', isNew: false, unreviewed: false, review: 'approved' }),
    job({ id: 'c', clientId: 'c2', client: 'Granite', isNew: false, unreviewed: true, review: 'none', status: 'done' }),
  ];

  it("cuts the videos into what's new, unreviewed and a folder per client, latest activity first", () => {
    const s = videoSections(two);
    expect(s.fresh.map(j => j.id)).toEqual(['a']);
    expect(s.unreviewed.map(j => j.id)).toEqual(['a', 'c']);
    expect(s.clients.map(c => [c.name, c.jobs.length, c.unreviewed, c.inProgress])).toEqual([
      ['BathPlanet', 1, 1, 0],
      ['Granite', 2, 1, 0],
    ]);
    // An older Command Center sends no flags: unfinished is new, finished and unreviewed is unreviewed.
    const old = videoSections([
      job({ isNew: undefined, status: 'rendering', files: [] }),
      job({ id: 'd', isNew: undefined, review: 'none' }),
    ]);
    expect(old.fresh.map(j => j.status)).toEqual(['rendering']);
    expect(old.unreviewed.map(j => j.id)).toEqual(['d']);
  });

  it('shows the open sections with their counts, and client folders closed', () => {
    const html = render(data(two, true));
    expect(html).toContain('data-video-section="new"');
    expect(html).toMatch(/What&#x27;s new<\/span><span[^>]*>1 video</);
    expect(html).toMatch(/Unreviewed<\/span><span[^>]*>2 videos</);
    expect(html).toMatch(/Granite<\/span><span[^>]*>2 videos · 1 unreviewed</);
    // Folders are closed: Granite's approved video ("b") is in no open section.
    expect(html).not.toContain('data-video="b"');
  });

  it('offers Request changes to whoever may revise, and the old Needs changes label to an older Command Center', () => {
    // Rendered without a chat to open (onRevise): the quick form is how changes are asked for.
    const revisable = render(data([job({ canRevise: true, review: 'none', unreviewed: true })], true));
    expect(revisable).toContain('data-video-quick-change');
    expect(revisable).not.toContain('data-video-changes');
    const notMine = render(data([job({ canRevise: false, mine: false })], false));
    expect(notMine).not.toContain('data-video-quick-change');
    expect(notMine).not.toContain('data-video-request-changes');
    const older = render(data([job({ canRevise: undefined, review: 'none' })], true));
    expect(older).toContain('data-video-changes');
    expect(older).not.toContain('data-video-quick-change');
  });

  it('shows the version and a Revisions button on a revised video', () => {
    const versions = [
      {
        id: 'j1',
        version: 1,
        status: 'done' as const,
        review: 'needs_changes' as const,
        note: null,
        changes: null,
        by: 'Johana',
        createdAt: '2026-12-01T15:00:00.000Z',
        files: [],
        error: null,
      },
      {
        id: 'j2',
        version: 2,
        status: 'done' as const,
        review: 'none' as const,
        note: 'Captions are too small',
        changes: { style: { from: 'pop', to: 'karaoke' } },
        by: 'Bashir',
        createdAt: '2026-12-01T15:30:00.000Z',
        files: [],
        error: null,
      },
    ];
    const html = render(data([job({ id: 'j2', rootId: 'j1', version: 2, versions })], true));
    expect(html).toContain('>v2<');
    expect(html).toContain('data-video-revisions');
    expect(html).toContain('Revisions (1)');
  });

  it('matches a revised video to the one it replaces by the first version', () => {
    expect(sameVideo(job({ id: 'j2', rootId: 'j1' }), job({ id: 'j1', rootId: 'j1' }))).toBe(true);
    expect(sameVideo(job({ id: 'j2', rootId: 'j1' }), job({ id: 'j9' }))).toBe(false);
  });
});

describe('the revision chat', () => {
  const versions = [
    {
      id: 'v1',
      version: 1,
      status: 'done' as const,
      review: 'needs_changes' as const,
      note: null,
      changes: null,
      by: 'Johana',
      createdAt: '2026-12-01T15:00:00.000Z',
      files: [],
      error: null,
    },
    {
      id: 'v2',
      version: 2,
      status: 'done' as const,
      review: 'none' as const,
      note: 'Captions are too small',
      changes: { style: { from: 'pop', to: 'karaoke' } },
      by: 'Bashir',
      createdAt: '2026-12-01T15:30:00.000Z',
      files: [],
      error: null,
    },
  ];
  const revised = job({
    id: 'v2',
    rootId: 'v1',
    version: 2,
    versions,
    review: 'none',
    source: { kind: 'clickup', ref: '17tu7rphxxf', url: 'https://app.clickup.com/t/17tu7rphxxf' },
    files: [
      {
        size: '9x16',
        url: 'https://drive.google.com/file/d/abc/preview',
        play: 'https://cc.example/api/video-file/v2/9x16?exp=1&sig=ab',
      },
    ],
    style: 'karaoke',
  });

  it('starts from the video: client, version, source, style, voice, sizes, review, link, every version and the job id', () => {
    expect(revisionDetails(revised).split('\n')).toEqual([
      'Ad video: Lux Design Builds · version 2 · done · not reviewed',
      'Source: ClickUp task 17tu7rphxxf (https://app.clickup.com/t/17tu7rphxxf)',
      'Style karaoke · voice Rachel · sizes 9:16, 1:1',
      'Watch it: 9:16: https://cc.example/api/video-file/v2/9x16?exp=1&sig=ab',
      'Job id of the latest version: v2',
      'Versions:',
      '- v1 · first version · done · needs changes',
      '- v2 · asked by Bashir · done · not reviewed · note: "Captions are too small" · Style pop → karaoke',
    ]);
    expect(revisionSeed(revised)).toMatch(/^I want changes on this ad video\.\n\nAd video: Lux Design Builds/);
  });

  it('says why a failed video failed, and that there is nothing to watch', () => {
    const text = revisionDetails(job({ status: 'failed', files: [], error: 'the voiced script runs 8s' }));
    expect(text).toContain('Watch it: no playable file yet');
    expect(text).toContain('Why it failed: the voiced script runs 8s');
    expect(text).toContain('Source: script "Your kitchen, done in 10 days."');
  });

  it("opens the chat for the video, named by client and version, found again by the first version's id", () => {
    expect(revisionTopic(revised)).toEqual({
      kind: 'video-revision',
      jobId: 'v2',
      rootId: 'v1',
      client: 'Lux Design Builds',
      version: 2,
    });
    expect(revisionTopic(job({ rootId: undefined, version: undefined, client: null }))).toEqual({
      kind: 'video-revision',
      jobId: 'j1',
      rootId: 'j1',
      version: 1,
    });
  });

  it('offers Request changes (the chat) and Quick change (the form) when the panel can open a chat', () => {
    const withChat = renderToStaticMarkup(
      <Videos
        data={data([job({ canRevise: true })], true)}
        query=""
        onChanged={() => undefined}
        onRevise={() => undefined}
      />,
    );
    expect(withChat).toContain('data-video-request-changes');
    expect(withChat).toContain('data-video-quick-change');
    expect(withChat).toContain('>Quick change<');
    // Without a chat to open, the form is the only way, under its old name.
    expect(render(data([job({ canRevise: true })], true))).toMatch(/data-video-quick-change[^>]*>Request changes</);
  });
});
