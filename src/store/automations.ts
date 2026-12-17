// Automations: jobs Command Center runs for the person on a schedule, whether or not a browser is open (Aaron
// 2026-12-17). Everything about them is kept and run in Command Center (`/api/ai-browser/automations`); the extension
// sets one up in the chat, with a card on which the person says what it may do on its own, shows them and their
// results in the Automations view, and puts a number on its icon when a result waits to be read.
import { commandCenterFetch, CommandCenterError, freshConnection, viewAsStorage } from './command-center';
import { createStorage } from './storage';

/** 'auto': it happens by itself (pre-approved). 'ask': it is prepared and waits for the person's OK. */
export type ActionChoice = 'auto' | 'ask';

/** One change an automation may make. */
export interface AutomationAction {
  tool: string;
  label: string;
  what: string;
  /** What was settled at set-up, by name: "#floor", "Dana Cole". */
  settled: string[];
  choice: ActionChoice;
  /** Why it cannot happen by itself, or null when the person may choose. */
  askOnly: string | null;
}

/** An automation before it is saved, checked by Command Center, for the card. */
export interface AutomationDraft {
  /** Set when it changes one that exists. */
  id: string | null;
  title: string;
  instructions: string;
  when: string;
  firstRun: string;
  actions: AutomationAction[];
  alsoClickup: boolean;
}

export interface AutomationRunRow {
  id: string;
  /** When it started: for sorting, and in words. */
  at: string;
  when: string;
  status: string;
  byHand: boolean;
  unread: boolean;
  /** Changes that wait for the person's OK. */
  waiting: number;
  peek: string;
}

export interface AutomationRunAction {
  id: string;
  label: string;
  what: string;
  lines: Array<{ label: string; value: string }>;
  auto: boolean;
  /** 'queued': made in Command Center, but ClickUp has not taken it yet. */
  status: string;
  result: string | null;
}

export interface AutomationRun extends AutomationRunRow {
  automationId: string;
  title: string;
  result: string | null;
  error: string | null;
  pages: Array<{ id: string; title: string; url: string }>;
  actions: AutomationRunAction[];
}

export interface Automation {
  id: string;
  title: string;
  instructions: string;
  when: string;
  status: string;
  nextRun: string;
  alsoClickup: boolean;
  actions: AutomationAction[];
  running: boolean;
  /** Results to look at: unread, or with something waiting. */
  news: number;
  runs: AutomationRunRow[];
}

/* ------------------------------------------------------------------ *
 * Command Center
 * ------------------------------------------------------------------ */

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const connection = await freshConnection();
  const headers = new Headers(init.headers);
  // commandCenterFetch puts the person's token where a key already is.
  headers.set('Authorization', 'Bearer token');
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await commandCenterFetch(`${connection.url}/api/ai-browser/automations${path}`, {
    ...init,
    headers,
  });
  const body = (await response.json().catch(() => null)) as { data?: T; error?: string } | null;
  if (!response.ok || body?.data === undefined) {
    throw new CommandCenterError(
      response.status === 404 && !body?.error
        ? 'Command Center does not have automations yet.'
        : (body?.error ?? `Command Center answered ${response.status}.`),
      response.status,
    );
  }
  return body.data;
}

const send = (body: unknown, method = 'POST'): RequestInit => ({ method, body: JSON.stringify(body) });
const at = (id: string) => `/${encodeURIComponent(id)}`;

/**
 * What the card shows: the request as Command Center would save it, names and channels checked. Null when this Command
 * Center has no automations route (the tool then runs as any other). Throws its words when something is not right.
 */
export async function previewAutomation(args: unknown, signal?: AbortSignal): Promise<AutomationDraft | null> {
  try {
    return (await call<{ draft: AutomationDraft }>('/preview', { ...send({ arguments: args }), signal })).draft;
  } catch (error) {
    if (error instanceof CommandCenterError && error.status === 404) return null;
    throw error;
  }
}

/** Saves what the card showed, with the person's choice for each action in the card's order. */
export function saveAutomation(
  args: unknown,
  choices: ActionChoice[],
  signal?: AbortSignal,
): Promise<{ id: string; text: string }> {
  return call('', { ...send({ arguments: args, choices }), signal });
}

export async function readAutomations(signal?: AbortSignal): Promise<Automation[]> {
  return (await call<{ automations: Automation[] }>('', { signal })).automations;
}

type Changed = { text: string; automations: Automation[] };
export const changeAutomation = (id: string, what: 'pause' | 'resume' | 'run'): Promise<Changed> =>
  call(at(id), send({ do: what }));
export const chooseActions = (id: string, choices: ActionChoice[]): Promise<Changed> =>
  call(at(id), send({ choices }, 'PATCH'));
export const deleteAutomation = (id: string): Promise<Changed> => call(at(id), { method: 'DELETE' });

export async function readAutomationRun(id: string, signal?: AbortSignal): Promise<AutomationRun> {
  return (await call<{ run: AutomationRun }>(`/runs${at(id)}`, { signal })).run;
}

/** The person's answer to a change that waited: Approve does exactly what was shown. */
export async function answerRunAction(id: string, approve: boolean): Promise<AutomationRunAction> {
  return (await call<{ action: AutomationRunAction }>(`/actions${at(id)}`, send({ approve }))).action;
}

/* ------------------------------------------------------------------ *
 * The number on the icon
 * ------------------------------------------------------------------ */

export interface AutomationNews {
  /** Results unread, or with a change waiting. */
  count: number;
  /** Runs going now: the number is then asked for sooner. */
  running: number;
}

/** Written by whoever asked last (the worker or a panel); the worker draws it on the icon. Null: signed out. */
export const automationNewsStorage = createStorage<AutomationNews | null>('kai.automationNews', null, {
  liveUpdate: true,
});

const isNews = (v: unknown): v is AutomationNews =>
  !!v && typeof (v as AutomationNews).count === 'number' && typeof (v as AutomationNews).running === 'number';

/** Asks Command Center for the number and keeps it. While a developer views as someone, the person's own stays. */
export async function readAutomationNews(): Promise<AutomationNews | null> {
  if (await viewAsStorage.get()) return automationNewsStorage.get();
  const news = await call<unknown>('/news');
  return keepNews(news);
}

async function keepNews(news: unknown): Promise<AutomationNews | null> {
  const next = isNews(news) ? { count: news.count, running: news.running } : null;
  await automationNewsStorage.set(next);
  return next;
}

/** The person opened a result: it no longer counts. Viewing as someone changes nothing of theirs. */
export async function markRunRead(id: string): Promise<void> {
  if (await viewAsStorage.get()) return;
  await keepNews(await call<unknown>(`/runs${at(id)}`, { method: 'POST' }));
}

/** Every finished result is read; one with a change waiting still counts. */
export async function markAllRead(): Promise<void> {
  if (await viewAsStorage.get()) return;
  await keepNews(await call<unknown>('/news', { method: 'POST' }));
}

/** What the icon shows for a count: nothing, the number, or "99+". */
export const badgeText = (count: number): string => (count <= 0 ? '' : count > 99 ? '99+' : String(count));
