// Ad videos for the agent. `ad_video_guide` reads, from Command Center, what to know before asking for one: a client's
// approved scripts (its Creative Production briefs in ClickUp), its ad rules, the caption styles with a line each, the
// approved voices and the design; or the clients who signed most recently, for a group request. `render_ad_video`
// sends a small request to Command Center, which relays it to the company's render machine (captions, an approved
// ElevenLabs voice, the ad's sizes). Nothing is rendered in the extension, and the tool never waits for the video: it
// answers with the job id at once, and the panel's Videos view shows the progress and the files.
//
// The choices (caption styles, voices, sizes) and the script limits come from Command Center's
// /api/ai-browser/videos/options, so none is written here. A script is checked here before anything is sent, and again
// by Command Center. Every value sent is an id or one of those choices, plus the ad's own script: no paths, links or
// shell text. One request sends at most Command Center's batch cap, and stops at the first refusal.
import { z } from 'zod';
import { AD_VIDEO_GUIDE, RENDER_AD_VIDEO } from '@src/store/command-center';
import type {
  AdVideoGuide,
  AdVideoQueued,
  AdVideoRequest,
  PanelVideoJob,
  RecentClient,
  RevisionBody,
  ScriptLimits,
  VideoOptions,
} from '@src/store/command-center';
import type { AgentTool } from './tools';

export { AD_VIDEO_GUIDE, RENDER_AD_VIDEO };

