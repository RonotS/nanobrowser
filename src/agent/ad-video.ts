// Ad videos for the agent: `render_ad_video` sends a small request to Command Center, which relays it to the company's
// render machine (captions, an approved ElevenLabs voice, the ad's sizes). Nothing is rendered in the extension, and
// the tool never waits for the video: it answers with the job id at once, and the panel's Videos view shows the
// progress and the files. The choices (caption styles, voices, sizes) come from Command Center's
// /api/ai-browser/videos/options, so none is written here. Every value sent is an id or one of those choices, plus the
// ad's own script: no paths, links or shell text.
import { z } from 'zod';
import { RENDER_AD_VIDEO } from '@src/store/command-center';
import type { AdVideoQueued, AdVideoRequest, VideoOptions } from '@src/store/command-center';
import type { AgentTool } from './tools';

export { RENDER_AD_VIDEO };

export const MAX_SCRIPT_CHARS = 4000;
/** A client's name or id: letters, digits and the punctuation company names use. */
const CLIENT_RE = /^[\p{L}\p{N} &.,'()-]+$/u;
/** A ClickUp task id ("86akbdgx4") or custom id ("CRE-123"), not a link. */
const CLICKUP_TASK_ID_RE = /^[A-Za-z0-9_-]{4,40}$/;

/** The tool for this person, or none when Command Center offers no ad videos to their role. */
export function adVideoAgentTools(options: VideoOptions | null): AgentTool[] {
  if (!options?.styles.length || !options.sizes.length) return [];
  const defaults = options.defaultSizes.length ? options.defaultSizes : options.sizes.slice(0, 1);
  return [
    {
      name: RENDER_AD_VIDEO,
      source: 'agent',
      group: 'files',
      description:
        "Make an ad video for one of the company's clients: the company's render machine puts the script to an approved voice, adds captions in the chosen style and makes each size asked for. Use it whenever the user asks for an ad video or video ad; do not use generate_video (Grok) for ad videos, it makes short AI clips, not ads. Give the client, and either the ClickUp task id that holds the script or the script itself. It answers with a job id at once and the video is made in the background: do not wait for it or check on it. It shows in the panel's Videos view with its progress, and the finished video and a link per size when done. In Ask mode the user approves each one first.",
      parameters: {
        type: 'object',
        properties: {
          client: {
            type: 'string',
            maxLength: 120,
            description: "The client's name as Command Center has it, or its Command Center id",
          },
          source: {
            type: 'object',
            description: 'Exactly one of the two: the ClickUp task with the script, or the script itself',
            properties: {
              clickup_task_id: { type: 'string', description: 'The ClickUp task id, like 86akbdgx4 (not a link)' },
              script: {
                type: 'string',
                maxLength: MAX_SCRIPT_CHARS,
                description: 'The words the voice says, nothing else',
              },
            },
            additionalProperties: false,
          },
          style: { type: 'string', enum: options.styles, description: 'The caption style' },
          voice: options.voices.length
            ? { type: 'string', enum: options.voices.map(v => v.name), description: 'One of the approved voices' }
            : {
                type: 'string',
                description: 'No voice is approved yet: the call will be refused until a manager adds one',
              },
          sizes: {
            type: 'array',
            items: { type: 'string', enum: options.sizes },
            minItems: 1,
            maxItems: options.sizes.length,
            uniqueItems: true,
            description: `Width x height. Leave it out for ${defaults.join(', ')}`,
          },
        },
        required: ['client', 'source', 'style', 'voice'],
        additionalProperties: false,
      },
    },
  ];
}

/** Checks a call against the choices Command Center offers. A string says what is wrong, for the model to fix. */
export function adVideoRequest(args: unknown, options: VideoOptions): AdVideoRequest | string {
  if (!options.voices.length) {
    return "No voices are approved yet, so no ad video can be made. A manager adds them on Command Center's Creative Lab page (B2C Data → Creatives → Creative Lab).";
  }
  const [style, ...styles] = options.styles;
  const [size, ...sizes] = options.sizes;
  if (!style || !size) return 'Command Center offers no ad video choices to this person.';
  const voices = options.voices.flatMap(v => [v.name, v.id]);
  const schema = z.strictObject({
    client: z
      .string()
      .trim()
      .min(1, 'name the client')
      .max(120)
      .regex(CLIENT_RE, "the client's name or id: letters, digits, spaces and & . , ' ( ) - only"),
    source: z.union(
      [
        z.strictObject({
          clickup_task_id: z.string().trim().regex(CLICKUP_TASK_ID_RE, 'the ClickUp task id, not a link'),
        }),
        z.strictObject({ script: z.string().trim().min(1, 'the script is empty').max(MAX_SCRIPT_CHARS) }),
      ],
      { error: 'exactly one of { clickup_task_id } or { script }' },
    ),
    style: z.enum([style, ...styles] as [string, ...string[]]),
    voice: z.enum(voices as [string, ...string[]], {
      error: `one of the approved voices: ${options.voices.map(v => v.name).join(', ')}`,
    }),
    sizes: z
      .array(z.enum([size, ...sizes] as [string, ...string[]]))
      .min(1)
      .max(options.sizes.length)
      .optional(),
  });
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return `${where}${issue?.message ?? 'the arguments do not fit'}.`;
  }
  const wanted = parsed.data.sizes ?? (options.defaultSizes.length ? options.defaultSizes : [size]);
  return {
    client: parsed.data.client,
    source: parsed.data.source,
    style: parsed.data.style,
    voice: parsed.data.voice,
    // In the order Command Center lists them, once each.
    sizes: options.sizes.filter(s => wanted.includes(s)),
  };
}

