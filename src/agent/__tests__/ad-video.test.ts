import { describe, expect, it, vi } from 'vitest';
import { adVideoAgentTools, adVideoRequest, RENDER_AD_VIDEO, runRenderAdVideo } from '../ad-video';
import type { RenderAdVideoPorts } from '../ad-video';
import { kindOf } from '../tools';
import type { AdVideoQueued, VideoOptions } from '@src/store/command-center';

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
};
const ok = {
  client: 'Lux Design Builds',
  source: { script: 'Your kitchen, done in 10 days.' },
  style: 'karaoke',
  voice: 'Rachel',
};

describe('render_ad_video', () => {
  it("is offered only when Command Center gives the person choices, and its choices are Command Center's", () => {
    expect(adVideoAgentTools(null)).toEqual([]);
    expect(adVideoAgentTools({ ...OPTIONS, styles: [] })).toEqual([]);
    const [tool] = adVideoAgentTools(OPTIONS);
    expect(tool.name).toBe(RENDER_AD_VIDEO);
    const props = (tool.parameters as { properties: Record<string, { enum?: string[]; items?: { enum: string[] } }> })
      .properties;
    expect(props.style.enum).toEqual(['bebas', 'pop', 'karaoke']);
    expect(props.voice.enum).toEqual(['Rachel', 'Adam']);
    expect(props.sizes.items?.enum).toEqual(['9x16', '4x5', '1x1']);
    // Another Command Center, other choices: nothing is written into the extension.
    const [other] = adVideoAgentTools({
      ...OPTIONS,
      styles: ['minimal'],
      voices: [{ id: 'x'.repeat(20), name: 'Nova' }],
    });
    const otherProps = (other.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(otherProps.style.enum).toEqual(['minimal']);
    expect(otherProps.voice.enum).toEqual(['Nova']);
  });

  it('tells the model not to use the Grok generate_video tool for ad videos, and not to wait', () => {
    const [tool] = adVideoAgentTools(OPTIONS);
    expect(tool.description).toMatch(/do not use generate_video \(Grok\) for ad videos/);
    expect(tool.description).toMatch(/do not wait for it/);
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
    expect(result.text).toContain('render_ad_video · queued');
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
    const none = ports({ options: null });
    expect((await runRenderAdVideo(ok, none)).text).toMatch(/not available to this person's role/);
    for (const p of [bad, none]) {
      expect(p.ask).not.toHaveBeenCalled();
      expect(p.send).not.toHaveBeenCalled();
    }
  });

  it("reports a refusal or a failed relay in Command Center's words, as data", async () => {
    const refused = await runRenderAdVideo(
      ok,
      ports({
        send: vi.fn(async () => {
          throw new Error('That is 10 videos in the last 24 hours, the daily limit of 10.');
        }),
      }),
    );
    expect(refused).toEqual({
      text: 'render_ad_video · refused (nothing was made)\n<data>That is 10 videos in the last 24 hours, the daily limit of 10.</data>',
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
    expect(failed.text).toContain('The render machine could not be reached.</data>');
  });
});
