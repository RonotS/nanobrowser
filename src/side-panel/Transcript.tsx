// The transcript: the user's messages, answers as sanitised Markdown, notices. The replies of one run share one
// activity block, and an answer being written sits in that block's column from its first word, where it stays. Under a
// user's message, on hover: its time, Copy, Edit and Restart from here. Under an answer, always: Copy and its time.
// Retry after an error. A new turn keeps the question in view; the view follows the answer as it reveals while the
// reader is at the bottom, and stays put once they scroll up, with a jump-to-latest arrow.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AttachmentRef, DisplayEntry, ToolRow } from '@src/ui/protocol';
import { runRows } from '@src/ui/protocol';
import { AttachmentChips } from './Composer';
import { t, useLanguage } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import en from '@src/ui/locales/en.json';
import { LinkedText } from './Markdown';
import { SmoothMarkdown } from './SmoothText';
import { Activity, phaseOf } from './Activity';
import { messageTime, messageTimeFull } from './message-time';
import { ArrowDownIcon, CheckIcon, CopyIcon, FileIcon, PencilIcon, PlayIcon, RestartIcon } from '@src/ui/icons';
import { useGrantedPermissions } from '@src/ui/optional-permissions';
import { getBlob } from '@src/store/conversations';
import { renewHowToLinks } from '@src/store/command-center';
import { linksStale } from '@src/store/how-to';

export interface MessageActions {
  /** False while a run works: Edit, Restart and Retry wait for it. */
  idle: boolean;
  edit(entryId: string, text: string): void;
  /** Runs the conversation again from a user's message, as a new branch. */
  restart(entryId: string): void;
  retry(): void;
  /** Shows another conversation (a helper's chat), in its own tab when it has one. */
  openChat?(conversationId: string, tabId?: number): void;
}

type AssistantEntry = Extract<DisplayEntry, { kind: 'assistant' }>;
type Opened = { messageId: string };
type RunItem = { kind: 'run'; id: string; replies: AssistantEntry[]; opened?: Opened; start: number };
type Item = Exclude<DisplayEntry, AssistantEntry> | RunItem;

/** When the run that wrote a reply began; a reply stored without it, from when its model call began. */
function runStart(e: AssistantEntry): number {
  return e.runStartedAt ? Date.parse(e.runStartedAt) : Date.parse(e.at) - (e.durationMs ?? 0);
}

/**
 * Consecutive replies form one run: one activity block, then the answers. The page the loop read when the run began,
 * attached to the user's message before it, is the run's first step. A run's time starts when it began, or at the
 * message or reply above it when that came later (a message sent while it worked, a file saved between replies).
 * `floor` is the time of the last message or reply, where the next run's time starts at the latest.
 */
function group(entries: DisplayEntry[]): { items: Item[]; floor: number } {
  const items: Item[] = [];
  let opened: Opened | undefined;
  let floor = 0;
  for (const e of entries) {
    const last = items.at(-1);
    if (e.kind === 'assistant') {
      if (last?.kind === 'run') last.replies.push(e);
      else {
        items.push({
          kind: 'run',
          id: e.id,
          replies: [e],
          start: Math.max(floor, runStart(e)),
          ...(opened ? { opened } : {}),
        });
        opened = undefined;
      }
    } else {
      if (e.kind === 'user') opened = e.opened ? { messageId: e.id } : undefined;
      items.push(e);
    }
    if (e.kind === 'assistant' || e.kind === 'user') floor = Math.max(floor, Date.parse(e.at) || 0);
  }
  return { items, floor };
}