/** What running render_ad_video needs from the worker: the person's choices, the mode, the Ask card, the request. */
export interface RenderAdVideoPorts {
  /** Command Center's choices for this person; null when their role can't make ad videos. */
  options: VideoOptions | null;
  mode: 'ask' | 'auto';
  /** The Ask card (a Command Center action card): true when the person approves. */
  ask: (request: AdVideoRequest) => Promise<boolean>;
  /** Sends the request to Command Center; throws its words when it refuses. */
  send: (request: AdVideoRequest) => Promise<AdVideoQueued>;
  /** Marks Command Center's words as company data for the model. */
  wrap: (text: string) => string;
}

/**
 * One render_ad_video call: checks the arguments against Command Center's choices, asks first in Ask mode (nothing is
 * sent until the person approves), then sends the request and answers with the job at once.
 */
export async function runRenderAdVideo(
  args: unknown,
  ports: RenderAdVideoPorts,
): Promise<{ text: string; isError: boolean }> {
  if (!ports.options)
    return { text: `error: ${RENDER_AD_VIDEO} is not available to this person's role.`, isError: true };
  const request = adVideoRequest(args, ports.options);
  if (typeof request === 'string')
    return { text: `error INVALID_ARGUMENT (nothing was sent)\n${request}`, isError: true };
  if (ports.mode === 'ask' && !(await ports.ask(request))) {
    return { text: `${RENDER_AD_VIDEO} · the user declined; no video was asked for.`, isError: true };
  }
  let job: AdVideoQueued;
  try {
    job = await ports.send(request);
  } catch (error) {
    return {
      text: `${RENDER_AD_VIDEO} · refused (nothing was made)\n${ports.wrap(String((error as Error)?.message ?? error))}`,
      isError: true,
    };
  }
  const details = `Job ${job.jobId}: ${job.client}, ${job.style} captions, voice ${job.voice}, sizes ${job.sizes.join(', ')}.`;
  if (job.status === 'failed') {
    return {
      text: `${RENDER_AD_VIDEO} · failed\n${ports.wrap(`${details}\n${job.error ?? 'The render machine did not take the job.'}`)}`,
      isError: true,
    };
  }
  return {
    text: [
      `${RENDER_AD_VIDEO} · queued`,
      ports.wrap(details),
      'The render machine makes it in the background. Do not wait for it or check on it: tell the user it is queued, and that its progress, and the video and a link per size when it is done, are in the Videos view on the right of this panel.',
    ].join('\n'),
    isError: false,
  };
}
