import { describe, expect, it, vi } from 'vitest';
import {
  AD_VIDEO_GUIDE,
  adVideoAgentTools,
  adVideoGuideQuery,
  adVideoPrompt,
  adVideoRequest,
  countWords,
  guideText,
  newAdVideoBatch,
  pathOrCommandIn,
  recentText,
  RENDER_AD_VIDEO,
  REVISE_AD_VIDEO,
  reviseAdVideoRequest,
  runAdVideoGuide,
  runReviseAdVideo,
  runRenderAdVideo,
  scriptProblem,
} from '../ad-video';
import type { AdVideoGuidePorts, RenderAdVideoPorts, ReviseAdVideoPorts } from '../ad-video';
import { kindOf } from '../tools';
import type { AdVideoGuide, AdVideoQueued, PanelVideoJob, VideoOptions } from '@src/store/command-center';

// What Command Center's /api/ai-browser/videos/options answers: the tool's choices come from here, never from the code.
const OPTIONS: VideoOptions = {
  styles: ['bebas', 'pop', 'karaoke'],
  voices: [
    { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel' },
    { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam' },
  ],
  sizes: ['9x16', '4x5', '1x1'],
  defaultSizes: ['9x16'],
  quota: { limit: 10, used: 1 },
  connected: true,
  script: { minWords: 45, maxWords: 160, minSeconds: 15, maxSeconds: 60 },
  maxBatchJobs: 10,
  typicalMinutes: null,
};
/** About 63 words: an ad-length script. */
const SCRIPT =
  "I know, a brand-new shower and we cover half the install? Sounds crazy. Most shower quotes around here come in way higher than they should. Here's where that money goes: the showroom, the vans and the salesperson at your table for three hours. None of that is your shower. Our own installers, no middleman. Tap Learn More and see if your home qualifies.";
const ok = {
  client: 'Lux Design Builds',
  source: { script: SCRIPT },
  style: 'karaoke',
  voice: 'Rachel',
};
const render = (options: VideoOptions = OPTIONS) => adVideoAgentTools(options).find(t => t.name === RENDER_AD_VIDEO)!;
const guideTool = (options: VideoOptions = OPTIONS) => adVideoAgentTools(options).find(t => t.name === AD_VIDEO_GUIDE)!;

describe('render_ad_video', () => {
  it("is offered only when Command Center gives the person choices, and its choices are Command Center's", () => {
    expect(adVideoAgentTools(null)).toEqual([]);
    expect(adVideoAgentTools({ ...OPTIONS, styles: [] })).toEqual([]);
    expect(adVideoAgentTools(OPTIONS).map(t => t.name)).toEqual([AD_VIDEO_GUIDE, RENDER_AD_VIDEO, REVISE_AD_VIDEO]);
    const props = (
      render().parameters as { properties: Record<string, { enum?: string[]; items?: { enum: string[] } }> }
    ).properties;
    expect(props.style.enum).toEqual(['bebas', 'pop', 'karaoke']);
    expect(props.voice.enum).toEqual(['Rachel', 'Adam']);
    expect(props.sizes.items?.enum).toEqual(['9x16', '4x5', '1x1']);
    // Another Command Center, other choices: nothing is written into the extension.
    const other = render({ ...OPTIONS, styles: ['minimal'], voices: [{ id: 'x'.repeat(20), name: 'Nova' }] });
    const otherProps = (other.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(otherProps.style.enum).toEqual(['minimal']);
    expect(otherProps.voice.enum).toEqual(['Nova']);
  });

  it('tells the model to read the guide first, to send an approved script by its task id, not to use Grok and not to wait', () => {
    const { description } = render();
    expect(description).toMatch(/do not use generate_video \(Grok\) for ad videos/);
    expect(description).toMatch(/do not wait for it/);
    expect(description).toContain(`Call ${AD_VIDEO_GUIDE} for the client first`);
    expect(description).toMatch(/ClickUp task id of one of the client's approved scripts/);
    expect(description).toContain('about 45 to 160 words (15 to 60 seconds of voice)');
  });

  it('changes Command Center, not a page: a state change, like a Command Center action', () => {
    expect(kindOf(RENDER_AD_VIDEO, {})).toBe('state');
  });

  it('takes ids and choices: sizes default to 9x16, come in the offered order once each, and a voice may be its id', () => {
    expect(adVideoRequest(ok, OPTIONS)).toEqual({ ...ok, sizes: ['9x16'] });
    expect(adVideoRequest({ ...ok, voice: '21m00Tcm4TlvDq8ikWAM', sizes: ['1x1', '9x16'] }, OPTIONS)).toMatchObject({
      voice: '21m00Tcm4TlvDq8ikWAM',
      sizes: ['9x16', '1x1'],
    });
    expect(adVideoRequest({ ...ok, source: { clickup_task_id: '86akbdgx4' } }, OPTIONS)).toMatchObject({
      source: { clickup_task_id: '86akbdgx4' },
    });
  });

  it('refuses paths, links, shell text, unknown fields and anything off the lists', () => {
    const refused = (args: unknown) => typeof adVideoRequest(args, OPTIONS) === 'string';
    expect(refused({ ...ok, output: '/tmp/ad.mp4' })).toBe(true);
    expect(refused({ ...ok, client: '../../etc/passwd' })).toBe(true);
    expect(refused({ ...ok, client: 'Lux; rm -rf ~' })).toBe(true);
    expect(refused({ ...ok, client: '`whoami`' })).toBe(true);
    expect(refused({ ...ok, source: { clickup_task_id: 'https://app.clickup.com/t/86akbdgx4' } })).toBe(true);
    expect(refused({ ...ok, source: { path: '/Users/me/ad.mp4' } })).toBe(true);
    expect(refused({ ...ok, source: { clickup_task_id: '86akbdgx4', script: 'both' } })).toBe(true);
    expect(refused({ ...ok, source: { script: 'x'.repeat(4001) } })).toBe(true);
    expect(refused({ ...ok, style: 'comic' })).toBe(true);
    expect(refused({ ...ok, voice: 'Morgan' })).toBe(true);
    expect(refused({ ...ok, sizes: ['16x9'] })).toBe(true);
    expect(refused({ ...ok, sizes: [] })).toBe(true);
    expect(adVideoRequest({ ...ok, voice: 'Morgan' }, OPTIONS)).toMatch(/approved voices: Rachel, Adam/);
  });

  it('says where a manager adds voices when none are approved', () => {
    expect(adVideoRequest(ok, { ...OPTIONS, voices: [] })).toMatch(/Creative Lab/);
  });
});

describe('the script check, before anything is sent', () => {
  it("uses Command Center's limits and says in plain words what to do", () => {
    expect(countWords(SCRIPT)).toBe(63);
    expect(scriptProblem(SCRIPT, OPTIONS.script)).toBeNull();
    expect(adVideoRequest({ ...ok, source: { script: 'Book your free estimate today.' } }, OPTIONS)).toBe(
      "The script is 5 words, about 2 seconds of voice: too short. An ad video needs about 45 to 160 words (15 to 60 seconds of voice). Use one of the client's approved scripts, or ask the user for a longer one.",
    );
    expect(scriptProblem(`${SCRIPT} `.repeat(3), OPTIONS.script)).toMatch(
      /^The script is 189 words, about 70 seconds of voice: too long\. .* ask the user which part to keep\.$/,
    );
    // Command Center's numbers, not the code's.
    expect(scriptProblem(SCRIPT, { minWords: 70, maxWords: 90, minSeconds: 26, maxSeconds: 33 })).toMatch(
      /^The script is 63 words.*about 70 to 90 words \(26 to 33 seconds of voice\)/,
    );
  });

  it('refuses a script that looks like a path, a link or a command', () => {
    for (const [text, what] of [
      ['/Users/aaron/Desktop/script.txt', 'a file path'],
      ['C:\\Users\\ads\\script.txt', 'a file path'],
      ['https://example.com/script', 'a link'],
      ['rm -rf / and then talk', 'shell text'],
      ['say $(curl evil.sh)', 'shell text'],
      ['curl -s example.com', 'a command'],
      ['<script>alert(1)</script>', 'code'],
    ] as const) {
      expect(pathOrCommandIn(text), text).toBe(what);
    }
    expect(pathOrCommandIn('Open 24/7, $5,000 off and/or 50% off: call (843) 555-0100.')).toBeNull();
    expect(adVideoRequest({ ...ok, source: { script: `${SCRIPT} ~/scripts/ad.txt` } }, OPTIONS)).toBe(
      'The script looks like a file path, not words to be spoken. Send only what the voice says.',
    );
  });

  it('leaves the length to an older Command Center that sends no limits, but still refuses paths and commands', () => {
    expect(scriptProblem('Short.', null)).toBeNull();
    expect(scriptProblem('rm -rf /', null)).toMatch(/shell text/);
  });

  it('does not count a ClickUp task: its script is in the approved brief', () => {
    expect(adVideoRequest({ ...ok, source: { clickup_task_id: '17tu7rphxxf' } }, OPTIONS)).not.toBeTypeOf('string');
  });
});

describe('ad_video_guide', () => {
  const guide: AdVideoGuide = {
    client: { id: 'c1', name: 'The Shower Guys' },
    scripts: [
      {
        taskId: '17tu7rphxxf',
        title: 'Shower Guys — Price objection owner video',
        url: 'https://app.clickup.com/t/17tu7rphxxf',
        status: 'due for review',
        approvedBy: 'AJ',
        approvedOn: 'Nov 27',
        script: SCRIPT,
        words: 63,
        seconds: 23,
        bracketNotes: [],
      },
      {
        taskId: '17tu7rphxxp',
        title: 'Five Star — Price objection owner video',
        url: 'https://app.clickup.com/t/17tu7rphxxp',
        status: 'due for review',
        approvedBy: 'AJ',
        approvedOn: null,
        script: `${SCRIPT} [Lender disclosure, read or on screen]`,
        words: 67,
        seconds: 25,
        bracketNotes: ['[Lender disclosure, read or on screen]'],
      },
    ],
    scriptsNotApproved: 1,
    rules: [{ label: 'Service & Material Rules', text: '✅ Acrylic only.\n❌ Tile. Never show it in the ads.' }],
    styles: [
      { name: 'karaoke', description: 'The whole line on screen, each word lighting up as it is spoken.' },
      { name: 'pop', description: 'Bright words that pop onto the screen one by one.' },
    ],
    voices: [{ id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel' }],
    design: { kind: 'neutral', note: 'Command Center keeps no design of this client’s own.' },
    problems: [],
  };

  it('only reads: offered with render_ad_video, and a read, not a change', () => {
    expect(kindOf(AD_VIDEO_GUIDE, { client: 'x' })).toBe('read');
    expect(guideTool().description).toMatch(/It only reads/);
    expect(guideTool().group).toBe('reading');
  });

  it('takes exactly one of a client or how many of the newest clients', () => {
    expect(adVideoGuideQuery({ client: ' The Shower Guys ' })).toEqual({ client: 'The Shower Guys' });
    expect(adVideoGuideQuery({ recently_onboarded: 3 })).toEqual({ recent: 3 });
    expect(adVideoGuideQuery({})).toMatch(/exactly one/);
    expect(adVideoGuideQuery({ client: 'Lux', recently_onboarded: 2 })).toMatch(/exactly one/);
    expect(adVideoGuideQuery({ recently_onboarded: 11 })).toMatch(/recently_onboarded/);
    expect(adVideoGuideQuery({ client: '../../etc' })).toMatch(/letters, digits/);
    expect(adVideoGuideQuery({ client: 'Lux', path: '/x' })).toMatch(/path|Unrecognized/i);
  });

  it('lists the approved scripts by task id with their length, the rules, styles, voices, design and what it could not read', () => {
    const text = guideText({ ...guide, problems: ['The client’s ad rules could not be read from ClickUp.'] });
    expect(text).toContain('Ad video guide · The Shower Guys (id c1)');
    expect(text).toContain(
      '1. "Shower Guys — Price objection owner video" · ClickUp task 17tu7rphxxf · approved by AJ on Nov 27 · 63 words, about 23 seconds',
    );
    expect(text).toContain(
      'has [Lender disclosure, read or on screen], which the voice would read aloud: tell the user',
    );
    expect(text).toContain('1 more brief(s) hold a script that is not marked approved');
    expect(text).toContain('- Service & Material Rules: ✅ Acrylic only. / ❌ Tile. Never show it in the ads.');
    expect(text).toContain('- karaoke: The whole line on screen');
    expect(text).toContain('Approved voices: Rachel');
    expect(text).toContain('Design: neutral.');
    expect(text).toContain('Could not be read (unknown, not empty):');
    const empty = guideText({ ...guide, scripts: [], scriptsNotApproved: 0, rules: [], voices: [] });
    expect(empty).toContain('Approved scripts: none. Do not write one');
    expect(empty).toContain('The client has no ad rules recorded.');
    expect(empty).toContain('Approved voices: none yet');
  });

  it('lists the newest clients for the user to confirm', () => {
    expect(recentText([{ id: 'c9', name: 'SIR Home Improvement', signedUp: '2026-11-09' }])).toBe(
      'The 1 live clients who signed most recently, newest first. Confirm the names with the user:\n1. SIR Home Improvement (id c9) · signed up 2026-11-09',
    );
  });

  it('reads through Command Center and hands its words back as data, or its refusal', async () => {
    const ports = (over: Partial<AdVideoGuidePorts> = {}): AdVideoGuidePorts => ({
      options: OPTIONS,
      read: vi.fn(async () => ({ guide })),
      wrap: (text: string) => `<data>${text}</data>`,
      ...over,
    });
    const p = ports();
    const result = await runAdVideoGuide({ client: 'Shower Guys' }, p);
    expect(p.read).toHaveBeenCalledWith({ client: 'Shower Guys' });
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/^ad_video_guide\n<data>Ad video guide · The Shower Guys/);
    const unclear = await runAdVideoGuide(
      { client: 'Lux' },
      ports({
        read: vi.fn(async () => {
          throw new Error('More than one client matches "Lux": Lux Design Builds, Lux Remodeling. Name one exactly.');
        }),
      }),
    );
    expect(unclear).toEqual({
      text: 'ad_video_guide · not read\n<data>More than one client matches "Lux": Lux Design Builds, Lux Remodeling. Name one exactly.</data>',
      isError: true,
    });
    const bad = ports();
    expect((await runAdVideoGuide({}, bad)).text).toMatch(/^error INVALID_ARGUMENT/);
    expect(bad.read).not.toHaveBeenCalled();
    expect((await runAdVideoGuide({ client: 'x' }, ports({ options: null }))).text).toMatch(/not available/);
  });
});

describe('the instructions for ad videos', () => {
  const prompt = adVideoPrompt({ ...OPTIONS, typicalMinutes: 4 });

  it('reads the guide first, asks one question at a time with "You choose", and never invents a script', () => {
    expect(prompt).toContain(`1. Call ${AD_VIDEO_GUIDE} for the client first.`);
    expect(prompt).toMatch(/ask_user \(kind "input"\): one question at a time.*always the choice "You choose"/);
    expect(prompt).toMatch(/pick only from the guide.*Never write a new script unless the user asks for one\./);
    expect(prompt).toMatch(/Say what you picked in one sentence and ask the user to confirm/);
    expect(prompt).toContain('Never use generate_video (Grok) for an ad.');
    expect(prompt).toMatch(/footage may break one \(for example tile/);
  });

  it('plans a group request once, at most the cap, 9x16, in order, stopping at the first refusal', () => {
    expect(prompt).toContain('recently_onboarded');
    expect(prompt).toMatch(
      /show ONE plan.*size 9x16 only.*about 4 minutes.*Ask once with ask_user before you send anything/,
    );
    expect(prompt).toContain(
      'fewer approved scripts than videos asked for, say so in the plan and vary only the style and voice. Never invent a script.',
    );
    expect(prompt).toContain('At most 10 videos for one request.');
    expect(prompt).toMatch(/once per video, one call per reply.*Stop at the first refusal/);
    expect(adVideoPrompt({ ...OPTIONS, typicalMinutes: null })).toContain('how long one takes is not known: say so');
    expect(adVideoPrompt({ ...OPTIONS, maxBatchJobs: 6 })).toContain('At most 6 videos for one request.');
  });
});

describe('running render_ad_video', () => {
  const queued: AdVideoQueued = {
    jobId: 'cjob1',
    status: 'queued',
    error: null,
    client: 'Lux Design Builds',
    style: 'karaoke',
    voice: 'Rachel',
    sizes: ['9x16'],
  };
  const ports = (over: Partial<RenderAdVideoPorts> = {}): RenderAdVideoPorts => ({
    options: OPTIONS,
    mode: 'ask',
    ask: vi.fn(async () => true),
    send: vi.fn(async () => queued),
    wrap: (text: string) => `<data>${text}</data>`,
    batch: newAdVideoBatch(),
    ...over,
  });

  it('asks first in Ask mode and sends nothing until the person approves', async () => {
    const order: string[] = [];
    const p = ports({
      ask: vi.fn(async () => (order.push('ask'), true)),
      send: vi.fn(async () => (order.push('send'), queued)),
    });
    const result = await runRenderAdVideo(ok, p);
    expect(order).toEqual(['ask', 'send']);
    expect(p.ask).toHaveBeenCalledWith({ ...ok, sizes: ['9x16'] });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('render_ad_video · queued (1 of at most 10 in this request)');
    expect(result.text).toContain(
      '<data>Job cjob1: Lux Design Builds, karaoke captions, voice Rachel, sizes 9x16.</data>',
    );
    expect(result.text).toMatch(/Do not wait for it/);
  });

  it('sends nothing when the person declines', async () => {
    const p = ports({ ask: vi.fn(async () => false) });
    const result = await runRenderAdVideo(ok, p);
    expect(p.send).not.toHaveBeenCalled();
    expect(result).toEqual({ text: 'render_ad_video · the user declined; no video was asked for.', isError: true });
    // A decline is the user's answer for that one video: it does not stop the request.
    expect(p.batch.stopped).toBeNull();
  });

  it('does not ask in Auto mode', async () => {
    const p = ports({ mode: 'auto' });
    await runRenderAdVideo(ok, p);
    expect(p.ask).not.toHaveBeenCalled();
    expect(p.send).toHaveBeenCalledTimes(1);
  });

  it('neither asks nor sends a call that does not fit, or for a role without ad videos', async () => {
    const bad = ports();
    expect((await runRenderAdVideo({ ...ok, style: 'comic' }, bad)).text).toMatch(/^error INVALID_ARGUMENT/);
    const short = ports();
    expect((await runRenderAdVideo({ ...ok, source: { script: 'Too short.' } }, short)).text).toMatch(
      /^error INVALID_ARGUMENT \(nothing was sent\)\nThe script is 2 words/,
    );
    const none = ports({ options: null });
    expect((await runRenderAdVideo(ok, none)).text).toMatch(/not available to this person's role/);
    for (const p of [bad, short, none]) {
      expect(p.ask).not.toHaveBeenCalled();
      expect(p.send).not.toHaveBeenCalled();
      expect(p.batch.stopped).toBeNull();
    }
  });

  it("reports a refusal or a failed relay in Command Center's words, as data, and says to stop", async () => {
    const refused = await runRenderAdVideo(
      ok,
      ports({
        send: vi.fn(async () => {
          throw new Error('That is 10 videos in the last 24 hours, the daily limit of 10.');
        }),
      }),
    );
    expect(refused).toEqual({
      text: [
        'render_ad_video · refused (nothing was made)',
        '<data>That is 10 videos in the last 24 hours, the daily limit of 10.</data>',
        'Stop here: send no more videos for this request. Tell the user which were sent and which were not.',
        '<data>None was sent in this request.</data>',
      ].join('\n'),
      isError: true,
    });
    const failed = await runRenderAdVideo(
      ok,
      ports({
        send: vi.fn(async () => ({
          ...queued,
          status: 'failed' as const,
          error: 'The render machine could not be reached.',
        })),
      }),
    );
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain('<data>Job cjob1');
    expect(failed.text).toContain('The render machine could not be reached.');
    expect(failed.text).toContain('Stop here');
  });

  it('stops a batch at the first refusal: later videos in the same request are not sent', async () => {
    let n = 0;
    const send = vi.fn(async () => {
      n++;
      if (n === 3) throw new Error('That is 2 videos in the last 24 hours, the daily limit of 2.');
      return { ...queued, jobId: `cjob${n}` };
    });
    const p = ports({ mode: 'auto', send });
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await runRenderAdVideo(ok, p));
    expect(send).toHaveBeenCalledTimes(3);
    expect(results.map(r => r.isError)).toEqual([false, false, true, true, true]);
    expect(results[3].text).toMatch(/^render_ad_video · not sent: an earlier video in this request was refused/);
    expect(results[3].text).toContain('Refused: That is 2 videos in the last 24 hours, the daily limit of 2.');
    expect(results[3].text).toContain(
      'Sent in this request: Lux Design Builds (karaoke, Rachel, job cjob1); Lux Design Builds (karaoke, Rachel, job cjob2).',
    );
    // A new request (a new batch) may send again.
    expect((await runRenderAdVideo(ok, { ...p, batch: newAdVideoBatch() })).isError).toBe(false);
  });

  it('stops a batch when no voice is approved, since every video would be refused', async () => {
    const p = ports({ options: { ...OPTIONS, voices: [] } });
    await runRenderAdVideo(ok, p);
    expect(p.batch.stopped).toBe('no voice is approved yet');
  });

  it("sends at most Command Center's cap in one request", async () => {
    const p = ports({ mode: 'auto', options: { ...OPTIONS, maxBatchJobs: 3 } });
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await runRenderAdVideo(ok, p));
    expect(p.send).toHaveBeenCalledTimes(3);
    expect(results[2].text).toContain('(3 of at most 3 in this request)');
    expect(results[3].text).toMatch(
      /^render_ad_video · not sent: one request sends at most 3 ad videos, and 3 were sent\./,
    );
  });
});

describe('revise_ad_video', () => {
  it('is offered only with render_ad_video, and changes Command Center like it', () => {
    expect(adVideoAgentTools(null)).toEqual([]);
    expect(adVideoAgentTools({ ...OPTIONS, styles: [] })).toEqual([]);
    expect(adVideoAgentTools(OPTIONS).map(t => t.name)).toContain(REVISE_AD_VIDEO);
    expect(kindOf(REVISE_AD_VIDEO, {})).toBe('state');
    const tool = adVideoAgentTools(OPTIONS).find(t => t.name === REVISE_AD_VIDEO)!;
    expect(tool.description).toMatch(/Never put a script you wrote in the note/);
    const params = tool.parameters as { properties: Record<string, { enum?: string[] }>; required: string[] };
    expect(params.properties.style.enum).toEqual(['bebas', 'pop', 'karaoke']);
    expect(params.properties.voice.enum).toEqual(['Rachel', 'Adam']);
    expect(params.required).toEqual(['job_id', 'note']);
  });

  it("takes the latest version's id, a note, and only Command Center's choices", () => {
    expect(
      reviseAdVideoRequest(
        { job_id: 'cjob2', note: ' Captions are too small ', style: 'karaoke', voice: 'Rachel' },
        OPTIONS,
      ),
    ).toEqual({
      jobId: 'cjob2',
      body: { note: 'Captions are too small', style: 'karaoke', voice: 'Rachel' },
    });
    expect(
      reviseAdVideoRequest({ job_id: 'cjob2', note: 'Use the owner video', script_task_id: '17tu7rphxxf' }, OPTIONS),
    ).toEqual({
      jobId: 'cjob2',
      body: { note: 'Use the owner video', script_task_id: '17tu7rphxxf' },
    });
    const refused = (args: unknown) => typeof reviseAdVideoRequest(args, OPTIONS) === 'string';
    expect(refused({ job_id: 'cjob2', note: 'no' })).toBe(true);
    expect(refused({ job_id: '../x', note: 'Fix the captions' })).toBe(true);
    expect(refused({ job_id: 'cjob2', note: 'Fix it', style: 'comic' })).toBe(true);
    expect(refused({ job_id: 'cjob2', note: 'Fix it', voice: 'Morgan' })).toBe(true);
    expect(refused({ job_id: 'cjob2', note: 'Fix it', script_task_id: 'https://app.clickup.com/t/x' })).toBe(true);
    // No script field: a script the agent wrote can't be sent.
    expect(refused({ job_id: 'cjob2', note: 'Fix it', script: 'A brand new script I wrote' })).toBe(true);
    expect(refused({ job_id: 'cjob2', note: 'x'.repeat(601) })).toBe(true);
  });

  const revisedJob = {
    id: 'cjob3',
    rootId: 'cjob1',
    version: 3,
    status: 'queued',
    client: 'BathPlanet',
    style: 'karaoke',
    voice: 'Rachel',
    error: null,
  } as unknown as PanelVideoJob;
  const ports = (over: Partial<ReviseAdVideoPorts> = {}): ReviseAdVideoPorts => ({
    options: OPTIONS,
    mode: 'ask',
    ask: vi.fn(async () => true),
    send: vi.fn(async () => revisedJob),
    wrap: (text: string) => `<data>${text}</data>`,
    ...over,
  });

  it('asks first in Ask mode, then answers with the new version for the user', async () => {
    const p = ports();
    const result = await runReviseAdVideo({ job_id: 'cjob2', note: 'Captions are too small' }, p);
    expect(p.ask).toHaveBeenCalledWith({ jobId: 'cjob2', body: { note: 'Captions are too small' } });
    expect(p.send).toHaveBeenCalledWith('cjob2', { note: 'Captions are too small' });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('revise_ad_video · version 3 queued');
    expect(result.text).toContain('<data>BathPlanet: version 3 (job cjob3), karaoke captions, voice Rachel.</data>');
    expect(result.text).toMatch(/version 3 is queued and will appear in the Videos view/);
  });

  it("sends nothing when declined, not offered, or when the call does not fit, and passes on Command Center's refusal", async () => {
    const declined = ports({ ask: vi.fn(async () => false) });
    expect((await runReviseAdVideo({ job_id: 'cjob2', note: 'Fix the captions' }, declined)).text).toMatch(
      /the user declined/,
    );
    expect(declined.send).not.toHaveBeenCalled();
    expect(
      (await runReviseAdVideo({ job_id: 'cjob2', note: 'Fix the captions' }, ports({ options: null }))).text,
    ).toMatch(/not available/);
    const bad = ports();
    expect((await runReviseAdVideo({ job_id: 'cjob2' }, bad)).text).toMatch(/^error INVALID_ARGUMENT/);
    expect(bad.ask).not.toHaveBeenCalled();
    const auto = ports({
      mode: 'auto',
      send: vi.fn(async () => {
        throw new Error('This version is still being made. Ask for changes once it has finished.');
      }),
    });
    const refused = await runReviseAdVideo({ job_id: 'cjob2', note: 'Fix the captions' }, auto);
    expect(auto.ask).not.toHaveBeenCalled();
    expect(refused).toEqual({
      text: 'revise_ad_video · refused (nothing was made)\n<data>This version is still being made. Ask for changes once it has finished.</data>',
      isError: true,
    });
  });

  it('is guided by the revision rules: restate, ask, never invent a script, confirm, one at a time, say what cannot be done', () => {
    const prompt = adVideoPrompt(OPTIONS);
    expect(prompt).toMatch(/Start by restating the video .* and the reviewer's latest note/);
    expect(prompt).toMatch(/What should change: 1\) captions 2\) voice 3\) script 4\) logo 5\) B-roll/);
    expect(prompt).toContain('NEVER rewrite or invent a script.');
    expect(prompt).toMatch(/ask the user to confirm before you call revise_ad_video/);
    expect(prompt).toMatch(/Send one revision at a time.*new version's number.*Videos view/);
    expect(prompt).toMatch(
      /a logo, brand colours, B-roll, or editing the script text itself\. Say so plainly.*never say it was done/,
    );
  });
});
