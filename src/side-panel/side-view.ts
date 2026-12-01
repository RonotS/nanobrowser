// The side views' pure parts (tested): sorting tasks into sections, the due label, filtering rows by words, what Ask
// hands the chat, Meeting prep's calls by day, and the ad videos' links and labels.
import type { PanelPrepCall, PanelTask, PanelVideoJob } from '@src/store/command-center';
import type { ConversationTopic } from '@src/store/types';

export interface TaskSections {
  overdue: PanelTask[];
  upcoming: PanelTask[];
  noDue: PanelTask[];
}

/** Overdue first, then the rest by due date, then the ones with no due date. */
export function taskSections(tasks: PanelTask[]): TaskSections {
  return {
    overdue: tasks.filter(t => t.due && t.overdue),
    upcoming: tasks.filter(t => t.due && !t.overdue),
    noDue: tasks.filter(t => !t.due),
  };
}

/** "Nov 28", or "Nov 28, 2027" when it is not this year. */
export function dueLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** The rows whose words hold every word of the query (any order, any case). */
export function matching<T>(rows: T[], query: string, words: (row: T) => Array<string | null | undefined>): T[] {
  const parts = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return rows;
  return rows.filter(row => {
    const text = words(row).filter(Boolean).join(' ').toLowerCase();
    return parts.every(p => text.includes(p));
  });
}

/**
 * What Ask hands the chat (Aaron 2026-11-26: the item opens in a new tab and becomes the chat's topic, in the chat
 * that is open rather than a fresh one): the question for the message box, the page to open in a tab that joins the
 * chat, and the item's details, which go with the message as quoted page text (data, not instructions).
 */
export interface SideAsk {
  text: string;
  title: string;
  url: string | null;
  details: string | null;
}

const lines = (rows: Array<string | null | undefined | false>) => rows.filter(Boolean).join('\n');

/** A time in the person's own clock, "10:30 AM". */
export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export function taskDetails(task: PanelTask): string {
  return lines([
    `ClickUp task: ${task.title}`,
    `Status: ${task.status || 'none'}`,
    task.due ? `Due: ${dueLabel(task.due)}${task.overdue ? ' (overdue)' : ''}` : 'Due: no due date',
    task.priority && `Priority: ${task.priority}`,
    task.list && `List: ${task.list}`,
    task.client && `Client: ${task.client}`,
    task.url && `Link: ${task.url}`,
  ]);
}

/** A call's brief as the chat gets it with Ask: which call, then the whole brief Command Center wrote. */
export function prepDetails(call: PanelPrepCall): string {
  return lines([
    `Client call: ${call.clientName}, ${call.kind}, ${call.day} at ${clock(call.at)}${call.inProgress ? ' (in progress)' : ''}`,
    `Calendar: ${call.title}`,
    call.owners.length > 0 && `With: ${call.owners.join(', ')}`,
    call.meetLink && `Meeting link: ${call.meetLink}`,
    `Client in Command Center: ${call.clientUrl}`,
    call.builtAt
      ? `Brief built: ${new Date(call.builtAt).toLocaleString('en-US')}`
      : 'No brief built yet for this client.',
    call.brief && `\n${call.brief}`,
  ]);
}

/** Meeting prep's calls by day, in order; a call in progress leads today. */
export function prepSections(calls: PanelPrepCall[]): { today: PanelPrepCall[]; tomorrow: PanelPrepCall[] } {
  const sorted = [...calls].sort((a, b) => a.at.localeCompare(b.at));
  return { today: sorted.filter(c => c.day === 'today'), tomorrow: sorted.filter(c => c.day === 'tomorrow') };
}

/** The brief's bullets as Markdown list items (Command Center writes "• "). */
export function briefMarkdown(brief: string): string {
  return brief.replace(/^• /gm, '- ');
}

/** How often the Videos view reads again while a video is still being made (and only while the view is open). */
export const VIDEO_POLL_MS = 5_000;

/** Whether any video is still queued or rendering. */
export function hasUnfinished(jobs: PanelVideoJob[]): boolean {
  return jobs.some(j => j.status === 'queued' || j.status === 'rendering');
}

/** A video link the panel may play or open: https only, with no user name or password in it. */
export function safeVideoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

/** "9:16" for Command Center's "9x16". */
export function sizeLabel(size: string): string {
  return /^\d+x\d+$/.test(size) ? size.replace('x', ':') : size;
}

/** When a video was asked for: the time when it was today, else the date. */
export function askedLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return d.toDateString() === now.toDateString() ? clock(iso) : dueLabel(iso, now);
}

/**
 * The finished video's files, one per size, in the order Command Center lists them: `url` to open, and `play` for the
 * player, or null when this file can't be played here. A Drive file plays through Command Center's signed link (Drive's
 * own link is a page, not a video); without one (an older Command Center) the url plays.
 */
export function playableFiles(job: PanelVideoJob): Array<{ size: string; url: string; play: string | null }> {
  if (job.status !== 'done') return [];
  return job.files.flatMap(f => {
    const url = safeVideoUrl(f.url);
    if (!url) return [];
    return [{ size: f.size, url, play: f.play === undefined ? url : safeVideoUrl(f.play) }];
  });
}