export function Transcript({
  entries,
  streaming,
  live,
  footer,
  actions,
}: {
  entries: DisplayEntry[];
  streaming: { id: string; text: string } | null;
  /** Set while the run works: when it began, whether it waits for the user's answer, and the long call it writes. */
  live?: { startedAt?: string; waiting: boolean; writing?: string | null };
  footer?: ReactNode;
  actions?: MessageActions;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  // Read by the size observer, which outlives renders.
  const follow = useRef(true);
  const lastTop = useRef(0);
  const lastUser = [...entries].reverse().find(e => e.kind === 'user')?.id;
  const toEnd = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    follow.current = true;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    setAtBottom(true);
  }, []);

  // A new question scrolls to the bottom, so it is in view while the answer streams.
  useEffect(toEnd, [lastUser, toEnd]);

  // Stay at the bottom while the transcript grows (an answer reveals a few characters a frame) or the view shrinks,
  // unless the reader scrolled up.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !content.current) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) toEnd();
    });
    observer.observe(content.current);
    observer.observe(el);
    return () => observer.disconnect();
  }, [toEnd]);

  const now = useMinute();
  const { items, floor } = group(entries);
  const lastItem = items.at(-1);
  const pending = streaming && !entries.some(e => e.id === streaming.id) ? streaming : null;
  // The working run's block is the last one; before its first reply, its status line stands alone, in the same column
  // (and under the key) its first reply will have, so nothing moves or starts again when that reply is written.
  const working = !!live || !!pending;
  const liveRun = working && lastItem?.kind === 'run' ? lastItem : undefined;
  const blocks: Array<{ item: Item; index: number }> = items.map((item, index) => ({ item, index }));
  if (working && !liveRun) {
    const start = Math.max(floor, live?.startedAt ? Date.parse(live.startedAt) : 0) || Date.now();
    blocks.push({ item: { kind: 'run', id: pending?.id ?? 'working', replies: [], start }, index: items.length });
  }
  const current = working ? (blocks.at(-1)?.item as RunItem | undefined) : undefined;
  // Every block after the last user message belongs to the working run, also one a saved file split off: none of them
  // shows its answer's line until the run stops.
  const settledBefore = working ? items.findLastIndex(i => i.kind === 'user') + 1 : items.length;
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        className="h-full overflow-y-auto p-4"
        onScroll={e => {
          const el = e.currentTarget;
          const up = el.scrollTop < lastTop.current;
          lastTop.current = el.scrollTop;
          follow.current = follows(follow.current, up, el.scrollHeight - el.scrollTop - el.clientHeight);
          setAtBottom(follow.current);
        }}>
        <div ref={content}>
          <ol className="flex flex-col gap-6" aria-label={t('panel.transcript')} data-role="transcript">
            {blocks.map(({ item, index }) => (
              <li key={item.id}>
                <ItemView
                  item={item}
                  now={now}
                  streaming={item.kind === 'run' && (item === current || hasReply(item, streaming)) ? streaming : null}
                  pending={item === current ? pending : null}
                  live={item === current ? { waiting: !!live?.waiting, writing: live?.writing } : undefined}
                  settled={index < settledBefore}
                  actions={actions}
                  retry={item === lastItem && item.kind === 'notice' && item.tone === 'error'}
                />
              </li>
            ))}
          </ol>
          {footer}
        </div>
      </div>
      {!atBottom ? (
        <button
          type="button"
          aria-label={t('panel.jumpToLatest')}
          data-role="jump"
          title={t('panel.jumpToLatest')}
          className="absolute bottom-3 left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-nb-border bg-nb-bg text-nb-muted shadow-pop transition-colors hover:bg-nb-surface hover:text-nb-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent"
          onClick={toEnd}>
          <ArrowDownIcon size={16} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Whether the view goes on following after a scroll that left `below` pixels under it. Scrolling up leaves the bottom at
 * once; coming back down near the end picks it up again. Any other scroll is the view's own, heard of only after more was
 * added below it, and changes nothing: the line "Thinking…" (40 px) under a new question used to end the following.
 */
export function follows(following: boolean, up: boolean, below: number): boolean {
  if (below < (up ? 2 : 40)) return true;
  return following && !up;
}

/** Whether the streaming text is one of the run's replies. */
function hasReply(item: RunItem, streaming: { id: string } | null): boolean {
  return !!streaming && item.replies.some(r => r.id === streaming.id);
}

const action =
  'rounded-md px-1.5 py-0.5 text-[11px] text-nb-muted transition-colors hover:bg-nb-surface hover:text-nb-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent';
const iconAction =
  'flex size-6 items-center justify-center rounded-md text-nb-muted transition-colors hover:bg-nb-surface hover:text-nb-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent';

/** The current time, every 30 seconds, for the times under the messages. */
function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** A message's time: short under it, in full as the tooltip. */
function Time({ at, now }: { at: string; now: number }) {
  const language = useLanguage();
  const ms = Date.parse(at);
  if (!ms) return null;
  return (
    <time dateTime={at} title={messageTimeFull(ms, language)} className="px-1 text-xs text-nb-muted">
      {messageTime(ms, now, language)}
    </time>
  );
}

/** Copy as an icon, with a check for a moment once copied. */
function CopyButton({ text }: { text: string }) {
  // When it last copied, so a second copy shows the check for its own 1.5 s.
  const [copiedAt, setCopiedAt] = useState(0);
  const copied = copiedAt > 0;
  useEffect(() => {
    if (!copiedAt) return;
    const timer = setTimeout(() => setCopiedAt(0), 1500);
    return () => clearTimeout(timer);
  }, [copiedAt]);
  const label = copied ? t('msg.copied') : t('msg.copy');
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={iconAction}
      onClick={() =>
        void navigator.clipboard
          ?.writeText(text)
          .then(() => setCopiedAt(Date.now()))
          .catch(() => undefined)
      }>
      {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
    </button>
  );
}

function ItemView({
  item,
  now,
  streaming,
  pending,
  live,
  settled,
  actions,
  retry,
}: {
  item: Item;
  now: number;
  streaming: { id: string; text: string } | null;
  /** The answer being written that has no entry yet, shown at the end of the working run. */
  pending: { id: string; text: string } | null;
  live?: { waiting: boolean; writing?: string | null };
  /** The run this block belongs to has stopped. */
  settled: boolean;
  actions?: MessageActions;
  retry: boolean;
}) {
  if (item.kind === 'user')
    return (
      <UserMessage
        id={item.id}
        text={item.text}
        attachments={item.attachments}
        quotes={item.quotes}
        at={item.at}
        now={now}
        actions={actions}
      />
    );
  if (item.kind === 'notice') {
    const tone =
      item.tone === 'error'
        ? 'text-red-700 dark:text-red-300'
        : item.tone === 'warn'
          ? 'text-amber-700 dark:text-amber-300'
          : 'text-nb-muted';
    return (
      <p className={`text-xs ${tone}`}>
        {noticeText(item.text)}
        {retry && actions?.idle ? (
          <button type="button" className={`${action} ml-2 underline`} onClick={() => actions.retry()}>
            {t('msg.retry')}
          </button>
        ) : null}
      </p>
    );
  }
  if (item.kind === 'download') return <SavedFile name={item.name} downloadId={item.downloadId} bytes={item.bytes} />;
  if (item.kind === 'helper') return <HelperCard item={item} open={actions?.openChat} />;
  if (item.kind === 'media') return <GeneratedMedia item={item} />;
  if (item.kind === 'how-to') return <HowToCard item={item} />;
  return <RunView item={item} now={now} streaming={streaming} pending={pending} live={live} settled={settled} />;
}

/**
 * A notice is stored in English, as the worker wrote it; one that has a `notice.*` string in the catalogue is shown in
 * the panel's language.
 */
function noticeText(text: string): string {
  const key = NOTICE_KEYS.find(k => en[k] === text);
  return key ? t(key) : text;
}

const NOTICE_KEYS = (Object.keys(en) as MessageKey[]).filter(k => k.startsWith('notice.'));

/**
 * An image or video the agent generated: the file itself, read from the conversation's attached files, with the prompt
 * it was made from and Save, which downloads it under its name. A file that is gone (the conversation's files were
 * deleted) shows only its name.
 */
function GeneratedMedia({ item }: { item: Extract<DisplayEntry, { kind: 'media' }> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let made: string | null = null;
    void getBlob(item.attachmentId).then(blob => {
      if (!blob) return setGone(true);
      made = URL.createObjectURL(blob.data);
      setUrl(made);
    });
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [item.attachmentId]);
  const video = item.mimeType.startsWith('video/');
  return (
    <figure className="flex flex-col gap-1.5 rounded-xl border border-nb-border bg-nb-bg p-2 text-xs shadow-sm">
      {url ? (
        video ? (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video src={url} controls className="max-h-80 w-full rounded-lg bg-black" />
        ) : (
          <img src={url} alt={item.prompt} className="max-h-80 w-full rounded-lg object-contain" />
        )
      ) : (
        <div className="flex h-24 items-center justify-center rounded-lg bg-nb-surface text-nb-muted">
          {gone ? t('media.gone') : t('panel.loading')}
        </div>
      )}
      <figcaption className="flex flex-wrap items-center gap-2">
        <FileIcon size={14} className="text-nb-link" />
        <span className="min-w-0 flex-1 truncate" title={item.prompt}>
          {t(video ? 'media.video' : 'media.image', { model: item.model })}
        </span>
        <span className="text-nb-muted">{(item.bytes / 1024 / 1024).toFixed(1)} MB</span>
        {url ? (
          <a className={action} href={url} download={item.name}>
            {t('media.save')}
          </a>
        ) : null}
      </figcaption>
    </figure>
  );
}

/**
 * A Command Center page's How To video (exported for its tests): its still with a play mark, which pressing turns into
 * the player, the title and length, and Open page. Its links are Command Center's signed ones; when they ran out (an
 * older chat) or the player is refused, it asks Command Center for new ones once, and says so when that fails too.
 */
export function HowToCard({ item }: { item: Extract<DisplayEntry, { kind: 'how-to' }> }) {
  const [links, setLinks] = useState({ play: item.play, poster: item.poster });
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const renewed = useRef(false);
  const renew = async () => {
    if (renewed.current) return null;
    renewed.current = true;
    try {
      const fresh = await renewHowToLinks(item.videoId);
      setLinks(fresh);
      if (!fresh.play) setFailed(true);
      return fresh;
    } catch {
      setFailed(true);
      return null;
    }
  };
  // An older chat's links have run out: renew them before the still loads.
  useEffect(() => {
    if (linksStale({ play: item.play })) void renew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.videoId]);
  const start = async () => {
    if (!links.play || linksStale(links)) {
      const fresh = await renew();
      if (!fresh?.play) return;
    }
    setPlaying(true);
  };
  return (
    <figure
      className="flex flex-col gap-1.5 rounded-xl border border-nb-border bg-nb-bg p-2 text-xs shadow-sm"
      data-how-to={item.videoId}>
      {playing && links.play ? (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <video
          src={links.play}
          poster={links.poster ?? undefined}
          controls
          autoPlay
          playsInline
          className="w-full rounded-lg bg-black"
          style={{ aspectRatio: item.aspect }}
          onError={() => {
            setPlaying(false);
            void renew().then(fresh => fresh?.play && setPlaying(true));
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => void start()}
          aria-label={t('howTo.play', { title: item.title })}
          className="group relative w-full overflow-hidden rounded-lg bg-black focus:outline-none focus-visible:ring-1 focus-visible:ring-nb-accent"
          style={{ aspectRatio: item.aspect }}>
          {links.poster ? <img src={links.poster} alt="" className="size-full object-cover" /> : null}
          <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-white transition-colors group-hover:bg-black/45">
            <PlayIcon size={28} />
          </span>
        </button>
      )}
      <figcaption className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-nb-fg" title={item.title}>
          {item.title}
        </span>
        <span className="text-nb-muted">{item.length}</span>
        {item.page.url ? (
          <button type="button" className={action} onClick={() => void chrome.tabs.create({ url: item.page.url })}>
            {t('howTo.openPage')}
          </button>
        ) : null}
      </figcaption>
      {failed ? <p className="text-amber-700 dark:text-amber-300">{t('howTo.unavailable')}</p> : null}
    </figure>
  );
}

/**
 * A file the agent saved: its name, Open and Show in folder. The two buttons need Chrome's downloads permissions; while
 * either is not allowed they are not shown, and they never ask for it.
 */
/** A helper's end (or its question) in the main chat: its job, how it ended, its answer, and Open for its own chat. */
function HelperCard({
  item,
  open,
}: {
  item: Extract<DisplayEntry, { kind: 'helper' }>;
  open?: (conversationId: string, tabId?: number) => void;
}) {
  const tone =
    item.status === 'done'
      ? 'text-emerald-700 dark:text-emerald-300'
      : item.status === 'awaiting_user'
        ? 'text-amber-700 dark:text-amber-300'
        : item.status === 'failed'
          ? 'text-red-700 dark:text-red-300'
          : 'text-nb-muted';
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-nb-border bg-nb-bg px-2.5 py-1.5 text-xs shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-nb-fg">{t('helper.title', { title: item.title })}</span>
        <span className={tone}>{t(`status.${item.status}`)}</span>
        {open ? (
          <button type="button" className={`${action} ml-auto`} onClick={() => open(item.helperId, item.tabId)}>
            {t('helper.open')}
          </button>
        ) : null}
      </div>
      {item.text ? (
        <div className="text-sm text-nb-fg">
          <SmoothMarkdown id={item.id} text={item.text} streaming={false} />
        </div>
      ) : null}
    </div>
  );
}

function SavedFile({ name, downloadId, bytes }: { name: string; downloadId: number; bytes: number }) {
  const granted = useGrantedPermissions();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-nb-border bg-nb-bg px-2.5 py-1.5 text-xs shadow-sm">
      <FileIcon size={14} className="text-nb-link" />
      <span>{t('download.saved', { name })}</span>
      <span className="text-nb-muted">{bytes.toLocaleString()} B</span>
      {granted?.['downloads.open'] && granted.downloads ? (
        <>
          <button type="button" className={action} onClick={() => void chrome.downloads.open(downloadId)}>
            {t('download.open')}
          </button>
          <button type="button" className={action} onClick={() => chrome.downloads.show(downloadId)}>
            {t('download.show')}
          </button>
        </>
      ) : null}
    </div>
  );
}

function UserMessage({
  id,
  text,
  attachments,
  quotes,
  at,
  now,
  actions,
}: {
  id: string;
  text: string;
  attachments?: AttachmentRef[];
  quotes?: Array<{ text: string; url: string; title: string }>;
  at: string;
  now: number;
  actions?: MessageActions;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(text);
  if (editing) {
    return (
      <form
        className="ml-8 flex flex-col gap-1"
        onSubmit={e => {
          e.preventDefault();
          setEditing(false);
          if (value.trim() && value !== text) actions?.edit(id, value);
        }}>
        <textarea
          aria-label={t('msg.edit')}
          value={value}
          onChange={e => setValue(e.target.value)}
          rows={3}
          className="rounded-2xl border border-nb-border bg-nb-bg px-3.5 py-2 text-[15px] focus:border-nb-accent focus:outline-none focus:ring-2 focus:ring-nb-accent/25"
        />
        <div className="flex justify-end gap-1">
          <button type="button" className={action} onClick={() => setEditing(false)}>
            {t('common.cancel')}
          </button>
          <button type="submit" className={`${action} font-medium`}>
            {t('composer.send')}
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="group relative ml-8 flex flex-col items-end">
      <div
        className="flex max-w-full flex-col gap-1 whitespace-pre-wrap break-words rounded-2xl bg-nb-surface px-3.5 py-2 text-[15px] leading-normal"
        data-role="user">
        {(quotes ?? []).map((q, i) => (
          <blockquote key={i} className="border-l-2 border-nb-sky pl-2 text-xs">
            <span className="line-clamp-3 italic">“{q.text}”</span>
            <span className="block truncate text-nb-muted">{q.title || q.url}</span>
          </blockquote>
        ))}
        {/* One child of the column, so the words around a link stay on its line. */}
        <span>
          <LinkedText text={text} />
        </span>
        <AttachmentChips files={(attachments ?? []).map(ref => ({ ref }))} />
      </div>
      {/* Over the gap below the message, shown on hover or while a button in it has focus; the buttons stay in place
          for the keyboard. */}
      <div className="absolute right-0 top-full z-10 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <Time at={at} now={now} />
        <CopyButton text={text} />
        {actions?.idle ? (
          <>
            <button
              type="button"
              aria-label={t('msg.edit')}
              title={t('msg.edit')}
              className={iconAction}
              onClick={() => {
                setValue(text);
                setEditing(true);
              }}>
              <PencilIcon size={14} />
            </button>
            <button
              type="button"
              aria-label={t('msg.restart')}
              title={t('msg.restart')}
              className={iconAction}
              onClick={() => actions.restart(id)}>
              <RestartIcon size={14} />
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function RunView({
  item,
  now,
  streaming,
  pending,
  live,
  settled,
}: {
  item: RunItem;
  now: number;
  streaming: { id: string; text: string } | null;
  pending: { id: string; text: string } | null;
  live?: { waiting: boolean; writing?: string | null };
  settled: boolean;
}) {
  const { replies, opened, start } = item;
  const rows: ToolRow[] = runRows(
    replies.flatMap(r => r.tools),
    opened,
  );
  const last = replies.at(-1);
  const answer = replies
    .map(r => r.text)
    .filter(Boolean)
    .join('\n\n');
  // The replies, then the answer still being written: one list under one key each, so an answer keeps its place and its
  // reveal when its entry is written.
  const texts = replies.map(r =>
    streaming?.id === r.id
      ? { id: r.id, text: streaming.text, streaming: true }
      : { id: r.id, text: r.text, streaming: false },
  );
  if (pending && !replies.some(r => r.id === pending.id)) texts.push({ ...pending, streaming: true });
  return (
    <div className="flex flex-col gap-2 text-sm" data-role="assistant">
      <Activity
        rows={rows}
        phase={live ? phaseOf(rows, live.waiting, !!live.writing || texts.some(r => r.streaming && r.text)) : undefined}
        writing={live?.writing}
        start={start}
        end={last ? Date.parse(last.at) : undefined}
      />
      {texts.map(r =>
        r.text ? (
          // A reply that just finished streaming carries on from where the reveal was; one loaded shows at once.
          <div key={r.id} className="nb-answer">
            <SmoothMarkdown id={r.id} text={r.text} streaming={r.streaming} />
          </div>
        ) : null,
      )}
      {/* Model, tokens and cost stay in the conversation's record and are not shown for now. */}
      {settled && last && streaming?.id !== last.id ? (
        <div className="-ml-1 flex items-center gap-0.5">
          {answer ? <CopyButton text={answer} /> : null}
          <Time at={last.at} now={now} />
        </div>
      ) : null}
    </div>
  );
}
