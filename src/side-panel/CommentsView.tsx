// The Comments view (Aaron 2026-12-08: "a Markup clone … inside Bash AI"; "the checklist should be on Bash AI"): the
// checklist of page comments. Add comment turns the page into a picker (the layer on the page does the rest); the
// list shows this page's comments, the ones sent to the person (For me, by page), the ones they made or sent on (From
// me, by the teammate each is for), or everyone's by teammate for a role that sees all (Aaron 2026-12-09: "how do we
// group items to be assigned to a specific staff member?"). The view opens on For me when something new was sent to
// the person since they last looked, which also takes the dot off the rail's Comments icon. A row opens its page and
// flashes its pin. Picked rows can be sent to a teammate (their checklist, and a
// message in their Discord 1-on-1 channel), shared by a link with someone outside the team (pictures of each page
// with the pins numbered, taken when the link is made), or handed to the chat. A comment that has a picture shows it
// under its words: the part of the page it is on, as it looked when the comment was made (Aaron that evening: "under
// the comment section, also show the screenshot for context comparison").
//
// The worker keeps the pins on pages in step (src/extension/comments.ts); this view reads and writes Command Center
// itself and tells the worker when something changed.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  commentPagesStorage,
  commentPinsStorage,
  commentTabsStorage,
  commentsSeenStorage,
  createShare,
  pageKeyOf,
  readChecklist,
  readCommentPeople,
  readCommentPicture,
  readPageComments,
  readShares,
  removeComment,
  newForMe,
  revokeShare,
  sendComments,
  shareUrl,
  updateComment,
} from '@src/store/page-comments';
import type {
  CommentPerson,
  CommentShare,
  CommentsRefusal,
  CommentsRequest,
  PageComment,
  SentComments,
  SharePicture,
} from '@src/store/page-comments';
import { commandCenterStorage } from '@src/store/command-center';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import {
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  LinkIcon,
  MarkerIcon,
  PlusIcon,
  RestartIcon,
  SendIcon,
  SpinnerIcon,
  TrashIcon,
} from '@src/ui/icons';
import {
  byPerson,
  commentsDetails,
  commentsOfScope,
  groupByPage,
  groupByPerson,
  pageLabel,
  pinList,
  shareTitle,
  sharedPage,
  shortDay,
} from './comments-view';
import type { CommentFilter, CommentScope } from './comments-view';
import type { SideAsk } from './side-view';

type WorkerAnswer<T> = ({ ok: true } & T) | { ok: false; error?: string; code?: CommentsRefusal };

/** A request to the worker; a refusal comes back as an Error in the person's language. */
async function ask<T = Record<string, never>>(request: CommentsRequest): Promise<T> {
  const answer = (await chrome.runtime.sendMessage(request)) as WorkerAnswer<T> | undefined;
  if (answer?.ok) return answer;
  throw new Error(
    answer?.code ? t(`comments.refused.${answer.code}` as MessageKey) : answer?.error || t('comments.failed'),
  );
}

const changed = () => void ask({ type: 'kai-comments', op: 'changed' }).catch(() => undefined);
const words = (error: unknown) => (error instanceof Error && error.message ? error.message : t('comments.failed'));

type Panel =
  | { kind: 'send' }
  | { kind: 'share'; step: 'taking' | 'ready' | 'making'; pictures: SharePicture[]; missing: number[] }
  | null;

