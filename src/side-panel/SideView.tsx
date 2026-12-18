// One side view of the panel (PanelRail): the person's ClickUp tasks, their client meeting prep, the ClickUp lists,
// Quality Checks, churn risk or their ad videos, read from Command Center for their role (and for whoever a developer
// views as). A row opens the real page in a new tab. Ask opens it in a tab that joins the open chat and hands the chat
// the item (SideAsk); a meeting's Talk it through starts a voice prep call with its brief. The Videos view reads again
// every few seconds while a video is still being made, only while it is open; a manager approves a finished one or
// sends it back. Its text comes from Command Center and the render machine and is shown as text.
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { readPanel, readReviseOptions, refreshPrep, requestRevision, reviewVideo } from '@src/store/command-center';
import type {
  PanelData,
  PanelPrepCall,
  PanelTask,
  PanelVideoJob,
  PanelVideoVersion,
  PanelView,
  ReviseOptions,
} from '@src/store/command-center';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { ChevronIcon, CloseIcon, MicIcon, PlayIcon, RestartIcon, SpinnerIcon } from '@src/ui/icons';
import { Markdown } from './Markdown';
import {
  askedLabel,
  briefMarkdown,
  clock,
  dueLabel,
  hasUnfinished,
  matching,
  playableFiles,
  prepDetails,
  sameVideo,
  prepSections,
  sizeLabel,
  taskDetails,
  taskSections,
  VIDEO_POLL_MS,
  videoSections,
} from './side-view';
import type { SideAsk } from './side-view';

const open = (url: string | null | undefined) => {
  if (url) void chrome.tabs.create({ url });
};

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

type Ask = (ask: SideAsk) => void;

