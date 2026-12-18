// The Automations view (Aaron 2026-12-17: "a page inside the Bash AI console or panel to store the information of the
// automations being set: the instructions, the schedule"): the results to look at first, then every automation with
// what it does, when, and what it may do on its own. A result opens here: what it found, the pages it wrote, what it
// did, and the changes that wait, each with exactly what would be sent and Approve or Skip. Opening a result reads it,
// which takes it off the number on Bash AI's icon; one with a change waiting counts until that is answered.
//
// Command Center keeps and runs all of it (src/store/automations.ts). A new one and a change to what one does are made
// in the chat, where Bash AI asks what is missing; the buttons here start that.
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
  answerRunAction,
  automationNewsStorage,
  changeAutomation,
  chooseActions,
  deleteAutomation,
  markAllRead,
  markRunRead,
  readAutomationNews,
  readAutomationRun,
  readAutomations,
} from '@src/store/automations';
import type { Automation, AutomationRun, AutomationRunAction, AutomationRunRow } from '@src/store/automations';
import { commandCenterStorage } from '@src/store/command-center';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import {
  AutomationIcon,
  CheckIcon,
  ChevronIcon,
  LinkIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RestartIcon,
  SpinnerIcon,
  TrashIcon,
} from '@src/ui/icons';
import { ActionChoices } from './ActionChoices';
import { actionName, actionStateKey, askAbout, askToChange, canApprove, newResults, stateOf } from './automations-view';
import { Markdown } from './Markdown';
import { plain, plainLines } from './plain';
import type { SideAsk } from './side-view';

/** While a run goes: Command Center is asked again this often, only with this view open. */
const POLL_MS = 5_000;

const wordsOf = (error: unknown) =>
  error instanceof Error && error.message ? error.message : t('automations.failedToLoad');
const openPage = (url: string) => void chrome.tabs.create({ url });

export function AutomationsView({ onAsk }: { onAsk: (ask: SideAsk) => void }) {
  const signedIn = useStorage(commandCenterStorage, null) !== null;
  const news = useStorage(automationNewsStorage, null);
  const [list, setList] = useState<Automation[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  /** The result in view, over the list. */
  const [runId, setRunId] = useState<string | null>(null);
  /** The automation opened in the list. */
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await readAutomations());
      setError('');
    } catch (problem) {
      setError(wordsOf(problem));
    } finally {
      setLoading(false);
    }
  }, []);
  // Read when the view opens, and again when the number on the icon changes (a run ended, a result was read).
  useEffect(() => {
    if (signedIn) void load();
  }, [load, signedIn, news?.count, news?.running]);
  const running = !!list?.some(a => a.running);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void readAutomationNews().then(load, () => undefined), POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const run = async (key: string, work: () => Promise<{ automations: Automation[] } | void>) => {
    setBusy(key);
    setError('');
    try {
      const answer = await work();
      if (answer) setList(answer.automations);
      await readAutomationNews();
    } catch (problem) {
      setError(wordsOf(problem));
    } finally {
      setBusy(null);
    }
  };

  if (!signedIn) return <p className="px-3 py-4 text-sm text-nb-muted">{t('automations.signIn')}</p>;
  if (runId) return <Result id={runId} onBack={() => setRunId(null)} onAsk={onAsk} />;

  const results = newResults(list ?? []);
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b border-nb-border/60 px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t('rail.automations')}</h2>
        <button
          type="button"
          onClick={() => onAsk({ text: t('automations.newText'), title: '', url: null, details: null })}
          className="flex cursor-pointer items-center gap-1 rounded-lg bg-nb-accent px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-nb-accent-strong">
          <PlusIcon size={13} />
          {t('automations.new')}
        </button>
        <button
          type="button"
          aria-label={t('side.refresh')}
          title={t('side.refresh')}
          disabled={loading}
          onClick={() => {
            setLoading(true);
            void readAutomationNews().catch(() => undefined);
            void load();
          }}
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-nb-muted transition-colors hover:bg-nb-surface hover:text-nb-fg disabled:cursor-not-allowed disabled:opacity-50">
          {loading ? <SpinnerIcon size={14} className="animate-spin" /> : <RestartIcon size={14} />}
        </button>
      </div>
      {error ? <Problem>{error}</Problem> : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {results.length ? (
          <div className="border-b border-nb-border/60 pb-2" data-new-results={results.length}>
            <div className="flex items-baseline gap-2 px-3 pb-1 pt-3">
              <h3 className="flex-1 text-[11px] font-semibold text-nb-muted">{t('automations.results')}</h3>
              {results.some(r => r.run.unread) ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void run('read-all', markAllRead)}
                  className="cursor-pointer text-[11px] text-nb-link hover:underline disabled:cursor-not-allowed disabled:opacity-50">
                  {t('automations.markAll')}
                </button>
              ) : null}
            </div>
            <ul>
              {results.map(r => (
                <ResultRow key={r.run.id} run={r.run} title={r.automation.title} onOpen={() => setRunId(r.run.id)} />
              ))}
            </ul>
          </div>
        ) : null}
        {list?.length ? (
          <ul className="flex flex-col gap-2 p-3">
            {list.map(a => (
              <Item
                key={a.id}
                automation={a}
                open={openId === a.id}
                busy={busy}
                onToggle={() => setOpenId(current => (current === a.id ? null : a.id))}
                onRun={run}
                onOpenRun={setRunId}
                onChange={() => onAsk(askToChange(a, t('automations.changeText', { title: a.title })))}
              />
            ))}
          </ul>
        ) : list || error ? (
          list ? (
            <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
              <span className="flex size-11 items-center justify-center rounded-2xl bg-nb-surface text-nb-muted">
                <AutomationIcon size={20} />
              </span>
              <p className="text-sm text-nb-muted">{t('automations.empty')}</p>
            </div>
          ) : null
        ) : (
          <p className="px-3 py-4 text-sm text-nb-muted">{t('side.loading')}</p>
        )}
      </div>
    </section>
  );
}