/** The same video, whatever its version: a revision answers the video with a new id (its new version). */
export const sameVideo = (a: PanelVideoJob, b: PanelVideoJob) => (a.rootId ?? a.id) === (b.rootId ?? b.id);

export interface VideoSections {
  fresh: PanelVideoJob[];
  unreviewed: PanelVideoJob[];
  clients: Array<{ key: string; name: string | null; jobs: PanelVideoJob[]; unreviewed: number; inProgress: number }>;
}

/**
 * The Videos view's sections: what's new, what waits for a review, and a folder per client, latest activity first.
 * Command Center says what is new and unreviewed; for an older one that doesn't, unfinished videos are new and
 * finished unreviewed ones are unreviewed. (Command Center's page cuts its list the same way: videoSections in its
 * src/lib/creative-lab.ts.)
 */
export function videoSections(jobs: PanelVideoJob[]): VideoSections {
  const isNew = (j: PanelVideoJob) => j.isNew ?? (j.status === 'queued' || j.status === 'rendering');
  const unreviewed = (j: PanelVideoJob) => j.unreviewed ?? (j.status === 'done' && j.review === 'none');
  const folders = new Map<string, VideoSections['clients'][number]>();
  for (const j of jobs) {
    const key = j.clientId ?? j.client ?? '';
    const f = folders.get(key) ?? { key, name: j.client, jobs: [], unreviewed: 0, inProgress: 0 };
    f.jobs.push(j);
    if (unreviewed(j)) f.unreviewed++;
    if (j.status === 'queued' || j.status === 'rendering') f.inProgress++;
    folders.set(key, f);
  }
  const latest = (f: VideoSections['clients'][number]) => Math.max(...f.jobs.map(j => Date.parse(j.updatedAt) || 0));
  return {
    fresh: jobs.filter(isNew),
    unreviewed: jobs.filter(unreviewed),
    clients: [...folders.values()].sort((a, b) => latest(b) - latest(a) || (a.name ?? '').localeCompare(b.name ?? '')),
  };
}

const REVIEW_WORDS: Record<PanelVideoJob['review'], string> = {
  none: 'not reviewed',
  approved: 'approved',
  needs_changes: 'needs changes',
};

/** "Style pop → karaoke · Voice John → Rachel · Script → Owner video": a version's switches, for the chat. */
function changesWords(changes: NonNullable<PanelVideoJob['versions']>[number]['changes']): string {
  if (!changes) return '';
  return [
    changes.style ? `Style ${changes.style.from} → ${changes.style.to}` : null,
    changes.voice ? `Voice ${changes.voice.from} → ${changes.voice.to}` : null,
    changes.script ? `Script → ${changes.script.to}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * What a revision chat starts from (2026-12-01): the video as Command Center described it in the Videos view — client,
 * version, source, style, voice, sizes, the review, every version's note and switches, the link to watch it, and the
 * job id of its latest version (what revise_ad_video asks for). Plain text; Command Center's words, for the agent.
 */
export function revisionDetails(job: PanelVideoJob): string {
  const version = job.version ?? 1;
  const watch = playableFiles(job).map(f => `${sizeLabel(f.size)}: ${f.play ?? f.url}`);
  const lines = [
    `Ad video: ${job.client ?? 'client removed'} · version ${version} · ${job.status} · ${REVIEW_WORDS[job.review] ?? job.review}`,
    job.source.kind === 'clickup'
      ? `Source: ClickUp task ${job.source.ref} (${job.source.url})`
      : `Source: script "${job.source.ref}"`,
    `Style ${job.style} · voice ${job.voice} · sizes ${job.sizes.map(sizeLabel).join(', ')}`,
    watch.length ? `Watch it: ${watch.join(' · ')}` : 'Watch it: no playable file yet',
    `Job id of the latest version: ${job.id}`,
  ];
  if (job.status === 'failed' && job.error) lines.push(`Why it failed: ${job.error}`);
  const versions = job.versions ?? [];
  if (versions.length) {
    lines.push('Versions:');
    for (const v of versions) {
      const parts = [
        `v${v.version}`,
        v.version === 1 ? 'first version' : `asked by ${v.by ?? 'someone'}`,
        v.status,
        REVIEW_WORDS[v.review] ?? v.review,
        v.note ? `note: "${v.note}"` : null,
        changesWords(v.changes) || null,
      ].filter(Boolean);
      lines.push(`- ${parts.join(' · ')}`);
    }
  }
  return lines.join('\n');
}

/** The first message of a video's revision chat. */
export function revisionSeed(job: PanelVideoJob): string {
  return `I want changes on this ad video.\n\n${revisionDetails(job)}`;
}

/** The chat a video's "Request changes" opens: the same video (its first version) finds the same chat. */
export function revisionTopic(job: PanelVideoJob): ConversationTopic {
  return {
    kind: 'video-revision',
    jobId: job.id,
    rootId: job.rootId ?? job.id,
    ...(job.client ? { client: job.client } : {}),
    version: job.version ?? 1,
  };
}