export function CommentsView({ tabId, onAsk }: { tabId: number; onAsk: (ask: SideAsk) => void }) {
  const tabs = useStorage(commentTabsStorage, { tabs: {}, tick: 0 });
  const pins = useStorage(commentPinsStorage, { show: true });
  const pages = useStorage(commentPagesStorage, null);
  const seen = useStorage(commentsSeenStorage, { forMe: null });
  const connection = useStorage(commandCenterStorage, null);
  const tab = tabs.tabs[String(tabId)] ?? null;
  const pageKey = tab?.pageKey ?? null;
  const pageUrl = tab?.url ?? '';
  const onList = pageKey !== null && pages?.pages[pageKey] !== undefined;

  const [scope, setScope] = useState<CommentScope>('page');
  const [filter, setFilter] = useState<CommentFilter>('open');
  const [mine, setMine] = useState<PageComment[]>([]);
  const [everyone, setEveryone] = useState<PageComment[]>([]);
  const [onPage, setOnPage] = useState<PageComment[]>([]);
  const [seesAll, setSeesAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  /** A row whose pin could not be shown just now. */
  const [lost, setLost] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [sent, setSent] = useState<SentComments | null>(null);
  const [shares, setShares] = useState<CommentShare[]>([]);
  const [linksOpen, setLinksOpen] = useState(false);
  const [made, setMade] = useState<{ url: string; left: number } | null>(null);
  const [copied, setCopied] = useState('');

  // The worker follows this tab from here on, and reads the list of pages again.
  useEffect(() => {
    void ask({ type: 'kai-comments', op: 'sync', tabId }).catch(() => undefined);
  }, [tabId]);
  // Something new was sent to the person since they last looked: the view opens on it.
  useEffect(() => {
    void Promise.all([commentPagesStorage.get(), commentsSeenStorage.get()]).then(([list, last]) => {
      if (newForMe(list, last.forMe)) setScope('forMe');
    });
  }, []);
  // Looking at For me is having seen what was sent so far: the rail's dot goes.
  const latestForMe = pages?.forMe?.latest ?? null;
  useEffect(() => {
    if (scope === 'forMe' && latestForMe && (!seen.forMe || latestForMe > seen.forMe)) {
      void commentsSeenStorage.set({ forMe: latestForMe });
    }
  }, [scope, latestForMe, seen.forMe]);

  const signedIn = connection !== null;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!signedIn) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const [own, all, here, links] = await Promise.all([
          readChecklist('mine', signal),
          scope === 'all' ? readChecklist('all', signal) : null,
          scope === 'page' && onList && pageUrl ? readPageComments(pageUrl, signal) : [],
          readShares(signal).catch(() => [] as CommentShare[]),
        ]);
        if (signal?.aborted) return;
        setMine(own.comments);
        setSeesAll(own.seesAll);
        if (all) setEveryone(all.comments);
        setOnPage(here);
        setShares(links);
        setError('');
      } catch (problem) {
        if (!signal?.aborted) setError(words(problem));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [signedIn, scope, onList, pageUrl],
  );
  // Read again when the scope or the page changes, and whenever a comment changed anywhere (`tick`).
  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal);
    return () => stop.abort();
  }, [load, tabs.tick]);
  useEffect(() => {
    if (scope === 'all' && !seesAll && !loading) setScope('fromMe');
  }, [scope, seesAll, loading]);

  const inScope = useMemo(
    () => commentsOfScope(scope, pageKey, { onPage, mine, everyone }),
    [scope, pageKey, onPage, mine, everyone],
  );
  const forMeOpen = useMemo(() => mine.filter(c => c.forMe && c.status === 'open').length, [mine]);
  const forMeNew = newForMe(pages, seen.forMe);
  const shown = useMemo(() => inScope.filter(c => c.status === filter), [inScope, filter]);
  const counts = useMemo(
    () => ({
      open: inScope.filter(c => c.status === 'open').length,
      done: inScope.filter(c => c.status === 'done').length,
    }),
    [inScope],
  );
  // Picked rows that left the list (done, removed, another scope) are no longer picked.
  const pickedRows = useMemo(() => shown.filter(c => picked.has(c.id)), [shown, picked]);
  const missing = useMemo(() => new Set(scope === 'page' ? (tab?.missing ?? []) : []), [scope, tab?.missing]);
  const grouped = byPerson(scope);
  // Page groups have a heading except on This page; a teammate's group says who.
  const groups = useMemo(
    () =>
      grouped
        ? groupByPerson(shown).map(g => ({
            key: `p:${g.key}`,
            title: g.person
              ? g.me
                ? t('comments.me', { name: g.person.name })
                : g.person.name
              : t('comments.forNobody'),
            sub: '',
            comments: g.comments,
          }))
        : groupByPage(shown).map(g => ({
            key: g.pageKey,
            title: scope === 'page' ? '' : g.title || pageLabel(g.url),
            sub: pageLabel(g.url),
            comments: g.comments,
          })),
    [grouped, shown, scope],
  );

  const run = async (key: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setError('');
    try {
      await work();
    } catch (problem) {
      setError(words(problem));
    } finally {
      setBusy(null);
    }
  };

  const togglePick = () =>
    run('pick', async () => {
      await ask({ type: 'kai-comments', op: 'pick', tabId, on: !tab?.picking });
    });

  const open = (comment: PageComment) =>
    run(`open:${comment.id}`, async () => {
      setLost(null);
      const answer = await ask<{ found: boolean }>({
        type: 'kai-comments',
        op: 'focus',
        tabId,
        id: comment.id,
        pageUrl: comment.pageUrl,
      });
      if (!answer.found) setLost(comment.id);
    });

  const setDone = (comment: PageComment) =>
    run(`done:${comment.id}`, async () => {
      await updateComment(comment.id, { status: comment.status === 'open' ? 'done' : 'open' });
      changed();
    });

  const remove = (comment: PageComment) =>
    run(`remove:${comment.id}`, async () => {
      await removeComment(comment.id);
      changed();
    });

  const toggle = (id: string) =>
    setPicked(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const closePanel = () => {
    setPanel(null);
    setSent(null);
    setMade(null);
  };

  const startShare = () =>
    run('share', async () => {
      setSent(null);
      setMade(null);
      setPanel({ kind: 'share', step: 'taking', pictures: [], missing: [] });
      try {
        const answer = await ask<{ pictures: SharePicture[]; missing: Array<{ numbers: number[] }> }>({
          type: 'kai-comments',
          op: 'capture',
          tabId,
          comments: pickedRows.map(({ id, pageUrl: url, pageKey: key, number }) => ({
            id,
            pageUrl: url,
            pageKey: key,
            number,
          })),
        });
        setPanel({
          kind: 'share',
          step: 'ready',
          pictures: answer.pictures,
          missing: answer.missing.flatMap(m => m.numbers),
        });
      } catch (problem) {
        setPanel(null);
        throw problem;
      }
    });

  const askChat = () => {
    const page = sharedPage(pickedRows);
    onAsk({
      text: t(pickedRows.length === 1 ? 'comments.ask.one' : 'comments.ask.many'),
      title: page?.title || t('comments.title'),
      // The page opens beside the chat only when the person is not on it already.
      url: page && pageKeyOf(page.url) !== pageKey ? page.url : null,
      details: commentsDetails(pickedRows),
    });
    setPicked(new Set());
  };

  const copy = (text: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(text);
        setTimeout(() => setCopied(''), 1_600);
      })
      .catch(() => undefined);

  if (!signedIn) return <p className="px-3 py-4 text-sm text-nb-muted">{t('comments.signIn')}</p>;

  const picking = tab?.picking === true;
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b border-nb-border/60 px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t('comments.title')}</h2>
        <button
          type="button"
          aria-pressed={picking}
          disabled={busy === 'pick' || !pageKey}
          onClick={() => void togglePick()}
          className={`flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            picking
              ? 'bg-nb-accent/15 text-nb-accent hover:bg-nb-accent/25'
              : 'bg-nb-accent text-white hover:bg-nb-accent-strong'
          }`}>
          {picking ? <CheckIcon size={13} /> : <PlusIcon size={13} />}
          {t(picking ? 'comments.adding' : 'comments.add')}
        </button>
        <IconButton
          label={t(pins.show ? 'comments.hidePins' : 'comments.showPins')}
          pressed={!pins.show}
          onClick={() => void commentPinsStorage.set({ show: !pins.show }).then(changed)}>
          {pins.show ? <EyeIcon size={14} /> : <EyeOffIcon size={14} />}
        </IconButton>
        <IconButton label={t('side.refresh')} disabled={loading} onClick={() => void load()}>
          {loading ? <SpinnerIcon size={14} className="animate-spin" /> : <RestartIcon size={14} />}
        </IconButton>
      </div>

      <div className="flex items-center gap-1 border-b border-nb-border/60 px-3 py-1.5">
        {(['page', 'forMe', 'fromMe', ...(seesAll ? ['all'] : [])] as CommentScope[]).map(s => (
          <Pill key={s} on={scope === s} onClick={() => setScope(s)}>
            {t(`comments.scope.${s}` as MessageKey)}
            {s === 'forMe' && forMeOpen ? (
              <>
                {' '}
                <span
                  className={`inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ${
                    forMeNew ? 'bg-amber-500 text-white' : 'bg-nb-surface text-nb-muted'
                  }`}>
                  {forMeOpen}
                </span>
              </>
            ) : null}
          </Pill>
        ))}
        <span className="flex-1" />
        {(['open', 'done'] as CommentFilter[]).map(f => (
          <Pill key={f} on={filter === f} onClick={() => setFilter(f)}>
            {t(`comments.filter.${f}` as MessageKey)} {counts[f]}
          </Pill>
        ))}
      </div>

      {error ? (
        <p role="alert" className="mx-3 mt-2 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-500">
          {error}
        </p>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <span className="flex size-11 items-center justify-center rounded-2xl bg-nb-surface text-nb-muted">
              <MarkerIcon size={20} />
            </span>
            <p className="text-sm text-nb-muted">
              {loading ? t('side.loading') : t(scope === 'forMe' ? 'comments.emptyForMe' : 'comments.empty')}
            </p>
          </div>
        ) : (
          groups.map(group => (
            <div key={group.key} className="border-b border-nb-border/40 last:border-b-0">
              {group.title ? (
                <p className="flex items-baseline gap-2 px-3 pt-2.5 text-[11px] text-nb-muted">
                  <span className="min-w-0 truncate font-semibold text-nb-fg">{group.title}</span>
                  {grouped ? (
                    <span className="shrink-0">{group.comments.length}</span>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{group.sub}</span>
                  )}
                </p>
              ) : null}
              <ul className="flex flex-col py-1">
                {group.comments.map(comment => (
                  <CommentRow
                    key={comment.id}
                    comment={comment}
                    context={grouped ? 'person' : scope === 'forMe' ? 'forMe' : 'page'}
                    picked={picked.has(comment.id)}
                    notHere={missing.has(comment.id) || lost === comment.id}
                    busy={busy}
                    onToggle={() => toggle(comment.id)}
                    onOpen={() => void open(comment)}
                    onDone={() => void setDone(comment)}
                    onRemove={() => void remove(comment)}
                  />
                ))}
              </ul>
            </div>
          ))
        )}

        {shares.length ? (
          <div className="border-t border-nb-border/60">
            <button
              type="button"
              aria-expanded={linksOpen}
              onClick={() => setLinksOpen(o => !o)}
              className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-2 text-left text-[11px] font-semibold text-nb-muted hover:text-nb-fg">
              <ChevronIcon size={12} className={linksOpen ? 'rotate-90' : ''} />
              {t('comments.links')} {shares.length}
            </button>
            {linksOpen ? (
              <ul className="flex flex-col gap-1 px-3 pb-2">
                {shares.map(share => {
                  const link = connection ? shareUrl(connection.url, share) : '';
                  return (
                    <li key={share.id} className="flex items-center gap-2 rounded-lg bg-nb-surface px-2.5 py-1.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-nb-fg">{share.title}</span>
                        <span className="block truncate text-[11px] text-nb-muted">
                          {share.state === 'open'
                            ? t('comments.linkOpen', { date: shortDay(share.expiresAt), views: share.views })
                            : t(share.state === 'off' ? 'comments.linkOff' : 'comments.linkExpired')}
                        </span>
                      </span>
                      {share.state === 'open' ? (
                        <>
                          <IconButton
                            label={t(copied === link ? 'comments.copied' : 'comments.copy')}
                            onClick={() => copy(link)}>
                            {copied === link ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                          </IconButton>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              void run(`off:${share.id}`, async () => {
                                const off = await revokeShare(share.id);
                                setShares(list => list.map(s => (s.id === off.id ? off : s)));
                              })
                            }
                            className="cursor-pointer rounded-md px-2 py-1 text-[11px] text-red-500 hover:bg-red-500/10 disabled:opacity-50">
                            {t('comments.turnOff')}
                          </button>
                        </>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>

      {panel?.kind === 'send' ? (
        <SendPanel
          rows={pickedRows}
          sent={sent}
          onSent={result => {
            setSent(result);
            setPicked(new Set());
            changed();
          }}
          onClose={closePanel}
        />
      ) : panel?.kind === 'share' ? (
        <SharePanel
          panel={panel}
          rows={pickedRows}
          made={made}
          copied={copied}
          onCopy={copy}
          onMake={title =>
            void run('make', async () => {
              setPanel({ ...panel, step: 'making' });
              try {
                const result = await createShare(
                  title,
                  pickedRows.map(c => c.id),
                  panel.pictures,
                );
                setMade({ url: result.url, left: result.left });
                setShares(list => [result.share, ...list]);
                setPanel({ ...panel, step: 'ready' });
              } catch (problem) {
                setPanel({ ...panel, step: 'ready' });
                throw problem;
              }
            })
          }
          onClose={() => {
            if (made) setPicked(new Set());
            closePanel();
          }}
        />
      ) : pickedRows.length ? (
        <div className="flex items-center gap-1 border-t border-nb-border/60 px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-xs text-nb-muted">
            {t('comments.picked', { n: pickedRows.length })}
          </span>
          <BarButton
            onClick={() => {
              setSent(null);
              setPanel({ kind: 'send' });
            }}>
            <SendIcon size={13} />
            {t('comments.send')}
          </BarButton>
          <BarButton disabled={busy !== null} onClick={() => void startShare()}>
            <LinkIcon size={13} />
            {t('comments.share')}
          </BarButton>
          <BarButton onClick={askChat}>{t('side.ask')}</BarButton>
          <IconButton label={t('comments.clear')} onClick={() => setPicked(new Set())}>
            <CloseIcon size={14} />
          </IconButton>
        </div>
      ) : null}
    </section>
  );
}

function CommentRow({
  comment,
  context,
  picked,
  notHere,
  busy,
  onToggle,
  onOpen,
  onDone,
  onRemove,
}: {
  comment: PageComment;
  /**
   * Where the row is: under its page (who it was sent to is said), in For me (who sent it on, when not its author),
   * or under the teammate it is for (its page is said instead).
   */
  context: 'page' | 'forMe' | 'person';
  picked: boolean;
  /** Its element is not on the page as it is now. */
  notHere: boolean;
  busy: string | null;
  onToggle: () => void;
  onOpen: () => void;
  onDone: () => void;
  onRemove: () => void;
}) {
  const [sure, setSure] = useState(false);
  const done = comment.status === 'done';
  const opening = busy === `open:${comment.id}`;
  const sentOn = comment.sentBy && comment.sentBy !== comment.author.name ? comment.sentBy : null;
  const meta = [
    comment.author.name,
    shortDay(comment.createdAt),
    context === 'person' ? comment.pageTitle || pageLabel(comment.pageUrl) : '',
    context === 'page' && comment.assignee ? t('comments.sentTo', { name: comment.assignee.name }) : '',
    context === 'forMe' && sentOn ? t('comments.sentBy', { name: sentOn }) : '',
    comment.replies.length ? t('comments.replies', { n: comment.replies.length }) : '',
  ].filter(Boolean);
  return (
    <li className="group px-3 py-1.5 hover:bg-nb-surface/60">
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={picked}
          onChange={onToggle}
          aria-label={t('comments.pick', { n: comment.number })}
          className="mt-1 size-3.5 shrink-0 cursor-pointer accent-nb-accent"
        />
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left">
          <span
            className={`mt-0.5 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1 text-[11px] font-bold text-white ${
              done ? 'bg-emerald-600' : comment.forMe ? 'bg-amber-500' : 'bg-nb-accent'
            }`}>
            {opening ? <SpinnerIcon size={11} className="animate-spin" /> : comment.number}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`line-clamp-3 text-sm ${done ? 'text-nb-muted line-through' : 'text-nb-fg'}`}>
              {comment.body}
            </span>
            <span className="block truncate text-[11px] text-nb-muted">{meta.join(' · ')}</span>
            {notHere ? (
              <span className="block truncate text-[11px] text-amber-500" title={comment.excerpt}>
                {t('comments.notHere')}
                {comment.on ? ` · ${comment.on}` : ''}
              </span>
            ) : null}
          </span>
        </button>
        {sure ? (
          <span className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onRemove}
              className="cursor-pointer rounded-md px-2 py-1 text-[11px] text-red-500 hover:bg-red-500/10">
              {t('comments.removeSure')}
            </button>
            <IconButton label={t('comments.cancel')} onClick={() => setSure(false)}>
              <CloseIcon size={13} />
            </IconButton>
          </span>
        ) : (
          <span className="flex shrink-0 items-center">
            {comment.canRemove ? (
              <span className="opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                <IconButton label={t('comments.remove')} onClick={() => setSure(true)}>
                  <TrashIcon size={13} />
                </IconButton>
              </span>
            ) : null}
            <IconButton
              label={t(done ? 'comments.reopen' : 'comments.markDone')}
              pressed={done}
              disabled={busy === `done:${comment.id}`}
              onClick={onDone}>
              {done ? <RestartIcon size={13} /> : <CheckIcon size={14} />}
            </IconButton>
          </span>
        )}
      </div>
      {comment.picture ? <CommentPicture comment={comment} /> : null}
    </li>
  );
}

/**
 * A comment's picture, under its words: the part of the page it is on, as it looked when the comment was made, to
 * hold against the page as it is now. Read from Command Center when the row comes into view; pressed, it opens large.
 */
function CommentPicture({ comment }: { comment: PageComment }) {
  const holder = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  useEffect(() => {
    const node = holder.current;
    if (!node) return undefined;
    const stop = new AbortController();
    let url: string | null = null;
    const seen = new IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        seen.disconnect();
        void readCommentPicture(comment.id, stop.signal)
          .then(blob => {
            if (!blob || stop.signal.aborted) return;
            url = URL.createObjectURL(blob);
            setSrc(url);
          })
          .catch(() => undefined);
      },
      { rootMargin: '240px' },
    );
    seen.observe(node);
    return () => {
      seen.disconnect();
      stop.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [comment.id]);
  const { width, height } = comment.picture ?? { width: null, height: null };
  const label = t('comments.picture', { n: comment.number });
  return (
    // The picture's own shape is kept free before it loads, so the list does not jump.
    <div
      ref={holder}
      className="ml-[22px] mt-1.5"
      style={{ aspectRatio: width && height ? `${width} / ${height}` : '16 / 9' }}>
      {src ? (
        <button
          type="button"
          onClick={() => setLarge(true)}
          aria-label={label}
          title={label}
          className="block size-full cursor-zoom-in overflow-hidden rounded-lg border border-nb-border/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent">
          <img src={src} alt="" className="size-full object-cover" />
        </button>
      ) : (
        <div className="size-full rounded-lg border border-nb-border/40 bg-nb-surface/60" />
      )}
      {src ? (
        <Dialog.Root open={large} onOpenChange={setLarge}>
          <Dialog.Portal>
            <Dialog.Content
              onClick={() => setLarge(false)}
              className="fixed inset-0 z-50 flex cursor-zoom-out flex-col items-center justify-center gap-2 bg-black/85 p-3 focus:outline-none">
              <Dialog.Title className="sr-only">{label}</Dialog.Title>
              <Dialog.Description className="sr-only">{comment.body}</Dialog.Description>
              <img src={src} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </div>
  );
}

function SendPanel({
  rows,
  sent,
  onSent,
  onClose,
}: {
  rows: PageComment[];
  sent: SentComments | null;
  onSent: (result: SentComments) => void;
  onClose: () => void;
}) {
  const [people, setPeople] = useState<CommentPerson[]>([]);
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const stop = new AbortController();
    readCommentPeople(stop.signal)
      .then(list => setPeople(list))
      .catch(problem => !stop.signal.aborted && setError(words(problem)));
    return () => stop.abort();
  }, []);
  const send = async () => {
    if (!to || busy) return;
    setBusy(true);
    setError('');
    try {
      onSent(
        await sendComments(
          rows.map(c => c.id),
          to,
          note.trim(),
        ),
      );
    } catch (problem) {
      setError(words(problem));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer
      title={sent ? t('comments.sentDone', { name: sent.to }) : t('comments.sendTitle', { n: rows.length })}
      onClose={onClose}>
      {sent ? (
        <p className={`text-xs ${sent.discord.posted ? 'text-nb-muted' : 'text-amber-500'}`}>
          {sent.discord.posted
            ? t('comments.toldDiscord', { channel: sent.discord.channel ?? '' })
            : t('comments.notTold', { why: sent.discord.why ?? '' })}
        </p>
      ) : (
        <>
          <select
            value={to}
            onChange={event => setTo(event.target.value)}
            aria-label={t('comments.person')}
            className="cursor-pointer rounded-lg border border-nb-border/70 bg-nb-bg px-2.5 py-1.5 text-sm text-nb-fg outline-none focus:border-nb-accent">
            <option value="">{t('comments.person')}</option>
            {people.map(person => (
              <option key={person.id} value={person.id}>
                {person.me ? t('comments.me', { name: person.name }) : person.name}
              </option>
            ))}
          </select>
          <input
            value={note}
            maxLength={500}
            onChange={event => setNote(event.target.value)}
            onKeyDown={event => event.key === 'Enter' && void send()}
            placeholder={t('comments.note')}
            aria-label={t('comments.note')}
            className="rounded-lg border border-nb-border/70 bg-nb-bg px-2.5 py-1.5 text-sm text-nb-fg outline-none placeholder:text-nb-muted/60 focus:border-nb-accent"
          />
          {error ? <p className="text-xs text-red-500">{error}</p> : null}
          <PrimaryButton busy={busy} disabled={!to} onClick={() => void send()}>
            {t('comments.send')}
          </PrimaryButton>
        </>
      )}
    </Drawer>
  );
}

function SharePanel({
  panel,
  rows,
  made,
  copied,
  onCopy,
  onMake,
  onClose,
}: {
  panel: Extract<Panel, { kind: 'share' }>;
  rows: PageComment[];
  made: { url: string; left: number } | null;
  copied: string;
  onCopy: (text: string) => void;
  onMake: (title: string) => void;
  onClose: () => void;
}) {
  const first = useRef(shareTitle(rows));
  const [title, setTitle] = useState(first.current);
  const taking = panel.step === 'taking';
  return (
    <Drawer title={made ? t('comments.linkReady') : t('comments.shareTitle', { n: rows.length })} onClose={onClose}>
      {taking ? (
        <p className="flex items-center gap-2 text-xs text-nb-muted">
          <SpinnerIcon size={13} className="animate-spin" />
          {t('comments.taking')}
        </p>
      ) : (
        <>
          {panel.pictures.length ? (
            <ul className="flex gap-2 overflow-x-auto pb-1">
              {panel.pictures.map((picture, index) => (
                <li key={index} className="relative shrink-0">
                  <img
                    src={picture.dataUrl}
                    alt={pinList(picture.numbers)}
                    className="h-24 w-auto rounded-lg border border-nb-border/60"
                  />
                  <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">
                    {pinList(picture.numbers)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {panel.missing.length ? (
            <p className="text-[11px] text-amber-500">{t('comments.noPicture', { pins: pinList(panel.missing) })}</p>
          ) : null}
          {made ? (
            <div className="flex items-center gap-2 rounded-lg bg-nb-surface px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate text-xs text-nb-fg">{made.url}</span>
              <button
                type="button"
                onClick={() => onCopy(made.url)}
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-nb-accent hover:bg-nb-bg">
                {copied === made.url ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                {t(copied === made.url ? 'comments.copied' : 'comments.copy')}
              </button>
            </div>
          ) : (
            <>
              <input
                value={title}
                maxLength={120}
                onChange={event => setTitle(event.target.value)}
                placeholder={t('comments.linkTitle')}
                aria-label={t('comments.linkTitle')}
                className="rounded-lg border border-nb-border/70 bg-nb-bg px-2.5 py-1.5 text-sm text-nb-fg outline-none placeholder:text-nb-muted/60 focus:border-nb-accent"
              />
              <PrimaryButton busy={panel.step === 'making'} onClick={() => onMake(title.trim())}>
                {t('comments.makeLink')}
              </PrimaryButton>
            </>
          )}
        </>
      )}
    </Drawer>
  );
}

function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-nb-border/60 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-xs font-semibold text-nb-fg">{title}</p>
        <IconButton label={t('comments.close')} onClick={onClose}>
          <CloseIcon size={14} />
        </IconButton>
      </div>
      {children}
    </div>
  );
}

function Pill({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
        on ? 'bg-nb-accent/15 text-nb-accent' : 'text-nb-muted hover:bg-nb-surface hover:text-nb-fg'
      }`}>
      {children}
    </button>
  );
}

function IconButton({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-nb-surface hover:text-nb-fg disabled:cursor-not-allowed disabled:opacity-50 ${
        pressed ? 'text-nb-accent' : 'text-nb-muted'
      }`}>
      {children}
    </button>
  );
}

function BarButton({ disabled, onClick, children }: { disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-nb-border/70 px-2 py-1.5 text-xs font-medium text-nb-fg transition-colors hover:bg-nb-surface disabled:cursor-not-allowed disabled:opacity-50">
      {children}
    </button>
  );
}

function PrimaryButton({
  busy,
  disabled,
  onClick,
  children,
}: {
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={busy || disabled}
      onClick={onClick}
      className="flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-nb-accent px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-nb-accent-strong disabled:cursor-not-allowed disabled:opacity-50">
      {busy ? <SpinnerIcon size={14} className="animate-spin" /> : null}
      {children}
    </button>
  );
}