function Item({
  automation: a,
  open,
  busy,
  onToggle,
  onRun,
  onOpenRun,
  onChange,
}: {
  automation: Automation;
  open: boolean;
  busy: string | null;
  onToggle: () => void;
  onRun: (key: string, work: () => Promise<{ automations: Automation[] }>) => Promise<void>;
  onOpenRun: (id: string) => void;
  onChange: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const state = stateOf(a);
  const off = busy !== null;
  const tone = {
    running: 'bg-nb-accent/15 text-nb-accent',
    active: 'bg-green-500/15 text-green-700 dark:text-green-400',
    paused: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
    done: 'bg-nb-surface text-nb-muted',
  }[state];
  return (
    <li data-automation={a.id} className="rounded-xl border border-nb-border/60 bg-nb-bg">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-start gap-2 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-nb-surface/50">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-nb-fg">{plain(a.title)}</span>
          <span className="block text-xs text-nb-muted">{a.when}</span>
          {a.nextRun ? (
            <span className="block text-[11px] text-nb-muted">{t('automations.next', { when: a.nextRun })}</span>
          ) : null}
        </span>
        <span
          className={`mt-0.5 flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${tone}`}>
          {state === 'running' ? <SpinnerIcon size={10} className="animate-spin" /> : null}
          {t(`automations.status.${state}`)}
        </span>
        <ChevronIcon size={14} className={`mt-1 text-nb-muted transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t border-nb-border/60 p-3">
          <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-xs text-nb-fg">
            {plainLines(a.instructions)}
          </p>
          {a.actions.length ? (
            <ActionChoices
              actions={a.actions}
              choices={a.actions.map(x => x.choice)}
              disabled={off}
              onChoose={(index, choice) =>
                void onRun(`choose:${a.id}`, () =>
                  chooseActions(
                    a.id,
                    a.actions.map((x, i) => (i === index ? choice : x.choice)),
                  ),
                )
              }
            />
          ) : null}
          {a.alsoClickup ? <p className="text-[11px] text-nb-muted">{t('automations.alsoClickup')}</p> : null}
          {deleting ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-nb-fg">{t('automations.deleteSure')}</span>
              <SmallButton
                danger
                disabled={off}
                onClick={() => void onRun(`delete:${a.id}`, () => deleteAutomation(a.id))}>
                {t('automations.delete')}
              </SmallButton>
              <SmallButton disabled={off} onClick={() => setDeleting(false)}>
                {t('common.cancel')}
              </SmallButton>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <SmallButton
                disabled={off || a.running}
                onClick={() => void onRun(`run:${a.id}`, () => changeAutomation(a.id, 'run'))}>
                <PlayIcon size={12} />
                {t('automations.run')}
              </SmallButton>
              {a.status === 'active' ? (
                <SmallButton
                  disabled={off}
                  onClick={() => void onRun(`pause:${a.id}`, () => changeAutomation(a.id, 'pause'))}>
                  <PauseIcon size={12} />
                  {t('automations.pause')}
                </SmallButton>
              ) : a.status === 'paused' ? (
                <SmallButton
                  disabled={off}
                  onClick={() => void onRun(`resume:${a.id}`, () => changeAutomation(a.id, 'resume'))}>
                  <RestartIcon size={12} />
                  {t('automations.resume')}
                </SmallButton>
              ) : null}
              <SmallButton disabled={off} onClick={onChange}>
                <PencilIcon size={12} />
                {t('automations.change')}
              </SmallButton>
              <SmallButton disabled={off} onClick={() => setDeleting(true)}>
                <TrashIcon size={12} />
                {t('automations.delete')}
              </SmallButton>
            </div>
          )}
          {a.runs.length ? (
            <div className="-mx-3 -mb-3 border-t border-nb-border/60 pb-2">
              <h3 className="px-3 pb-1 pt-2.5 text-[11px] font-semibold text-nb-muted">{t('automations.history')}</h3>
              <ul>
                {a.runs.map(r => (
                  <ResultRow key={r.id} run={r} onOpen={() => onOpenRun(r.id)} />
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** One result: when, its first words, and whether it is unread or waits for the person. */
function ResultRow({ run, title, onOpen }: { run: AutomationRunRow; title?: string; onOpen: () => void }) {
  const running = run.status === 'running';
  return (
    <li>
      <button
        type="button"
        data-run={run.id}
        onClick={onOpen}
        className="flex w-full cursor-pointer items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-nb-surface">
        <span
          aria-hidden
          className={`mt-1.5 size-1.5 shrink-0 rounded-full ${run.unread ? 'bg-red-600' : 'bg-transparent'}`}
        />
        <span className="min-w-0 flex-1">
          {title ? <span className="block truncate text-sm font-medium text-nb-fg">{plain(title)}</span> : null}
          <span className="block text-[11px] text-nb-muted">{run.when}</span>
          {run.status === 'failed' ? (
            <span className="block text-[11px] font-medium text-red-600 dark:text-red-400">
              {t('automations.notFinished')}
            </span>
          ) : null}
          {run.peek ? <span className="mt-0.5 line-clamp-2 text-xs text-nb-fg">{plain(run.peek)}</span> : null}
          {run.waiting ? (
            <span className="mt-1 inline-block rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
              {t('automations.waiting', { n: run.waiting })}
            </span>
          ) : null}
        </span>
        {running ? <SpinnerIcon size={13} className="mt-1 animate-spin text-nb-accent" /> : null}
      </button>
    </li>
  );
}

function Result({ id, onBack, onAsk }: { id: string; onBack: () => void; onAsk: (ask: SideAsk) => void }) {
  const [run, setRun] = useState<AutomationRun | null>(null);
  const [error, setError] = useState('');
  const [answering, setAnswering] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const read = await readAutomationRun(id);
      setRun(read);
      setError('');
      if (read.status !== 'running' && read.unread) await markRunRead(id);
    } catch (problem) {
      setError(wordsOf(problem));
    }
  }, [id]);
  useEffect(() => void load(), [load]);
  const running = run?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const answer = async (action: AutomationRunAction, approve: boolean) => {
    setAnswering(action.id);
    setError('');
    try {
      const next = await answerRunAction(action.id, approve);
      setRun(current =>
        current ? { ...current, actions: current.actions.map(a => (a.id === next.id ? next : a)) } : current,
      );
      await readAutomationNews();
    } catch (problem) {
      // Answered in another window, say: what is true now is shown.
      await load();
      setError(wordsOf(problem));
    } finally {
      setAnswering(null);
    }
  };

  const waiting = run?.actions.filter(a => a.status === 'waiting') ?? [];
  const settled = run?.actions.filter(a => a.status !== 'waiting') ?? [];
  return (
    <section className="flex min-h-0 flex-1 flex-col" data-result={id}>
      <div className="flex items-center gap-1.5 border-b border-nb-border/60 p-2">
        <button
          type="button"
          aria-label={t('automations.back')}
          title={t('automations.back')}
          onClick={onBack}
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-nb-muted transition-colors hover:bg-nb-surface hover:text-nb-fg">
          <ChevronIcon size={15} className="rotate-180" />
        </button>
        <span className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{run ? plain(run.title) : t('rail.automations')}</h2>
          {run ? <p className="truncate text-[11px] text-nb-muted">{run.when}</p> : null}
        </span>
        {run && !running ? (
          <button
            type="button"
            onClick={() => onAsk(askAbout(run, t('automations.askText', { title: run.title })))}
            className="shrink-0 cursor-pointer rounded-lg border border-nb-border/70 px-2.5 py-1.5 text-xs font-medium text-nb-fg transition-colors hover:bg-nb-surface">
            {t('side.ask')}
          </button>
        ) : null}
      </div>
      {error ? <Problem>{error}</Problem> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {!run ? (
          error ? null : (
            <p className="text-sm text-nb-muted">{t('side.loading')}</p>
          )
        ) : running ? (
          <p className="flex items-center gap-2 text-sm text-nb-muted">
            <SpinnerIcon size={14} className="animate-spin" />
            {t('automations.status.running')}
          </p>
        ) : (
          <>
            {run.error ? (
              <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
                <span className="font-medium">{t('automations.notFinished')}</span> {plain(run.error)}
              </p>
            ) : null}
            {waiting.length ? (
              <div className="flex flex-col gap-2">
                <h3 className="text-[11px] font-semibold text-nb-muted">{t('automations.waitingTitle')}</h3>
                {waiting.map(action => (
                  <div
                    key={action.id}
                    data-waiting={action.id}
                    className="flex flex-col gap-2 rounded-xl border-2 border-amber-400 bg-nb-bg p-3 dark:border-amber-600">
                    <p className="text-sm font-medium">{plain(action.label)}</p>
                    <Lines action={action} />
                    <div className="flex gap-2">
                      <SmallButton main disabled={answering !== null} onClick={() => void answer(action, true)}>
                        {answering === action.id ? <SpinnerIcon size={12} className="animate-spin" /> : null}
                        {t('automations.approve')}
                      </SmallButton>
                      <SmallButton disabled={answering !== null} onClick={() => void answer(action, false)}>
                        {t('automations.skip')}
                      </SmallButton>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            {run.result ? <Markdown text={run.result} /> : null}
            {run.pages.length ? (
              <ul className="flex flex-col gap-1">
                {run.pages.map(page => (
                  <li key={page.id}>
                    <button
                      type="button"
                      onClick={() => openPage(page.url)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg bg-nb-surface px-2.5 py-2 text-left text-xs font-medium text-nb-link hover:underline">
                      <LinkIcon size={13} />
                      <span className="min-w-0 truncate">{plain(page.title)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {settled.length ? (
              <ul className="flex flex-col gap-1.5">
                {settled.map(action => (
                  <Settled
                    key={action.id}
                    action={action}
                    busy={answering !== null}
                    onRetry={() => void answer(action, true)}
                  />
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

/** Exactly what a change sends or sets. */
function Lines({ action }: { action: AutomationRunAction }) {
  return (
    <dl className="flex flex-col gap-1.5 text-xs">
      {action.lines.map((line, i) => (
        <div key={i}>
          <dt className="text-[11px] text-nb-muted">{plain(line.label)}</dt>
          <dd className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-nb-fg">
            {plainLines(line.value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A change that happened, was skipped or did not work; opened, what it sent and what came back. */
function Settled({ action, busy, onRetry }: { action: AutomationRunAction; busy: boolean; onRetry: () => void }) {
  const [open, setOpen] = useState(false);
  const bad = action.status === 'failed' || action.status === 'unsure';
  return (
    <li className="rounded-lg border border-nb-border/60" data-settled={action.status}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-nb-surface/50">
        {action.status === 'done' ? <CheckIcon size={13} className="text-green-600 dark:text-green-400" /> : null}
        <span className="min-w-0 flex-1">
          <span className="block text-nb-fg">{plain(actionName(action))}</span>
          <span className="block text-[11px] text-nb-muted">{plain(action.label)}</span>
        </span>
        <span
          className={`shrink-0 text-[11px] ${
            bad
              ? 'text-red-600 dark:text-red-400'
              : action.status === 'queued'
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-nb-muted'
          }`}>
          {t(actionStateKey(action))}
        </span>
        <ChevronIcon size={13} className={`text-nb-muted transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open || bad || action.status === 'queued' ? (
        <div className="flex flex-col gap-2 border-t border-nb-border/60 px-2.5 py-2">
          {open ? <Lines action={action} /> : null}
          {action.result ? (
            <div className="text-xs">
              <Markdown text={action.result} />
            </div>
          ) : null}
          {canApprove(action) ? (
            <div>
              <SmallButton disabled={busy} onClick={onRetry}>
                {t('automations.retry')}
              </SmallButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mx-3 mt-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
      {children}
    </p>
  );
}

function SmallButton({
  main,
  danger,
  disabled,
  onClick,
  children,
}: {
  main?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const look = main
    ? 'bg-nb-accent text-white hover:bg-nb-accent-strong'
    : danger
      ? 'bg-red-600 text-white hover:bg-red-700'
      : 'border border-nb-border/70 text-nb-fg hover:bg-nb-surface';
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${look}`}>
      {children}
    </button>
  );
}