/** Asks Command Center for the next version of a finished ad video (2026-12-01: a video's revision chat). */
export const REVISE_AD_VIDEO = 'revise_ad_video';
/** Command Center keeps a revision note to 600 characters. */
export const MAX_REVISION_NOTE = 600;
/** A Command Center job id: a cuid. */
const JOB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const MAX_SCRIPT_CHARS = 4000;
export const MAX_RECENT_CLIENTS = 10;
/** A client's name or id: letters, digits and the punctuation company names use. */
const CLIENT_RE = /^[\p{L}\p{N} &.,'()-]+$/u;
/** A ClickUp task id ("86akbdgx4") or custom id ("CRE-123"), not a link. */
const CLICKUP_TASK_ID_RE = /^[A-Za-z0-9_-]{4,40}$/;

/* The script check. Copied from Command Center's src/lib/creative-lab.ts (scriptProblem and what it uses): the two
   repos share no code. Keep the sentences and patterns in step with it; the limits themselves come from Command Center. */

/** About 160 words a minute: a calm ad read. */
const WORDS_PER_SECOND = 2.7;

/** Words in a script: runs of text holding a letter or digit ("50%" and "brand-new" are one word each). */
export function countWords(text: string): number {
  return text.split(/\s+/).filter(t => /[\p{L}\p{N}]/u.test(t)).length;
}

const PATH_OR_COMMAND: ReadonlyArray<[RegExp, string]> = [
  [/(^|\s)(~|\.{1,2})?\/[\w.-]+\/[\w./-]*/m, 'a file path'],
  [/(^|\s)[A-Za-z]:\\/m, 'a file path'],
  [/\.\.\//, 'a file path'],
  [/\b(?:file|https?|ftp):\/\//i, 'a link'],
  [/\$\(|\$\{|`|&&|\|\||\|\s*(?:sh|bash|grep|xargs|tee)\b|\brm\s+-[a-z]*[rf]|\bsudo\s+\S/i, 'shell text'],
  [
    /^\s*(?:sudo|rm|curl|wget|bash|sh|zsh|python3?|node|npx|pnpm|npm|git|cd|ls|cat|echo|chmod|mv|cp|ffmpeg)\s+(?:-{1,2}\w|[~./]|https?:)/im,
    'a command',
  ],
  [/<\s*\/?\s*(?:script|iframe|\?php)/i, 'code'],
];

/** What a script looks like when it is not words to be spoken ("a file path", "a command"…), or null. */
export function pathOrCommandIn(text: string): string | null {
  return PATH_OR_COMMAND.find(([re]) => re.test(text))?.[1] ?? null;
}

/**
 * Why a script can't be read as an ad, in words the agent can act on, or null when it can. Without Command Center's
 * limits (an older Command Center), only the path and command check runs here.
 */
export function scriptProblem(script: string, limits: ScriptLimits | null): string | null {
  const what = pathOrCommandIn(script);
  if (what) return `The script looks like ${what}, not words to be spoken. Send only what the voice says.`;
  if (!limits) return null;
  const words = countWords(script);
  const seconds = Math.round(words / WORDS_PER_SECOND);
  const range = `about ${limits.minWords} to ${limits.maxWords} words (${limits.minSeconds} to ${limits.maxSeconds} seconds of voice)`;
  if (words < limits.minWords) {
    return `The script is ${words} words, about ${seconds} seconds of voice: too short. An ad video needs ${range}. Use one of the client's approved scripts, or ask the user for a longer one.`;
  }
  if (words > limits.maxWords) {
    return `The script is ${words} words, about ${seconds} seconds of voice: too long. An ad video needs ${range}. Use one of the client's approved scripts, or ask the user which part to keep.`;
  }
  return null;
}

/* The tools. */

/** The tools for this person, or none when Command Center offers no ad videos to their role. */
export function adVideoAgentTools(options: VideoOptions | null): AgentTool[] {
  if (!options?.styles.length || !options.sizes.length) return [];
  const defaults = options.defaultSizes.length ? options.defaultSizes : options.sizes.slice(0, 1);
  const length = options.script
    ? ` about ${options.script.minWords} to ${options.script.maxWords} words (${options.script.minSeconds} to ${options.script.maxSeconds} seconds of voice),`
    : '';
  return [
    {
      name: AD_VIDEO_GUIDE,
      source: 'agent',
      group: 'reading',
      description:
        'Read what you need before making an ad video. With client: that client\'s approved scripts (from its Creative Production briefs in ClickUp, each with the ClickUp task id to give render_ad_video), its ad rules (such as what its videos must never show), the caption styles and what each looks like, the approved voices and the design. With recently_onboarded: the clients who signed most recently, newest first, for a request like "videos for the clients that just onboarded". Call it for the client before every render_ad_video. It only reads.',
      parameters: {
        type: 'object',
        properties: {
          client: {
            type: 'string',
            maxLength: 120,
            description: "The client's name as Command Center has it, or its Command Center id",
          },
          recently_onboarded: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_RECENT_CLIENTS,
            description: 'Instead of client: how many of the most recently signed clients to list',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: RENDER_AD_VIDEO,
      source: 'agent',
      group: 'files',
      description: `Make an ad video for one of the company's clients: the company's render machine puts the script to an approved voice, adds captions in the chosen style and makes each size asked for. Use it whenever the user asks for an ad video or video ad; do not use generate_video (Grok) for ad videos, it makes short AI clips, not ads. Call ${AD_VIDEO_GUIDE} for the client first. Give the client, and as the source the ClickUp task id of one of the client's approved scripts; give a script of your own words only when the user asked for one:${length} only the words the voice says. It answers with a job id at once and the video is made in the background: do not wait for it or check on it. It shows in the panel's Videos view with its progress, and the finished video and a link per size when done. In Ask mode the user approves each one first.`,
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
            description: 'Exactly one of the two: the ClickUp task with the approved script, or the script itself',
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
    {
      name: REVISE_AD_VIDEO,
      source: 'agent',
      group: 'files',
      description: `Ask for changes on a finished (or failed) ad video: Command Center makes its next version and the render machine regenerates it. Give the job id of the video's latest version and a note of what should change, in the user's words; optionally another caption style, another approved voice, or another of the client's approved scripts by its ClickUp task id (from ${AD_VIDEO_GUIDE}). Never put a script you wrote in the note. It answers at once with the new version, queued; do not wait for it. Send one revision at a time. In Ask mode the user approves it first.`,
      parameters: {
        type: 'object',
        properties: {
          job_id: { type: 'string', maxLength: 64, description: "The id of the video's latest version" },
          note: {
            type: 'string',
            maxLength: MAX_REVISION_NOTE,
            description:
              "What should change, in the user's words; also what can't be done yet (a logo, colours, B-roll)",
          },
          style: {
            type: 'string',
            enum: options.styles,
            description: 'Another caption style, only if the user wants one',
          },
          ...(options.voices.length
            ? {
                voice: {
                  type: 'string',
                  enum: options.voices.map(v => v.name),
                  description: 'Another approved voice, only if the user wants one',
                },
              }
            : {}),
          script_task_id: {
            type: 'string',
            description: "Another of the client's approved scripts, by its ClickUp task id (from ad_video_guide)",
          },
        },
        required: ['job_id', 'note'],
        additionalProperties: false,
      },
    },
  ];
}

/** The "Ad videos" section of the agent's instructions, for a run that has the tools. */
export function adVideoPrompt(options: VideoOptions): string {
  const cap = options.maxBatchJobs;
  const length = options.script
    ? `about ${options.script.minWords} to ${options.script.maxWords} words (${options.script.minSeconds} to ${options.script.maxSeconds} seconds of voice)`
    : 'a normal ad length';
  const time = options.typicalMinutes
    ? `a video typically takes about ${options.typicalMinutes} minutes once the render machine has it`
    : 'no video has finished yet, so how long one takes is not known: say so';
  return [
    '## Ad videos',
    '',
    `Ad videos are made with ${AD_VIDEO_GUIDE} and ${RENDER_AD_VIDEO}. Never use generate_video (Grok) for an ad.`,
    '',
    `1. Call ${AD_VIDEO_GUIDE} for the client first. It lists the client's approved scripts, its ad rules, the caption styles, the approved voices and the design.`,
    '2. If the client, the script or the style is unclear, ask the user with ask_user (kind "input"): one question at a time, with a few short numbered choices from the guide, and always the choice "You choose". For example: "Which script for The Shower Guys? 1) Price objection owner video 2) Showcase video 3) You choose".',
    '3. When the user says "you choose", pick only from the guide: one of the client\'s approved scripts, a style from its list and an approved voice, within the client\'s rules. Never write a new script unless the user asks for one. Say what you picked in one sentence and ask the user to confirm before you send.',
    `4. Send an approved script by its ClickUp task id. A script of your own words (only when the user asked for one) is ${length}, and only the words the voice says.`,
    "5. Before you send, check the request against the client's rules. If the client's footage may break one (for example tile, for a client whose videos must never show tile), tell the user first. If a script has a note in square brackets, tell the user the voice would read it aloud.",
    "6. If the guide says it could not read something, tell the user; don't treat it as empty.",
    '',
    'Group requests, such as "make 3 videos for each of the 3 clients that just onboarded":',
    '',
    `1. Find the clients with ${AD_VIDEO_GUIDE} (recently_onboarded: how many the user means) and confirm the names with the user.`,
    `2. Read each client's guide. Then show ONE plan: each video with its client, a different approved script where there are enough, a style and a voice, size 9x16 only unless the user asked for other sizes, and the estimated time (${time}). Ask once with ask_user before you send anything.`,
    '3. If a client has fewer approved scripts than videos asked for, say so in the plan and vary only the style and voice. Never invent a script.',
    `4. At most ${cap} videos for one request. If the user asks for more, say so and plan ${cap}.`,
    `5. Once the user confirms, call ${RENDER_AD_VIDEO} once per video, one call per reply, in the plan's order. Stop at the first refusal (the daily limit, no approved voice and so on) and tell the user which videos were sent and which were not.`,
    '',
    `Revisions (a chat opened with "Request changes" starts with the video's details: its client, versions, source, style, voice, notes and link):`,
    '',
    "1. Start by restating the video (client, version, style, voice) and the reviewer's latest note, in two or three short lines.",
    '2. If what should change is vague, ask with ask_user (kind "input"), one question at a time, for example: "What should change: 1) captions 2) voice 3) script 4) logo 5) B-roll 6) something else?"',
    "3. NEVER rewrite or invent a script. Use only words the user types (put them in the note) or one of the client's approved scripts by script_task_id from ad_video_guide.",
    `4. Say the plan in one or two sentences (the note you will send and anything you switch) and ask the user to confirm before you call ${REVISE_AD_VIDEO}.`,
    `5. Send one revision at a time, on the video's latest version. Then tell the user the new version's number and that it will appear in the Videos view when it is made.`,
    '6. Some changes cannot be made yet: a logo, brand colours, B-roll, or editing the script text itself. Say so plainly, put the request in the note so the render machine and the team see it, and never say it was done.',
  ].join('\n');
}

/* ad_video_guide */

/** Checks an ad_video_guide call. A string says what is wrong, for the model to fix. */
export function adVideoGuideQuery(args: unknown): { client: string } | { recent: number } | string {
  const schema = z.strictObject({
    client: z
      .string()
      .trim()
      .min(1, 'name the client')
      .max(120)
      .regex(CLIENT_RE, "the client's name or id: letters, digits, spaces and & . , ' ( ) - only")
      .optional(),
    recently_onboarded: z.number().int().min(1).max(MAX_RECENT_CLIENTS).optional(),
  });
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return `${where}${issue?.message ?? 'the arguments do not fit'}.`;
  }
  const { client, recently_onboarded: recent } = parsed.data;
  if ((client === undefined) === (recent === undefined)) {
    return 'Give exactly one: client (a name or id), or recently_onboarded (how many of the newest clients).';
  }
  return client !== undefined ? { client } : { recent: recent! };
}

/** The guide as the model reads it. */
export function guideText(guide: AdVideoGuide): string {
  const lines = [`Ad video guide · ${guide.client.name} (id ${guide.client.id})`, ''];
  if (guide.scripts.length) {
    lines.push(`Approved scripts (${guide.scripts.length}), each sent by its ClickUp task id:`);
    guide.scripts.forEach((s, i) => {
      const approved = `approved by ${s.approvedBy}${s.approvedOn ? ` on ${s.approvedOn}` : ''}`;
      const notes = s.bracketNotes.length
        ? ` · has ${s.bracketNotes.join(', ')}, which the voice would read aloud: tell the user`
        : '';
      lines.push(
        `${i + 1}. "${s.title}" · ClickUp task ${s.taskId} · ${approved} · ${s.words} words, about ${s.seconds} seconds${notes}`,
      );
      lines.push(`   Script: ${s.script}`);
    });
  } else {
    lines.push(
      'Approved scripts: none. Do not write one: ask the user for the script, or to get one approved in Creative Production.',
    );
  }
  if (guide.scriptsNotApproved) {
    lines.push(
      `${guide.scriptsNotApproved} more brief(s) hold a script that is not marked approved: they are not offered.`,
    );
  }
  lines.push('');
  if (guide.rules.length) {
    lines.push("The client's ad rules:");
    for (const r of guide.rules) lines.push(`- ${r.label}: ${r.text.replace(/\s*\n\s*/g, ' / ')}`);
  } else {
    lines.push('The client has no ad rules recorded.');
  }
  lines.push('', 'Caption styles:');
  for (const s of guide.styles) lines.push(`- ${s.name}: ${s.description}`);
  lines.push(
    '',
    guide.voices.length
      ? `Approved voices: ${guide.voices.map(v => v.name).join(', ')}`
      : 'Approved voices: none yet, so no ad video can be made until a manager adds one on Creative Lab.',
    `Design: ${guide.design.kind}${guide.design.note ? `. ${guide.design.note}` : ''}`,
  );
  if (guide.problems.length) {
    lines.push('', 'Could not be read (unknown, not empty):');
    for (const p of guide.problems) lines.push(`- ${p}`);
  }
  return lines.join('\n');
}

export function recentText(clients: RecentClient[]): string {
  if (!clients.length) return 'No live client has a sign-up date in Command Center.';
  return [
    `The ${clients.length} live clients who signed most recently, newest first. Confirm the names with the user:`,
    ...clients.map((c, i) => `${i + 1}. ${c.name} (id ${c.id}) · signed up ${c.signedUp}`),
  ].join('\n');
}

export interface AdVideoGuidePorts {
  /** Command Center's choices for this person; null when their role can't make ad videos. */
  options: VideoOptions | null;
  read: (
    query: { client: string } | { recent: number },
  ) => Promise<{ guide: AdVideoGuide } | { recent: RecentClient[] }>;
  /** Marks Command Center's words as company data for the model. */
  wrap: (text: string) => string;
}

/** One ad_video_guide call. */
export async function runAdVideoGuide(
  args: unknown,
  ports: AdVideoGuidePorts,
): Promise<{ text: string; isError: boolean }> {
  if (!ports.options)
    return { text: `error: ${AD_VIDEO_GUIDE} is not available to this person's role.`, isError: true };
  const query = adVideoGuideQuery(args);
  if (typeof query === 'string') return { text: `error INVALID_ARGUMENT\n${query}`, isError: true };
  try {
    const answer = await ports.read(query);
    return {
      text: `${AD_VIDEO_GUIDE}\n${ports.wrap('guide' in answer ? guideText(answer.guide) : recentText(answer.recent))}`,
      isError: false,
    };
  } catch (error) {
    return {
      text: `${AD_VIDEO_GUIDE} · not read\n${ports.wrap(String((error as Error)?.message ?? error))}`,
      isError: true,
    };
  }
}

/* render_ad_video */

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
  if ('script' in parsed.data.source) {
    const problem = scriptProblem(parsed.data.source.script, options.script);
    if (problem) return problem;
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

/**
 * The ad videos one request (one run) has sent, and the refusal that stopped it. A batch sends at most Command
 * Center's cap, and nothing after a refusal: the user is told what was and wasn't sent, and decides.
 */
export interface AdVideoBatch {
  sent: string[];
  stopped: string | null;
}

export const newAdVideoBatch = (): AdVideoBatch => ({ sent: [], stopped: null });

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
  /** This request's videos so far. */
  batch: AdVideoBatch;
}

const sentSoFar = (batch: AdVideoBatch) =>
  batch.sent.length ? `Sent in this request: ${batch.sent.join('; ')}.` : 'None was sent in this request.';

/**
 * One render_ad_video call: checks the arguments against Command Center's choices, asks first in Ask mode (nothing is
 * sent until the person approves), then sends the request and answers with the job at once. Refused after the batch
 * cap, and after an earlier refusal in the same request.
 */
export async function runRenderAdVideo(
  args: unknown,
  ports: RenderAdVideoPorts,
): Promise<{ text: string; isError: boolean }> {
  if (!ports.options)
    return { text: `error: ${RENDER_AD_VIDEO} is not available to this person's role.`, isError: true };
  const { batch } = ports;
  if (batch.stopped) {
    return {
      text: [
        `${RENDER_AD_VIDEO} · not sent: an earlier video in this request was refused. Send no more. Tell the user which videos were sent and which were not.`,
        ports.wrap(`Refused: ${batch.stopped}\n${sentSoFar(batch)}`),
      ].join('\n'),
      isError: true,
    };
  }
  const cap = ports.options.maxBatchJobs;
  if (batch.sent.length >= cap) {
    return {
      text: [
        `${RENDER_AD_VIDEO} · not sent: one request sends at most ${cap} ad videos, and ${cap} were sent. Tell the user the rest were not sent; they can ask again.`,
        ports.wrap(sentSoFar(batch)),
      ].join('\n'),
      isError: true,
    };
  }
  const request = adVideoRequest(args, ports.options);
  if (typeof request === 'string') {
    // No approved voice refuses every video: that stops a batch. Other mistakes are the model's to fix.
    if (!ports.options.voices.length) batch.stopped = 'no voice is approved yet';
    return { text: `error INVALID_ARGUMENT (nothing was sent)\n${request}`, isError: true };
  }
  if (ports.mode === 'ask' && !(await ports.ask(request))) {
    return { text: `${RENDER_AD_VIDEO} · the user declined; no video was asked for.`, isError: true };
  }
  let job: AdVideoQueued;
  try {
    job = await ports.send(request);
  } catch (error) {
    const why = String((error as Error)?.message ?? error);
    batch.stopped = why.slice(0, 200);
    return {
      text: [
        `${RENDER_AD_VIDEO} · refused (nothing was made)`,
        ports.wrap(why),
        'Stop here: send no more videos for this request. Tell the user which were sent and which were not.',
        ports.wrap(sentSoFar(batch)),
      ].join('\n'),
      isError: true,
    };
  }
  const details = `Job ${job.jobId}: ${job.client}, ${job.style} captions, voice ${job.voice}, sizes ${job.sizes.join(', ')}.`;
  if (job.status === 'failed') {
    batch.stopped = `the render machine did not take the ${job.client} video`;
    return {
      text: [
        `${RENDER_AD_VIDEO} · failed`,
        ports.wrap(`${details}\n${job.error ?? 'The render machine did not take the job.'}\n${sentSoFar(batch)}`),
        'Stop here: send no more videos for this request. Tell the user which were sent and which were not.',
      ].join('\n'),
      isError: true,
    };
  }
  batch.sent.push(`${job.client} (${job.style}, ${job.voice}, job ${job.jobId})`);
  return {
    text: [
      `${RENDER_AD_VIDEO} · queued (${batch.sent.length} of at most ${cap} in this request)`,
      ports.wrap(details),
      'The render machine makes it in the background. Do not wait for it or check on it: tell the user it is queued, and that its progress, and the video and a link per size when it is done, are in the Videos view on the right of this panel.',
    ].join('\n'),
    isError: false,
  };
}

/* revise_ad_video */

/** Checks a revise_ad_video call against Command Center's choices. A string says what is wrong, for the model to fix. */
export function reviseAdVideoRequest(
  args: unknown,
  options: VideoOptions,
): { jobId: string; body: RevisionBody } | string {
  const voices = options.voices.flatMap(v => [v.name, v.id]);
  const schema = z.strictObject({
    job_id: z.string().trim().regex(JOB_ID_RE, "the job id of the video's latest version"),
    note: z.string().trim().min(3, 'say what should change').max(MAX_REVISION_NOTE),
    style: z.enum(options.styles as [string, ...string[]]).optional(),
    voice: voices.length
      ? z
          .enum(voices as [string, ...string[]], {
            error: `one of the approved voices: ${options.voices.map(v => v.name).join(', ')}`,
          })
          .optional()
      : z.undefined({ error: 'no voice is approved yet' }).optional(),
    script_task_id: z.string().trim().regex(CLICKUP_TASK_ID_RE, 'the ClickUp task id, not a link').optional(),
  });
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return `${where}${issue?.message ?? 'the arguments do not fit'}.`;
  }
  const { job_id, note, style, voice, script_task_id } = parsed.data;
  return {
    jobId: job_id,
    body: {
      note,
      ...(style ? { style } : {}),
      ...(voice ? { voice } : {}),
      ...(script_task_id ? { script_task_id } : {}),
    },
  };
}

export interface ReviseAdVideoPorts {
  /** Command Center's choices for this person; null when their role can't make ad videos. */
  options: VideoOptions | null;
  mode: 'ask' | 'auto';
  /** The Ask card (a Command Center action card): true when the person approves. */
  ask: (request: { jobId: string; body: RevisionBody }) => Promise<boolean>;
  /** Asks Command Center for the next version; throws its words when it refuses. */
  send: (jobId: string, body: RevisionBody) => Promise<PanelVideoJob>;
  /** Marks Command Center's words as company data for the model. */
  wrap: (text: string) => string;
}

/** One revise_ad_video call: checks it, asks first in Ask mode, sends it, and answers with the new version at once. */
export async function runReviseAdVideo(
  args: unknown,
  ports: ReviseAdVideoPorts,
): Promise<{ text: string; isError: boolean }> {
  if (!ports.options)
    return { text: `error: ${REVISE_AD_VIDEO} is not available to this person's role.`, isError: true };
  const request = reviseAdVideoRequest(args, ports.options);
  if (typeof request === 'string')
    return { text: `error INVALID_ARGUMENT (nothing was sent)\n${request}`, isError: true };
  if (ports.mode === 'ask' && !(await ports.ask(request))) {
    return { text: `${REVISE_AD_VIDEO} · the user declined; no revision was asked for.`, isError: true };
  }
  let job: PanelVideoJob;
  try {
    job = await ports.send(request.jobId, request.body);
  } catch (error) {
    return {
      text: `${REVISE_AD_VIDEO} · refused (nothing was made)\n${ports.wrap(String((error as Error)?.message ?? error))}`,
      isError: true,
    };
  }
  const version = job.version ?? 2;
  return {
    text: [
      `${REVISE_AD_VIDEO} · version ${version} ${job.status === 'failed' ? 'failed' : 'queued'}`,
      ports.wrap(
        `${job.client ?? 'The video'}: version ${version} (job ${job.id}), ${job.style} captions, voice ${job.voice}.${job.status === 'failed' && job.error ? `\n${job.error}` : ''}`,
      ),
      job.status === 'failed'
        ? 'Tell the user the render machine did not take it, in its words above.'
        : `Tell the user version ${version} is queued and will appear in the Videos view on the right of this panel when it is made. Do not wait for it or check on it.`,
    ].join('\n'),
    isError: job.status === 'failed',
  };
}