export function SideView({
  view,
  onAsk,
  onTalk,
  onRevise,
}: {
  /** Automations have a view of their own (AutomationsView). */
  view: Exclude<PanelView, 'automations'>;
  onAsk: Ask;
  /** Starts a voice prep call about this client call. */
  onTalk: (call: PanelPrepCall) => void;
  /** Opens a chat about changing this ad video (a new one, or the one already opened for the same video). */
  onRevise?: (job: PanelVideoJob) => void;
}) {
  const [data, setData] = useState<PanelData[PanelView] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await readPanel(view));
      setAt(new Date().toISOString());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    setData(null);
    setQuery('');
    void load();
  }, [load]);

  // Ad videos: read again every few seconds while one is still queued or rendering. Only while this view is open (it
  // unmounts when another is picked), and without the spinner; a failed read waits for the next one.
  const working = view === 'videos' && !!data && hasUnfinished((data as PanelData['videos']).jobs);
  useEffect(() => {
    if (!working) return;
    const timer = setTimeout(() => {
      readPanel('videos')
        .then(next => {
          setData(next);
          setAt(new Date().toISOString());
        })
        .catch(() => undefined);
    }, VIDEO_POLL_MS);
    return () => clearTimeout(timer);
  }, [working, data]);

  const allUrl =
    view === 'quality' || view === 'churn' || view === 'videos'
      ? (data as PanelData['quality'] | PanelData['videos'] | null)?.url
      : view === 'lists'
        ? 'https://app.clickup.com/'
        : null;

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-nb-border/60 px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t(`rail.${view}` as MessageKey)}</h2>
        {at && !loading ? (
          <span className="text-[11px] text-nb-muted">{t('side.updated', { time: time(at) })}</span>
        ) : null}
        <button
          type="button"
          aria-label={t('side.refresh')}
          title={t('side.refresh')}
          disabled={loading}
          onClick={() => void load()}
          className="flex size-7 items-center justify-center rounded-lg text-nb-muted transition-colors hover:bg-nb-surface hover:text-nb-fg disabled:cursor-not-allowed disabled:opacity-50">
          {loading ? <SpinnerIcon size={14} className="animate-spin" /> : <RestartIcon size={14} />}
        </button>
      </div>
      <div className="flex items-center gap-2 px-3 py-2">
        <input
          type="search"
          value={query}
          placeholder={t('side.search')}
          onChange={e => setQuery(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-nb-border/70 bg-nb-bg px-2.5 py-1.5 text-sm outline-none focus:border-nb-accent"
        />
        {allUrl ? (
          <button
            type="button"
            onClick={() => open(allUrl)}
            className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-nb-accent hover:bg-nb-surface">
            {t('side.openAll', { place: view === 'lists' ? 'ClickUp' : 'Command Center' })}
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {error ? (
          <p role="alert" className="m-2 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-500">
            {error}
          </p>
        ) : !data ? (
          <p className="px-3 py-4 text-sm text-nb-muted">{t('side.loading')}</p>
        ) : view === 'tasks' ? (
          <Tasks data={data as PanelData['tasks']} query={query} onAsk={onAsk} />
        ) : view === 'prep' ? (
          <Prep
            data={data as PanelData['prep']}
            query={query}
            onAsk={onAsk}
            onTalk={onTalk}
            onRefreshed={next => {
              setData(next);
              setAt(new Date().toISOString());
            }}
          />
        ) : view === 'lists' ? (
          <Lists data={data as PanelData['lists']} query={query} onAsk={onAsk} />
        ) : view === 'quality' ? (
          <Quality data={data as PanelData['quality']} query={query} onAsk={onAsk} />
        ) : view === 'videos' ? (
          <Videos
            data={data as PanelData['videos']}
            query={query}
            onRevise={onRevise}
            onChanged={job =>
              setData(prev =>
                prev
                  ? {
                      ...(prev as PanelData['videos']),
                      // A revision answers the video with its new version's id: match the video, not the id.
                      jobs: (prev as PanelData['videos']).jobs.map(j => (sameVideo(j, job) ? job : j)),
                    }
                  : prev,
              )
            }
          />
        ) : (
          <Churn data={data as PanelData['churn']} query={query} onAsk={onAsk} />
        )}
      </div>
    </section>
  );
}

function AskButton({ ask, onAsk }: { ask: SideAsk; onAsk: Ask }) {
  return (
    <button
      type="button"
      title={ask.url ? t('side.askTitle') : undefined}
      onClick={() => onAsk(ask)}
      className="shrink-0 rounded-md px-2 py-1 text-[11px] text-nb-accent opacity-70 transition-opacity hover:bg-nb-bg group-hover:opacity-100">
      {t('side.ask')}
    </button>
  );
}

function Row({
  title,
  meta,
  detail,
  badge,
  url,
  ask,
  onAsk,
}: {
  title: string;
  meta?: ReactNode;
  detail?: string | null;
  badge?: ReactNode;
  url?: string | null;
  ask?: SideAsk;
  onAsk: Ask;
}) {
  return (
    <li className="group flex items-start gap-2 rounded-xl p-2 hover:bg-nb-surface">
      <button
        type="button"
        onClick={() => open(url)}
        disabled={!url}
        title={url ? t('side.open') : undefined}
        className="min-w-0 flex-1 cursor-pointer text-left disabled:cursor-default">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-nb-fg">{title}</span>
          {badge}
        </span>
        {meta ? <span className="mt-0.5 block truncate text-[11px] text-nb-muted">{meta}</span> : null}
        {detail ? <span className="mt-1 line-clamp-2 text-xs text-nb-muted">{detail}</span> : null}
      </button>
      {ask ? <AskButton ask={ask} onAsk={onAsk} /> : null}
    </li>
  );
}

function Badge({ tone, children }: { tone: 'red' | 'amber' | 'green' | 'grey' | 'blue'; children: ReactNode }) {
  const tones = {
    red: 'bg-red-500/15 text-red-500',
    amber: 'bg-amber-500/15 text-amber-500',
    green: 'bg-emerald-500/15 text-emerald-500',
    grey: 'bg-nb-surface text-nb-muted',
    blue: 'bg-nb-accent/15 text-nb-accent',
  } as const;
  return (
    <span
      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tones[tone]}`}>
      {children}
    </span>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h3 className="px-2 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wider text-nb-muted">{children}</h3>
);

const Empty = ({ filtered }: { filtered: boolean }) => (
  <p className="px-3 py-4 text-sm text-nb-muted">{filtered ? t('side.noMatch') : t('side.empty')}</p>
);

function Tasks({ data, query, onAsk }: { data: PanelData['tasks']; query: string; onAsk: Ask }) {
  const shown = matching(data.tasks, query, task => [task.title, task.status, task.list, task.client]);
  const sections = taskSections(shown);
  const row = (task: PanelTask) => (
    <Row
      key={task.id}
      title={task.title}
      meta={[task.status, task.list ?? task.client].filter(Boolean).join(' · ')}
      badge={
        task.due ? (
          <Badge tone={task.overdue ? 'red' : 'grey'}>{t('side.tasks.due', { date: dueLabel(task.due) })}</Badge>
        ) : null
      }
      url={task.url}
      ask={{
        text: t('side.ask.task', { title: task.title }),
        title: task.title,
        url: task.url,
        details: taskDetails(task),
      }}
      onAsk={onAsk}
    />
  );
  return (
    <>
      {data.source === 'mirror' ? (
        <p className="px-2 pt-1 text-[11px] text-nb-muted">{t('side.tasks.mirror')}</p>
      ) : null}
      {!shown.length ? <Empty filtered={!!query} /> : null}
      {(
        [
          ['overdue', sections.overdue],
          ['upcoming', sections.upcoming],
          ['noDue', sections.noDue],
        ] as const
      ).map(([key, list]) =>
        list.length ? (
          <div key={key}>
            <Heading>
              {t(`side.tasks.${key}` as MessageKey)} · {list.length}
            </Heading>
            <ul>{list.map(row)}</ul>
          </div>
        ) : null,
      )}
    </>
  );
}

function Prep({
  data,
  query,
  onAsk,
  onTalk,
  onRefreshed,
}: {
  data: PanelData['prep'];
  query: string;
  onAsk: Ask;
  onTalk: (call: PanelPrepCall) => void;
  onRefreshed: (data: PanelData['prep']) => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  if (!data.connected) return <p className="px-3 py-4 text-sm text-nb-muted">{t('side.prep.noCalendar')}</p>;
  const shown = matching(data.calls, query, c => [c.clientName, c.title, c.kind, c.headline, ...c.owners]);
  const from = (
    <p className="px-2 pt-1 text-[11px] text-nb-muted">{t('side.prep.from', { names: data.calendars.join(', ') })}</p>
  );
  if (!shown.length) {
    return query ? (
      <Empty filtered />
    ) : (
      <>
        {from}
        <p className="px-3 py-4 text-sm text-nb-muted">{t('side.prep.none')}</p>
      </>
    );
  }
  const sections = prepSections(shown);
  return (
    <>
      {from}
      {(
        [
          ['today', sections.today],
          ['tomorrow', sections.tomorrow],
        ] as const
      ).map(([key, list]) =>
        list.length ? (
          <div key={key}>
            <Heading>
              {t(`side.prep.${key}` as MessageKey)} · {list.length}
            </Heading>
            <ul>
              {list.map(call => (
                <PrepCall
                  key={call.key}
                  call={call}
                  open={openKey === call.key}
                  onToggle={() => setOpenKey(current => (current === call.key ? null : call.key))}
                  onAsk={onAsk}
                  onTalk={onTalk}
                  onRefreshed={onRefreshed}
                />
              ))}
            </ul>
          </div>
        ) : null,
      )}
    </>
  );
}

function PrepCall({
  call,
  open: expanded,
  onToggle,
  onAsk,
  onTalk,
  onRefreshed,
}: {
  call: PanelPrepCall;
  open: boolean;
  onToggle: () => void;
  onAsk: Ask;
  onTalk: (call: PanelPrepCall) => void;
  onRefreshed: (data: PanelData['prep']) => void;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      onRefreshed(await refreshPrep(call.clientId));
    } catch (e) {
      setRefreshError((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  };
  const ask: SideAsk = {
    text: t('side.ask.prep', { client: call.clientName, time: clock(call.at) }),
    title: `${call.clientName} · ${call.kind}`,
    url: call.clientUrl,
    details: prepDetails(call),
  };
  const link = (label: string, url: string | null) =>
    url ? (
      <button type="button" onClick={() => open(url)} className="rounded-md px-2 py-1 text-nb-accent hover:bg-nb-bg">
        {label}
      </button>
    ) : null;
  return (
    <li className={`group rounded-xl p-2 ${expanded ? 'bg-nb-surface' : 'hover:bg-nb-surface'}`}>
      <div className="flex items-start gap-2">
        <button type="button" onClick={onToggle} aria-expanded={expanded} className="min-w-0 flex-1 text-left">
          <span className="flex items-center gap-2">
            <span className="shrink-0 text-xs tabular-nums text-nb-muted">{clock(call.at)}</span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-nb-fg">{call.clientName}</span>
            {call.inProgress ? <Badge tone="blue">{t('side.prep.now')}</Badge> : <Badge tone="grey">{call.kind}</Badge>}
            <ChevronIcon size={12} className={`text-nb-muted transition-transform ${expanded ? 'rotate-180' : ''}`} />
          </span>
          {call.owners.length ? (
            <span className="mt-0.5 block truncate text-[11px] text-nb-muted">{call.owners.join(' + ')}</span>
          ) : null}
          {call.headline ? (
            <span className={`mt-1 block text-xs text-nb-muted ${expanded ? '' : 'line-clamp-2'}`}>
              {call.headline}
            </span>
          ) : (
            <span className="mt-1 block text-xs text-nb-muted">{t('side.prep.noBrief')}</span>
          )}
        </button>
        <AskButton ask={ask} onAsk={onAsk} />
      </div>
      {expanded ? (
        <div className="mt-2 border-t border-nb-border/60 pt-2">
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => onTalk(call)}
              className="flex items-center gap-1 rounded-md bg-nb-accent/15 px-2 py-1 font-medium text-nb-accent hover:bg-nb-accent/25">
              <MicIcon size={12} />
              {t('side.prep.talk')}
            </button>
            {link(t('side.prep.openClient'), call.clientUrl)}
            {link(t('side.prep.recording'), call.recordingUrl)}
            {link(t('side.prep.join'), call.meetLink)}
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void refresh()}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-nb-muted hover:bg-nb-bg hover:text-nb-fg disabled:opacity-60">
              {refreshing ? <SpinnerIcon size={12} className="animate-spin" /> : <RestartIcon size={12} />}
              {refreshing ? t('side.prep.refreshing') : t('side.prep.refresh')}
            </button>
          </div>
          <p className={`mt-1 px-2 text-[11px] ${call.stale ? 'text-amber-500' : 'text-nb-muted'}`}>
            {call.builtAt
              ? t(call.stale ? 'side.prep.builtStale' : 'side.prep.built', {
                  time: new Date(call.builtAt).toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  }),
                })
              : t('side.prep.neverBuilt')}
          </p>
          {refreshError ? <p className="mt-1 px-2 text-[11px] text-red-500">{refreshError}</p> : null}
          {call.brief ? (
            <div className="mt-2 px-2 text-xs leading-relaxed text-nb-fg">
              <Markdown text={briefMarkdown(call.brief)} />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function Lists({ data, query, onAsk }: { data: PanelData['lists']; query: string; onAsk: Ask }) {
  const yours = matching(data.yours, query, l => [l.name, l.note]);
  const spaces = data.spaces
    .map(space => ({ ...space, lists: matching(space.lists, query, l => [l.name, l.folder, space.name]) }))
    .filter(space => space.lists.length);
  if (!yours.length && !spaces.length) return <Empty filtered={!!query} />;
  const listAsk = (name: string, url: string, where: string | null | undefined): SideAsk => ({
    text: t('side.ask.list', { name }),
    title: name,
    url,
    details: [`ClickUp list: ${name}`, where ? `In: ${where}` : '', `Link: ${url}`].filter(Boolean).join('\n'),
  });
  return (
    <>
      {yours.length ? (
        <div>
          <Heading>{t('side.lists.yours')}</Heading>
          <ul>
            {yours.map(l => (
              <Row
                key={`yours-${l.id}`}
                title={l.name}
                meta={l.note}
                url={l.url}
                ask={listAsk(l.name, l.url, l.note)}
                onAsk={onAsk}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {spaces.map(space => (
        <div key={space.id}>
          <Heading>
            {space.name} · {space.lists.length}
          </Heading>
          <ul>
            {space.lists.map(l => (
              <Row
                key={l.id}
                title={l.name}
                meta={l.folder ?? undefined}
                url={l.url}
                ask={listAsk(l.name, l.url, [space.name, l.folder].filter(Boolean).join(' / '))}
                onAsk={onAsk}
              />
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

function Quality({ data, query, onAsk }: { data: PanelData['quality']; query: string; onAsk: Ask }) {
  const shown = matching(data.clients, query, c => [c.name, c.stage, c.summary]);
  return (
    <>
      <p className="px-2 pt-1 text-[11px] text-nb-muted">
        {t('side.quality.mode', {
          mode: data.mode,
          open: data.summary.openClients,
          problems: data.summary.openProblems,
        })}
      </p>
      {!shown.length ? <Empty filtered={!!query} /> : null}
      <ul>
        {shown.map(c => (
          <Row
            key={c.id}
            title={c.name}
            meta={c.stage}
            detail={c.summary}
            badge={
              c.clear ? (
                <Badge tone="green">{t('side.quality.clear')}</Badge>
              ) : c.open ? (
                <Badge tone="amber">{t('side.quality.open', { count: c.open })}</Badge>
              ) : null
            }
            url={c.url}
            ask={{
              text: t('side.ask.quality', { name: c.name }),
              title: `${c.name} · Quality checks`,
              url: c.url,
              details: [
                `Quality Checks: ${c.name}`,
                `Stage: ${c.stage}`,
                c.clear ? 'Clear: no open problems' : `Open problems: ${c.open}`,
                c.summary ? `Summary: ${c.summary}` : '',
                `Link: ${c.url}`,
              ]
                .filter(Boolean)
                .join('\n'),
            }}
            onAsk={onAsk}
          />
        ))}
      </ul>
    </>
  );
}

const LEVEL = {
  risk: ['red', 'side.churn.risk'],
  watch: ['amber', 'side.churn.watch'],
  ok: ['green', 'side.churn.ok'],
} as const;

function Churn({ data, query, onAsk }: { data: PanelData['churn']; query: string; onAsk: Ask }) {
  const shown = matching(data.clients, query, c => [c.name, c.verdict, c.csm, c.level]);
  return (
    <>
      <p className="px-2 pt-1 text-[11px] text-nb-muted">{t('side.churn.counts', data.counts)}</p>
      {!shown.length ? <Empty filtered={!!query} /> : null}
      <ul>
        {shown.map(c => {
          const level = c.level ? LEVEL[c.level] : null;
          return (
            <Row
              key={c.id}
              title={c.name}
              meta={c.csm ?? undefined}
              detail={c.verdict}
              badge={
                level ? (
                  <Badge tone={level[0]}>{t(level[1])}</Badge>
                ) : (
                  <Badge tone="grey">{t('side.churn.unchecked')}</Badge>
                )
              }
              url={c.url}
              ask={{
                text: t('side.ask.churn', { name: c.name }),
                title: `${c.name} · Churn risk`,
                url: c.url,
                details: [
                  `Churn risk: ${c.name}`,
                  `Level: ${c.level ?? 'not checked'}`,
                  c.csm ? `CSM: ${c.csm}` : '',
                  c.verdict ? `Verdict: ${c.verdict}` : '',
                  `Link: ${c.url}`,
                ]
                  .filter(Boolean)
                  .join('\n'),
              }}
              onAsk={onAsk}
            />
          );
        })}
      </ul>
    </>
  );
}

const VIDEO_STATUS = {
  queued: { tone: 'grey', label: 'side.videos.queued' },
  rendering: { tone: 'blue', label: 'side.videos.rendering' },
  done: { tone: 'green', label: 'side.videos.done' },
  failed: { tone: 'red', label: 'side.videos.failed' },
} as const satisfies Record<PanelVideoJob['status'], { tone: 'grey' | 'blue' | 'green' | 'red'; label: MessageKey }>;

/** The Videos view (exported for its tests): what's new, what waits for a review, and a folder per client. */
export function Videos({
  data,
  query,
  onChanged,
  onRevise,
}: {
  data: PanelData['videos'];
  query: string;
  onChanged: (job: PanelVideoJob) => void;
  /** "Request changes" opens a chat about the video; without it, the quick form is the only way. */
  onRevise?: (job: PanelVideoJob) => void;
}) {
  // What's new and Unreviewed start open, client folders closed.
  const [folds, setFolds] = useState<Record<string, boolean>>({ new: true, unreviewed: true });
  const shown = matching(data.jobs, query, job => [
    job.client,
    job.by,
    job.style,
    job.voice,
    job.source.ref,
    job.status,
    ...(job.versions ?? []).map(v => v.note),
  ]);
  if (!shown.length) return <Empty filtered={data.jobs.length > 0} />;
  const sections = videoSections(shown);
  const toggle = (key: string) => setFolds(f => ({ ...f, [key]: !f[key] }));
  const list = (jobs: PanelVideoJob[], place: string) => (
    <ul className="flex flex-col gap-1">
      {jobs.map(job => (
        <VideoJob
          key={`${place}:${job.rootId ?? job.id}`}
          job={job}
          canReview={data.canReview}
          onChanged={onChanged}
          onRevise={onRevise}
        />
      ))}
    </ul>
  );
  const count = (n: number) => (n === 1 ? t('side.videos.countOne') : t('side.videos.countMany', { count: String(n) }));
  return (
    <div className="flex flex-col gap-2">
      <Fold
        id="new"
        title={t('side.videos.sectionNew')}
        meta={sections.fresh.length ? count(sections.fresh.length) : t('side.videos.nothingNew')}
        open={!!folds.new}
        onToggle={() => toggle('new')}>
        {sections.fresh.length ? list(sections.fresh, 'new') : null}
      </Fold>
      <Fold
        id="unreviewed"
        title={t('side.videos.sectionUnreviewed')}
        meta={sections.unreviewed.length ? count(sections.unreviewed.length) : t('side.videos.allReviewed')}
        open={!!folds.unreviewed}
        onToggle={() => toggle('unreviewed')}>
        {sections.unreviewed.length ? list(sections.unreviewed, 'unreviewed') : null}
      </Fold>
      <h3 className="px-2 pt-1 text-xs font-semibold uppercase tracking-wide text-nb-muted">
        {t('side.videos.clients')}
      </h3>
      {sections.clients.map(c => (
        <Fold
          key={c.key}
          id={`client:${c.key}`}
          folder
          title={c.name ?? t('side.videos.noClient')}
          meta={[
            count(c.jobs.length),
            c.unreviewed ? t('side.videos.unreviewedCount', { count: String(c.unreviewed) }) : null,
            c.inProgress ? t('side.videos.inProgressCount', { count: String(c.inProgress) }) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          open={!!folds[`client:${c.key}`]}
          onToggle={() => toggle(`client:${c.key}`)}>
          {list(c.jobs, `client:${c.key}`)}
        </Fold>
      ))}
    </div>
  );
}

/** A section, or a client's folder: a heading that opens and closes it, with its count. */
function Fold({
  id,
  title,
  meta,
  open: isOpen,
  onToggle,
  folder = false,
  children,
}: {
  id: string;
  title: string;
  meta: string;
  open: boolean;
  onToggle: () => void;
  folder?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={folder ? 'rounded-xl border border-nb-border/60' : ''} data-video-section={id}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-nb-surface">
        <ChevronIcon size={12} className={`shrink-0 text-nb-muted transition-transform ${isOpen ? 'rotate-90' : ''}`} />
        <span className={`min-w-0 truncate text-sm ${folder ? 'font-medium' : 'font-semibold'} text-nb-fg`}>
          {title}
        </span>
        <span className="ml-auto shrink-0 text-[11px] text-nb-muted">{meta}</span>
      </button>
      {isOpen ? <div className={folder ? 'px-1 pb-1' : ''}>{children}</div> : null}
    </section>
  );
}

/** "Style pop → karaoke · Voice John → Rachel": a revision's switches. */
function changesText(changes: PanelVideoVersion['changes']): string {
  if (!changes) return '';
  return [
    changes.style ? t('side.videos.changeStyle', { from: changes.style.from, to: changes.style.to }) : null,
    changes.voice ? t('side.videos.changeVoice', { from: changes.voice.from, to: changes.voice.to }) : null,
    changes.script ? t('side.videos.changeScript', { to: changes.script.to }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

const FIELD =
  'w-full rounded-md border border-nb-border/70 bg-nb-bg px-2 py-1 text-xs text-nb-fg focus:outline-none focus:ring-1 focus:ring-nb-accent';

/** "Request changes": what should change, and optionally another style, voice or approved script. Regenerates it. */
function RevisionForm({
  job,
  onDone,
  onCancel,
}: {
  job: PanelVideoJob;
  onDone: (job: PanelVideoJob) => void;
  onCancel: () => void;
}) {
  const [options, setOptions] = useState<ReviseOptions | null>(null);
  const [note, setNote] = useState('');
  const [style, setStyle] = useState('');
  const [voice, setVoice] = useState('');
  const [script, setScript] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readReviseOptions(job.id, controller.signal)
      .then(setOptions)
      .catch((e: Error) => {
        if (!controller.signal.aborted) setFailure(e.message);
      });
    return () => controller.abort();
  }, [job.id]);
  const send = async () => {
    setBusy(true);
    setFailure(null);
    try {
      onDone(
        await requestRevision(job.id, {
          note,
          ...(style ? { style } : {}),
          ...(voice ? { voice } : {}),
          ...(script ? { script_task_id: script } : {}),
        }),
      );
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const current = options?.current ?? { style: job.style, voice: job.voice };
  return (
    <form
      className="mt-2 flex flex-col gap-1.5 rounded-lg border border-nb-border/60 p-2"
      onSubmit={e => {
        e.preventDefault();
        void send();
      }}
      data-video-revise-form>
      <label className="flex flex-col gap-1 text-[11px] text-nb-muted">
        {t('side.videos.whatChange')}
        <textarea
          value={note}
          onChange={e => setNote(e.target.value)}
          rows={3}
          maxLength={600}
          required
          className={FIELD}
          data-video-revise-note
        />
      </label>
      <div className="grid grid-cols-3 gap-1">
        <select
          value={style}
          onChange={e => setStyle(e.target.value)}
          aria-label={t('side.videos.style')}
          className={FIELD}
          data-video-revise-style>
          <option value="">{t('side.videos.keepStyle', { style: current.style })}</option>
          {(options?.styles ?? [])
            .filter(o => o.name !== current.style)
            .map(o => (
              <option key={o.name} value={o.name} title={o.description}>
                {o.name}
              </option>
            ))}
        </select>
        <select
          value={voice}
          onChange={e => setVoice(e.target.value)}
          aria-label={t('side.videos.voice')}
          className={FIELD}
          data-video-revise-voice>
          <option value="">{t('side.videos.keepVoice', { voice: current.voice })}</option>
          {(options?.voices ?? [])
            .filter(v => v.name !== current.voice)
            .map(v => (
              <option key={v.id} value={v.name}>
                {v.name}
              </option>
            ))}
        </select>
        <select
          value={script}
          onChange={e => setScript(e.target.value)}
          aria-label={t('side.videos.script')}
          disabled={!options?.scripts.length}
          className={FIELD}
          data-video-revise-script>
          <option value="">{t('side.videos.keepScript')}</option>
          {(options?.scripts ?? []).map(sc => (
            <option key={sc.taskId} value={sc.taskId}>
              {t('side.videos.scriptWords', { title: sc.title, words: String(sc.words) })}
            </option>
          ))}
        </select>
      </div>
      {options?.scriptsProblem ? <p className="text-[11px] text-nb-muted">{options.scriptsProblem}</p> : null}
      <span className="flex gap-1">
        <button
          type="submit"
          disabled={busy || note.trim().length < 3}
          className="rounded-md bg-nb-accent px-2 py-1 text-xs text-white disabled:cursor-not-allowed disabled:opacity-50"
          data-video-revise-send>
          {busy ? t('side.videos.sending') : t('side.videos.regenerate')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-md px-2 py-1 text-xs text-nb-muted hover:bg-nb-bg">
          {t('side.videos.cancel')}
        </button>
      </span>
      {failure ? (
        <p role="alert" className="text-xs text-red-500">
          {failure}
        </p>
      ) : null}
    </form>
  );
}

/** Every version of the video, oldest first: what was asked to change, by whom, and what came of it. */
function RevisionLog({ job }: { job: PanelVideoJob }) {
  const [open, setOpen] = useState(false);
  const versions = job.versions ?? [];
  if (versions.length < 2) return null;
  return (
    <div className="mt-1" data-video-revisions>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="text-[11px] text-nb-accent hover:underline">
        {t('side.videos.revisions', { count: String(versions.length - 1) })}
      </button>
      {open ? (
        <ol className="mt-1 flex flex-col gap-1 border-l border-nb-border/70 pl-2">
          {versions.map(v => (
            <li key={v.id} className="text-[11px] text-nb-muted" data-video-version={v.version}>
              <span className="text-nb-fg">v{v.version}</span> ·{' '}
              {v.version === 1 ? t('side.videos.firstVersion') : t('side.videos.askedBy', { name: v.by ?? '—' })} ·{' '}
              {t(VIDEO_STATUS[v.status]?.label ?? VIDEO_STATUS.failed.label)}
              {v.note ? <span className="block whitespace-pre-wrap break-words text-nb-fg">“{v.note}”</span> : null}
              {v.changes ? <span className="block">{changesText(v.changes)}</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function VideoJob({
  job,
  canReview,
  onChanged,
  onRevise,
}: {
  job: PanelVideoJob;
  canReview: boolean;
  onChanged: (job: PanelVideoJob) => void;
  onRevise?: (job: PanelVideoJob) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [revising, setRevising] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const files = playableFiles(job);
  const player = files.find(f => f.play);
  const status = VIDEO_STATUS[job.status] ?? VIDEO_STATUS.failed;
  // An older Command Center sends no canRevise: its "Needs changes" is only a label, as before.
  const revisions = job.canRevise !== undefined;
  const decide = async (decision: 'approved' | 'needs_changes') => {
    setBusy(true);
    setFailure(null);
    try {
      onChanged(await reviewVideo(job.id, decision));
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const meta = [
    job.style,
    job.voice,
    job.sizes.map(sizeLabel).join(' '),
    askedLabel(job.createdAt),
    job.mine ? null : job.by,
  ]
    .filter(Boolean)
    .join(' · ');
  const button =
    'rounded-md border border-nb-border/70 px-2 py-0.5 text-[11px] transition-colors hover:bg-nb-bg disabled:cursor-not-allowed disabled:opacity-50';
  const showApprove = canReview && job.status === 'done';
  const showRevise = revisions ? !!job.canRevise && !revising : canReview && job.status === 'done';
  const src = player?.play ?? null;
  return (
    <li className="rounded-xl p-2 hover:bg-nb-surface" data-video={job.id}>
      <div className="flex gap-2.5">
        <VideoThumb
          src={src}
          open={playing && !!src}
          onToggle={() => setPlaying(p => !p)}
          working={job.status === 'queued' || job.status === 'rendering'}
        />
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-nb-fg">
              {job.client ?? t('side.videos.noClient')}
            </span>
            {(job.version ?? 1) > 1 ? <Badge tone="blue">v{job.version}</Badge> : null}
            <Badge tone={status.tone}>{t(status.label)}</Badge>
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-nb-muted">{meta}</span>
          {job.status === 'failed' && job.error ? (
            <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-xs text-red-500" title={job.error}>
              {job.error}
            </p>
          ) : null}
          {files.length ? (
            <span className="mt-1 flex flex-wrap items-center gap-1">
              {files.map(f => (
                <button
                  key={f.size}
                  type="button"
                  onClick={() => open(f.url)}
                  data-video-file={f.size}
                  className="rounded-md px-1.5 py-0.5 text-[11px] text-nb-accent hover:bg-nb-bg">
                  {t('side.videos.file', { size: sizeLabel(f.size) })}
                </button>
              ))}
              {job.review !== 'none' ? (
                <Badge tone={job.review === 'approved' ? 'green' : 'amber'}>
                  {t(job.review === 'approved' ? 'side.videos.approved' : 'side.videos.needsChanges')}
                </Badge>
              ) : null}
            </span>
          ) : null}
          {showApprove || showRevise ? (
            <span className="mt-1 flex flex-wrap gap-1">
              {showApprove ? (
                <button
                  type="button"
                  disabled={busy || job.review === 'approved'}
                  onClick={() => void decide('approved')}
                  data-video-approve
                  className={button}>
                  {t('side.videos.approve')}
                </button>
              ) : null}
              {showRevise ? (
                revisions ? (
                  <>
                    {/* A chat about the change (2026-12-01); the quick form stays for a simple switch. */}
                    {onRevise ? (
                      <button type="button" onClick={() => onRevise(job)} data-video-request-changes className={button}>
                        {t('side.videos.requestChanges')}
                      </button>
                    ) : null}
                    <button type="button" onClick={() => setRevising(true)} data-video-quick-change className={button}>
                      {t(onRevise ? 'side.videos.quickChange' : 'side.videos.requestChanges')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy || job.review === 'needs_changes'}
                    onClick={() => void decide('needs_changes')}
                    data-video-changes
                    className={button}>
                    {t('side.videos.needsChanges')}
                  </button>
                )
              ) : null}
            </span>
          ) : null}
          <RevisionLog job={job} />
        </div>
      </div>
      {playing && src ? (
        // Opened from the picture: the full player under the card, playing. The render machine burns the captions into
        // the ad itself; there is no separate caption file to add.
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <video
          src={src}
          controls
          autoPlay
          preload="metadata"
          className="mt-2 max-h-80 w-full rounded-lg bg-black"
          data-video-player
        />
      ) : null}
      {revising ? (
        <RevisionForm
          job={job}
          onCancel={() => setRevising(false)}
          onDone={next => {
            setRevising(false);
            onChanged(next);
          }}
        />
      ) : null}
      {failure ? (
        <p role="alert" className="mt-1 text-xs text-red-500">
          {failure}
        </p>
      ) : null}
    </li>
  );
}

/**
 * The link the card's picture shows: the video half a second in, since an ad often opens on a black frame. The
 * `#t=` part never reaches the server, so a signed link stays valid.
 */
export function stillOf(src: string): string {
  const url = new URL(src);
  url.hash = 't=0.5';
  return url.toString();
}

/**
 * The card's small picture (exported for its tests): the video's first frame with a play mark. Pressing it opens the
 * full player under the card, and closes it again (Aaron 2026-12-01: the cards were so tall only one fit). With nothing
 * to watch yet it is an empty frame, which pulses while the video is being made.
 */
export function VideoThumb({
  src,
  open: isOpen,
  onToggle,
  working = false,
}: {
  src: string | null;
  open: boolean;
  onToggle: () => void;
  working?: boolean;
}) {
  if (!src) {
    return (
      <span
        aria-hidden
        className={`min-h-10 w-10 shrink-0 self-stretch rounded-md bg-nb-bg/70 ${working ? 'animate-pulse' : ''}`}
        data-video-thumb="empty"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={isOpen}
      aria-label={t(isOpen ? 'side.videos.closePlayer' : 'side.videos.play')}
      className={`group relative h-[71px] w-10 shrink-0 overflow-hidden rounded-md bg-black focus:outline-none focus-visible:ring-1 focus-visible:ring-nb-accent ${isOpen ? 'ring-1 ring-nb-accent' : ''}`}
      data-video-thumb>
      {/* A still: muted, no controls, never focused; the button carries the label. */}
      <video
        src={stillOf(src)}
        muted
        playsInline
        preload="metadata"
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none h-full w-full object-cover"
      />
      <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-white transition-colors group-hover:bg-black/45">
        {isOpen ? <CloseIcon size={14} /> : <PlayIcon size={14} />}
      </span>
    </button>
  );
}
