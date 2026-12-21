// The Command Center connection. Bash AI signs in through Command Center's own OAuth, the same flow Claude's
// connector uses: the person logs in to Command Center and approves Bash AI once, and Bash AI then acts as that person,
// with their current role. With the token it:
//   - runs Command Center's tools (the company's data and SOPs) through its MCP endpoint, which limits them to the
//     person's role;
//   - sends every model call through Command Center, which adds the company's Claude, OpenAI and Gemini keys. No API
//     key is ever stored in the browser.
// The tokens are kept like API keys: never exported, never logged, sent only to Command Center.
import { syncCommandCenterProviders } from './command-center-providers';
import type { CommandCenterProvider } from './command-center-providers';
import { createStorage } from './storage';
import { howToCards } from './how-to';
import type { Automation } from './automations';

export { CC_PROVIDER_IDS, isCommandCenterProvider } from './command-center-providers';

/** The live Command Center. A build can point at another one (a local server) with VITE_COMMAND_CENTER_URL. */
export const DEFAULT_COMMAND_CENTER_URL = 'https://kinetic-command-center-production.up.railway.app';

export function commandCenterUrl(): string {
  const fromBuild = import.meta.env?.VITE_COMMAND_CENTER_URL?.trim();
  return (fromBuild || DEFAULT_COMMAND_CENTER_URL).replace(/\/+$/, '');
}

export interface CommandCenterUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

/** A model Command Center lets Bash AI use, on one of its three providers. */
export interface CommandCenterModel {
  /** `claude`, `openai` or `gemini`: the provider card it belongs to. */
  provider: CommandCenterProvider;
  /** The model's API name, such as claude-sonnet-5-5. */
  name: string;
  /** A short name for the picker. */
  label?: string;
}

/** A Command Center tool, as Command Center describes it for this person's role. */
export interface CommandCenterTool {
  name: string;
  description: string;
  /** JSON Schema of the tool's arguments. */
  inputSchema: Record<string, unknown>;
  /** The tool only reads. A tool without the mark is treated as one that changes something. */
  readOnly: boolean;
  /**
   * Command Center marks the few changes the person asks for in the chat and wants done at once (send a launch's work
   * back with a comment): no approval card in Ask mode. Every other change still asks first.
   */
  runsAtOnce?: true;
  /**
   * Where the tool runs: Command Center's MCP endpoint (absent), or Bash AI's own routes (`bash-ai`: the SOPs and the
   * person's tasks, which every role may read through Bash AI).
   */
  via?: 'bash-ai';
}

/**
 * What Bash AI knows about the company, from Command Center (`/api/ai-browser/knowledge`): a brief written for this
 * person (the company's systems and links, their role, the pages they can open, where their tasks are, the team's
 * rules and memories, the SOPs), and the tools to read further.
 */
export interface CommandCenterKnowledge {
  brief: string;
  tools: CommandCenterTool[];
  /**
   * Every address the company's own apps answer, from Command Center's map, so the agent can refuse a made-up one.
   * Absent from an older Command Center.
   */
  map?: { apps: Array<{ app: string; origin: string; routes: string[] }> };
  /** When Command Center wrote the brief. */
  at: string;
}

/** A media or voice model Command Center offers, on OpenAI or Grok. */
export interface CommandCenterMediaModel {
  provider: 'openai' | 'grok';
  name: string;
  label?: string;
}

/** The voice agent's model (GPT-Live), with the voices it speaks in. */
export interface CommandCenterVoiceAgent extends CommandCenterMediaModel {
  voices: string[];
  /** The voice used unless the person picks another. */
  voice: string;
}

/** What Command Center offers beyond chat: media generation and voice. Each list is empty without the key. */
export interface CommandCenterExtras {
  media: { image: CommandCenterMediaModel[]; video: CommandCenterMediaModel[] };
  voice: { transcription: CommandCenterMediaModel | null; agents: CommandCenterVoiceAgent[] };
}

export const NO_EXTRAS: CommandCenterExtras = {
  media: { image: [], video: [] },
  voice: { transcription: null, agents: [] },
};

export interface CommandCenterConnection {
  /** The Command Center these tokens belong to. */
  url: string;
  /** This browser's registration with Command Center's OAuth. */
  clientId: string;
  accessToken: string;
  refreshToken: string;
  /** When the access token stops working, as an ISO time; it is renewed with the refresh token before then. */
  expiresAt: string;
  user: CommandCenterUser;
  models: CommandCenterModel[];
  /** The model a new conversation starts on. */
  defaultModel?: { provider: CommandCenterModel['provider']; name: string };
  /**
   * False when Command Center gives this person the company's one model and voice with nothing to choose (everyone but
   * developers, Aaron 2026-12-02): the model menu and the voice switch are hidden. Absent from an older Command Center
   * or a connection saved by an older build, which is read as a choice.
   */
  modelChoice?: boolean;
  /** The reasoning effort the company's model runs at, for those with no choice. */
  defaultReasoning?: string;
  tools: CommandCenterTool[];
  /** Image and video generation, dictation and the voice agent; absent in a connection saved by an older build. */
  extras?: CommandCenterExtras;
  /** The company brief and Bash AI's own tools; absent when Command Center has none yet. */
  knowledge?: CommandCenterKnowledge;
  /** When the models and tools were last read from Command Center. */
  syncedAt: string;
  /** While a developer views Bash AI as another member: the real person. `user` is then the member viewed. */
  viewer?: { id: string; name: string };
}

/** Null when nobody is signed in. */
export const commandCenterStorage = createStorage<CommandCenterConnection | null>('kai.commandCenter', null, {
  liveUpdate: true,
});

/** This browser's OAuth registration, kept across sign-outs so signing in again does not register again. */
interface ClientRegistration {
  url: string;
  redirectUri: string;
  clientId: string;
}

const registrationStorage = createStorage<ClientRegistration | null>('kai.ccClient', null);

/** A member a developer views Bash AI as. */
export interface ViewAs {
  id: string;
  name: string;
  role: string;
}

/**
 * View as (Aaron 2026-11-25: a developer "switches to their logins" to see Bash AI from a staff member's point of view):
 * while set, Command Center answers every Bash AI request as this member, with their role, tools, brief and chats, and
 * refuses changes. Null for the person signed in.
 */
export const viewAsStorage = createStorage<ViewAs | null>('kai.viewAs', null, { liveUpdate: true });

/** Why a view-as ended without the person ending it (Command Center refused it), for the panel to say once. */
export const viewAsNoticeStorage = createStorage<string | null>('kai.viewAsNotice', null, { liveUpdate: true });

/** The header Command Center reads to answer as another member. */
export const VIEW_AS_HEADER = 'X-Bash-AI-View-As';

/** The headers that make Command Center answer as `viewAs`; none for the person signed in. */
export function viewAsHeaders(viewAs: Pick<ViewAs, 'id'> | null): Record<string, string> {
  return viewAs ? { [VIEW_AS_HEADER]: viewAs.id } : {};
}

/**
 * Every request to Command Center's Bash AI routes (`/api/ai-browser/*`, the model route included) and to its MCP
 * endpoint goes through here, so a view-as reaches all of them at once. The OAuth endpoints and the view-as list do not.
 */
async function ccFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(viewAsHeaders(await viewAsStorage.get()))) headers.set(name, value);
  return fetch(input, { ...init, headers });
}

/** Why Command Center refused, said in plain words for the panel and the settings page. */
export class CommandCenterError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** The address Chrome hands back to this extension at the end of the sign-in window. */
function redirectUri(): string {
  return chrome.identity.getRedirectURL('command-center');
}

function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** PKCE: a random verifier and its S256 challenge. */
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

async function oauthError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: string | { message?: string };
    error_description?: string;
  } | null;
  if (body?.error_description) return body.error_description;
  if (typeof body?.error === 'string') return body.error;
  if (body?.error?.message) return body.error.message;
  if (response.status === 401) return 'Sign in to Command Center again.';
  if (response.status === 403) return 'Your Command Center role cannot use Bash AI.';
  return `Command Center answered ${response.status}.`;
}

/** The OAuth client for this browser: registered once with Command Center, then reused. */
async function clientId(base: string): Promise<string> {
  const redirect = redirectUri();
  const saved = await registrationStorage.get();
  if (saved && saved.url === base && saved.redirectUri === redirect) return saved.clientId;
  const response = await fetch(`${base}/api/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Bash AI (Chrome)',
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      software_id: 'kinetic-the-ai',
    }),
  });
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const { client_id } = (await response.json()) as { client_id?: string };
  if (!client_id) throw new CommandCenterError('Command Center did not register Bash AI.');
  await registrationStorage.set({ url: base, redirectUri: redirect, clientId: client_id });
  return client_id;
}

interface TokenAnswer {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

async function tokenRequest(base: string, params: Record<string, string>): Promise<TokenAnswer> {
  const response = await fetch(`${base}/api/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const tokens = (await response.json()) as TokenAnswer;
  if (!tokens.access_token || !tokens.refresh_token) throw new CommandCenterError('Command Center sent no token.');
  return tokens;
}

/**
 * Opens Command Center's approval page in Chrome's sign-in window. Command Center asks the person to log in first if
 * they are not, then hands back a one-time code for this extension, which is exchanged for the tokens.
 */
async function authorize(base: string): Promise<{ clientId: string; tokens: TokenAnswer }> {
  const id = await clientId(base);
  const redirect = redirectUri();
  const { verifier, challenge } = await pkcePair();
  const state = crypto.randomUUID();
  const url = new URL(`${base}/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    scope: 'mcp',
    resource: `${base}/api/mcp`,
  }).toString();
  let answer: string | undefined;
  try {
    answer = await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive: true });
  } catch (error) {
    // A registration Command Center no longer knows shows an error page instead of coming back: register again next
    // time.
    await registrationStorage.set(null);
    throw new CommandCenterError(`Sign-in did not finish: ${(error as Error)?.message ?? error}`);
  }
  const params = new URL(answer ?? '').searchParams;
  if (params.get('state') !== state) throw new CommandCenterError('Sign-in was refused: the answer did not match.');
  if (params.get('error')) {
    throw new CommandCenterError(
      params.get('error') === 'access_denied'
        ? 'You declined Bash AI in Command Center.'
        : (params.get('error_description') ?? params.get('error') ?? 'Sign-in failed.'),
    );
  }
  const code = params.get('code');
  if (!code) throw new CommandCenterError('Command Center sent no sign-in code.');
  const tokens = await tokenRequest(base, {
    grant_type: 'authorization_code',
    code,
    client_id: id,
    redirect_uri: redirect,
    code_verifier: verifier,
  });
  return { clientId: id, tokens };
}

const expiry = (tokens: TokenAnswer) => new Date(Date.now() + tokens.expires_in * 1000).toISOString();

/** What `/api/ai-browser/me` answers. */
interface MeAnswer {
  user: CommandCenterUser;
  models: CommandCenterModel[];
  defaultModel?: CommandCenterConnection['defaultModel'];
  modelChoice?: boolean;
  defaultReasoning?: string;
  media?: Partial<CommandCenterExtras['media']>;
  voice?: Partial<CommandCenterExtras['voice']>;
  /** Set while viewing as another member: the real person. */
  viewer?: { id: string; name: string };
}

/** The extras from `/me`, with every part present. */
export function extrasOf(me: Pick<MeAnswer, 'media' | 'voice'>): CommandCenterExtras {
  return {
    media: { image: me.media?.image ?? [], video: me.media?.video ?? [] },
    voice: { transcription: me.voice?.transcription ?? null, agents: me.voice?.agents ?? [] },
  };
}

async function readMe(base: string, token: string): Promise<MeAnswer> {
  const response = await ccFetch(`${base}/api/ai-browser/me`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const me = (await response.json()) as MeAnswer;
  if (!me?.user?.id) throw new CommandCenterError('Command Center did not say who signed in.');
  return { ...me, models: me.models ?? [] };
}

/** One JSON-RPC call to Command Center's MCP endpoint. */
async function mcp(
  base: string,
  token: string,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  return ccFetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }),
    signal,
  });
}

/**
 * Tool arguments that only Command Center's own assistant can fill (its conversation's member token, a client chat's
 * pass). A tool that requires one cannot work from Bash AI, so it is left out.
 */
const ASSISTANT_ONLY_ARGUMENTS = ['memberToken', 'clientPass'];

/** The mark on such a tool (Command Center's src/lib/mcp-tools.ts, RUNS_AT_ONCE). */
const RUNS_AT_ONCE = 'kinetic-scaling/runs-at-once';

interface WireTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  _meta?: Record<string, unknown>;
}

/** The tools this person's role may use, without the ones that need Command Center's own assistant. */
export function usableTools(tools: WireTool[]): CommandCenterTool[] {
  return tools
    .filter(
      t => !((t.inputSchema?.required as string[] | undefined) ?? []).some(r => ASSISTANT_ONLY_ARGUMENTS.includes(r)),
    )
    .map(t => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      readOnly: t.annotations?.readOnlyHint === true,
      ...(t._meta?.[RUNS_AT_ONCE] === true ? { runsAtOnce: true as const } : {}),
    }));
}

async function listTools(base: string, token: string): Promise<CommandCenterTool[]> {
  const response = await mcp(base, token, 'tools/list', {});
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const body = (await response.json()) as { result?: { tools?: WireTool[] }; error?: { message?: string } };
  if (body.error) throw new CommandCenterError(body.error.message ?? 'Command Center refused to list its tools.');
  return usableTools(body.result?.tools ?? []);
}

/** Reads who signed in, their models and their tools, and saves the connection. */
/**
 * The company brief for this person, and Bash AI's own tools. A Command Center without the route (older) gives
 * none, and the AI works without it.
 */
async function readKnowledge(base: string, token: string): Promise<CommandCenterKnowledge | undefined> {
  const response = await ccFetch(`${base}/api/ai-browser/knowledge`, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const body = (await response.json()) as {
    brief?: string;
    tools?: WireTool[];
    at?: string;
    map?: { apps?: unknown };
  };
  const apps = (Array.isArray(body.map?.apps) ? body.map.apps : []).flatMap(a => {
    const app = a as { app?: unknown; origin?: unknown; routes?: unknown };
    return typeof app?.app === 'string' && typeof app.origin === 'string' && Array.isArray(app.routes)
      ? [{ app: app.app, origin: app.origin, routes: app.routes.filter((r): r is string => typeof r === 'string') }]
      : [];
  });
  return {
    brief: String(body.brief ?? ''),
    // Command Center marks which of its own tools change something (`remember`): those ask first in Ask mode, as
    // every Command Center action does.
    tools: usableTools(body.tools ?? []).map(t => ({ ...t, via: 'bash-ai' as const })),
    ...(apps.length ? { map: { apps } } : {}),
    at: body.at ?? new Date().toISOString(),
  };
}

/** Every tool the AI may name: Command Center's MCP tools and Bash AI's own, without repeats. */
export function allCommandCenterTools(
  connection: Pick<CommandCenterConnection, 'tools' | 'knowledge'>,
): CommandCenterTool[] {
  const own = connection.knowledge?.tools ?? [];
  return [...own, ...connection.tools.filter(t => !own.some(o => o.name === t.name))];
}

async function saveConnection(
  base: string,
  id: string,
  tokens: { accessToken: string; refreshToken: string; expiresAt: string },
): Promise<CommandCenterConnection> {
  // Who Command Center answers as comes first: a view-as it refuses (the member left, or the person may no longer view
  // as others) ends here, with the reason kept for the panel, and the rest is read as the person signed in.
  let me: MeAnswer;
  try {
    me = await readMe(base, tokens.accessToken);
  } catch (error) {
    if (!(error instanceof CommandCenterError && error.status === 403 && (await viewAsStorage.get()))) throw error;
    await viewAsStorage.set(null);
    await viewAsNoticeStorage.set(error.message);
    me = await readMe(base, tokens.accessToken);
  }
  const [tools, knowledge] = await Promise.all([
    listTools(base, tokens.accessToken),
    readKnowledge(base, tokens.accessToken).catch(error => {
      console.warn('[command-center] no company brief', error);
      return undefined;
    }),
  ]);
  const connection: CommandCenterConnection = {
    url: base,
    clientId: id,
    ...tokens,
    user: me.user,
    models: me.models,
    ...(me.defaultModel ? { defaultModel: me.defaultModel } : {}),
    ...(me.modelChoice === false ? { modelChoice: false } : {}),
    ...(typeof me.defaultReasoning === 'string' ? { defaultReasoning: me.defaultReasoning } : {}),
    tools,
    extras: extrasOf(me),
    ...(knowledge ? { knowledge } : {}),
    ...(me.viewer ? { viewer: me.viewer } : {}),
    syncedAt: new Date().toISOString(),
  };
  await commandCenterStorage.set(connection);
  await syncCommandCenterProviders(connection);
  return connection;
}

/** Signs in with the approval window, reads the models and tools, and puts the model cards in the provider list. */
export async function signInToCommandCenter(): Promise<CommandCenterConnection> {
  const base = commandCenterUrl();
  const { clientId: id, tokens } = await authorize(base);
  return saveConnection(base, id, {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiry(tokens),
  });
}

/** Signs out: Command Center ends the connection, and the tokens and the model cards are removed here. */
export async function signOutOfCommandCenter(): Promise<void> {
  const connection = await commandCenterStorage.get();
  await endViewAs();
  await commandCenterStorage.set(null);
  await syncCommandCenterProviders(null);
  if (connection) {
    await fetch(`${connection.url}/api/oauth/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: connection.refreshToken, client_id: connection.clientId }).toString(),
    }).catch(() => undefined);
  }
}

let renewing: Promise<CommandCenterConnection> | null = null;

/**
 * A new access token from the refresh token, and a fresh read of the models and tools (the person's role may have
 * changed). One renewal at a time in each page: Command Center keeps only the newest access token, so two renewals at
 * once would end the first one's token.
 */
export function renewCommandCenter(): Promise<CommandCenterConnection> {
  renewing ??= (async () => {
    const connection = await commandCenterStorage.get();
    if (!connection) throw new CommandCenterError('Sign in to Command Center to use Bash AI.');
    let tokens: TokenAnswer;
    try {
      tokens = await tokenRequest(connection.url, {
        grant_type: 'refresh_token',
        refresh_token: connection.refreshToken,
        client_id: connection.clientId,
      });
    } catch (error) {
      // A refused refresh token (revoked in Command Center, or unused for 90 days) means signing in again.
      if (error instanceof CommandCenterError && error.status && error.status < 500) {
        await endViewAs();
        await commandCenterStorage.set(null);
        await syncCommandCenterProviders(null);
        throw new CommandCenterError('Your Command Center sign-in has ended. Sign in again in Settings.');
      }
      throw error;
    }
    return saveConnection(connection.url, connection.clientId, {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: expiry(tokens),
    });
  })().finally(() => {
    renewing = null;
  });
  return renewing;
}

/** The connection with an access token good for at least five more minutes, renewed when it is not. */
export async function freshConnection(): Promise<CommandCenterConnection> {
  const connection = await commandCenterStorage.get();
  if (!connection) throw new CommandCenterError('Sign in to Command Center to use Bash AI.');
  if (Date.parse(connection.expiresAt) - 5 * 60_000 > Date.now()) return connection;
  return renewCommandCenter();
}

/**
 * Sends a request with the newest access token, put where the request already carries its key (`x-api-key` for
 * Claude, `Authorization` for OpenAI and Grok). A 401 is retried once: with a token another page renewed meanwhile,
 * else after renewing it here.
 */
export async function withCommandCenterToken(send: (token: string) => Promise<Response>): Promise<Response> {
  const first = await freshConnection();
  const response = await send(first.accessToken);
  if (response.status !== 401) return response;
  const stored = await commandCenterStorage.get();
  const next = stored && stored.accessToken !== first.accessToken ? stored : await renewCommandCenter();
  return send(next.accessToken);
}

/** A fetch for the model providers: the SDK's key, which is a placeholder, is replaced by the access token. */
export const commandCenterFetch: typeof fetch = (input, init) =>
  withCommandCenterToken(token => {
    const headers = new Headers(init?.headers);
    if (headers.has('x-api-key')) headers.set('x-api-key', token);
    else headers.set('Authorization', `Bearer ${token}`);
    return ccFetch(input, { ...init, headers });
  });

/**
 * Runs one Command Center tool as the signed-in person. The answer is text for the model; `data` is what one of Bash
 * AI's own tools adds for a program (find_page's hits, for go_to).
 */
export async function callCommandCenterTool(
  name: string,
  args: unknown,
  signal?: AbortSignal,
): Promise<{ text: string; isError: boolean; data?: unknown }> {
  const connection = await freshConnection();
  // Bash AI's own tools (the SOPs, the person's tasks) run on its own route; the rest on the MCP endpoint.
  if (connection.knowledge?.tools.some(t => t.name === name)) {
    const own = await withCommandCenterToken(token =>
      ccFetch(`${connection.url}/api/ai-browser/tools/call`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        // `panel`: this panel plays how_to_video's videos itself (src/store/how-to.ts), so Command Center tells the
        // model so instead of giving a file link. An older Command Center ignores it.
        body: JSON.stringify({ name, arguments: args ?? {}, panel: { howTo: true } }),
        signal,
      }),
    );
    if (!own.ok) return { text: `error: ${await oauthError(own)}`, isError: true };
    const answer = (await own.json()) as { text?: string; isError?: boolean; data?: unknown };
    return {
      text: String(answer.text ?? ''),
      isError: !!answer.isError,
      ...(answer.data !== undefined ? { data: answer.data } : {}),
    };
  }
  const response = await withCommandCenterToken(token =>
    mcp(connection.url, token, 'tools/call', { name, arguments: args ?? {} }, signal),
  );
  if (!response.ok) return { text: `error: ${await oauthError(response)}`, isError: true };
  const body = (await response.json()) as {
    result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    error?: { message?: string };
  };
  if (body.error) return { text: `error: ${body.error.message ?? 'Command Center refused the call.'}`, isError: true };
  const text = (body.result?.content ?? []).map(c => (c.type === 'text' ? (c.text ?? '') : `[${c.type}]`)).join('\n');
  return { text, isError: !!body.result?.isError };
}

/**
 * New signed links for a How To video card whose links ran out (src/store/how-to.ts): Command Center answers them only
 * when this person's role still opens a page that plays the video. Throws Command Center's own words when it refuses.
 */
export async function renewHowToLinks(
  videoId: string,
  signal?: AbortSignal,
): Promise<{ play: string | null; poster: string | null }> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/tutorials/${encodeURIComponent(videoId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }),
  );
  const body = (await response.json().catch(() => null)) as { video?: unknown; error?: string } | null;
  const card = response.ok ? howToCards({ videos: [body?.video] }, connection.url)[0] : undefined;
  if (!card)
    throw new CommandCenterError(body?.error ?? `Command Center answered ${response.status}.`, response.status);
  return { play: card.play, poster: card.poster };
}

/** One line to start a GPT-Live call with (see src/side-panel/live-transcript.ts). */
export interface LiveCallLine {
  role: 'user' | 'assistant' | 'developer';
  text: string;
}

/** OpenAI's answer to the panel's WebRTC offer, through Command Center. */
export interface LiveCallAnswer {
  sdp: string;
  sessionId: string | null;
  model: string;
  voice: string;
}

/**
 * Starts a GPT-Live call: Command Center starts the session at OpenAI with the company's key, with the panel's WebRTC
 * offer and the voice's instructions, and returns OpenAI's answer. The key never reaches the browser.
 */
export async function startLiveCall(request: {
  sdp: string;
  instructions: string;
  input?: LiveCallLine[];
  voice?: string;
}): Promise<LiveCallAnswer> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/live`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    }),
  );
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  return (await response.json()) as LiveCallAnswer;
}

/** A conversation for Command Center's history (Assistant → Bash AI chats); see src/agent/history.ts. */
export interface ChatForCommandCenter {
  externalId: string;
  title: string;
  status: string;
  startedAt: string;
  lastMessageAt: string;
  transcript: unknown[];
}

/** An SOP draft written from a video ("Teach from a video"). */
export interface SopDraft {
  title: string;
  markdown: string;
  /** The video's file name and length, for the draft's note in Command Center. */
  sourceName: string;
  durationSec: number;
}

/** Where Command Center put a saved draft: a Google Doc in the SOPs folder's drafts. */
export interface SavedSopDraft {
  id: string;
  name: string;
  link: string;
  folder: string;
}

/**
 * Saves an SOP draft as a Google Doc in the SOPs folder's drafts, under the signed-in person. A manager approves it by
 * moving it into a role's folder. Throws Command Center's own words when it refuses.
 */
export async function saveSopDraft(draft: SopDraft): Promise<SavedSopDraft> {
  const connection = await commandCenterStorage.get();
  if (!connection) throw new CommandCenterError('Sign in to Command Center to save the draft.');
  const response = await commandCenterFetch(`${connection.url}/api/ai-browser/sop-drafts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draft),
  });
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const body = (await response.json().catch(() => null)) as { data?: Partial<SavedSopDraft> } | null;
  const data = body?.data;
  if (!data?.link) throw new CommandCenterError('Command Center did not say where it saved the draft.');
  return { id: data.id ?? '', name: data.name ?? draft.title, link: data.link, folder: data.folder ?? 'SOP drafts' };
}

/**
 * Keeps a conversation in Command Center, under the signed-in person. The whole transcript is sent each time and
 * replaces the stored one, so a save that fails is made good by the next. Nothing is sent when signed out.
 */
export async function saveChatToCommandCenter(chat: ChatForCommandCenter): Promise<void> {
  const connection = await commandCenterStorage.get();
  if (!connection) return;
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/conversations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(chat),
    }),
  );
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
}

/**
 * Reads the company brief again now, without renewing the sign-in: after `remember`, so the next message's prompt has
 * the new memory. A failure keeps the brief there was.
 */
export async function refreshKnowledge(): Promise<void> {
  const connection = await freshConnection();
  const knowledge = await readKnowledge(connection.url, connection.accessToken);
  if (!knowledge) return;
  const latest = await commandCenterStorage.get();
  if (latest && latest.url === connection.url) await commandCenterStorage.set({ ...latest, knowledge });
}

/** How old the company brief may be when a conversation starts. */
export const FRESH_BRIEF_MS = 10 * 60_000;

/**
 * Reads the company brief again when the saved copy is older than ten minutes: when the panel opens and when a
 * conversation starts, so what Command Center learned from the person's earlier chats (the brief's "What Bash AI
 * has learned") is in the new one's prompt. Before this a brief was up to six hours old, and a correction made in
 * the morning could be missing all afternoon. It never waits longer than `waitMs`: a slow read finishes on its own
 * and the next message has it. A failure keeps the brief there was.
 */
export async function freshBrief(maxAgeMs = FRESH_BRIEF_MS, waitMs = 2_500): Promise<void> {
  const connection = await commandCenterStorage.get();
  if (!connection) return;
  const at = Date.parse(connection.knowledge?.at ?? '');
  if (connection.knowledge && Number.isFinite(at) && Date.now() - at < maxAgeMs) return;
  const read = refreshKnowledge().catch(error => console.warn('[command-center] brief not refreshed', error));
  await Promise.race([read, new Promise<void>(resolve => setTimeout(resolve, waitMs))]);
}

/** How old the saved copy of what Command Center offers (models, tools, the brief) may be before it is read again. */
export const FRESH_CONNECTION_MS = 15 * 60_000;

let resyncing: Promise<CommandCenterConnection> | null = null;

/**
 * Reads again what Command Center offers this person (who they are, the models and the company's choice, the tools,
 * the brief) with the access token there is, renewing it only when Command Center refuses it. One read at a time.
 */
export function resyncCommandCenter(): Promise<CommandCenterConnection> {
  resyncing ??= (async () => {
    const connection = await freshConnection();
    try {
      return await saveConnection(connection.url, connection.clientId, {
        accessToken: connection.accessToken,
        refreshToken: connection.refreshToken,
        expiresAt: connection.expiresAt,
      });
    } catch (error) {
      // Another page renewed the token meanwhile, or Command Center restarted: renewing reads everything again too.
      if (error instanceof CommandCenterError && error.status === 401) return renewCommandCenter();
      throw error;
    }
  })().finally(() => {
    resyncing = null;
  });
  return resyncing;
}

/**
 * Reads what Command Center offers again when the saved copy is older than `maxAgeMs` (by when it was read, not by the
 * brief, which is read on its own every ten minutes). Before 2026-12-03 the models and tools were read only when the
 * sign-in renewed, about every 12 hours, and reloading the extension did not change that: the first call after
 * Command Center added five tools and a new company model still ran on the old model with none of the new tools.
 * Waits at most `waitMs`; a slow read finishes on its own. A failure keeps the copy there was.
 */
export async function freshCommandCenter(maxAgeMs = FRESH_CONNECTION_MS, waitMs = Infinity): Promise<void> {
  const connection = await commandCenterStorage.get();
  if (!connection) return;
  const at = Date.parse(connection.syncedAt);
  if (Number.isFinite(at) && Date.now() - at < maxAgeMs) return;
  const read = resyncCommandCenter().then(
    () => undefined,
    error => console.warn('[command-center] not read again', error),
  );
  if (waitMs === Infinity) return read;
  await Promise.race([read, new Promise<void>(resolve => setTimeout(resolve, waitMs))]);
}

/** Clears a view-as and its notice (sign-out, an ended sign-in). */
async function endViewAs(): Promise<void> {
  await viewAsStorage.set(null);
  await viewAsNoticeStorage.set(null);
}

/** A member a developer may view Bash AI as. */
export interface ViewAsMember {
  id: string;
  name: string;
  role: string;
}

/**
 * The members this person may view Bash AI as. Asked as themselves, never as the member viewed. A role that may not
 * view as others, or a Command Center without the route, gives none, and the feature stays hidden.
 */
export async function listViewAsMembers(): Promise<{ allowed: boolean; members: ViewAsMember[] }> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    fetch(`${connection.url}/api/ai-browser/view-as`, { headers: { Authorization: `Bearer ${token}` } }),
  );
  if (response.status === 403 || response.status === 404) return { allowed: false, members: [] };
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const body = (await response.json()) as { data?: { allowed?: boolean; members?: ViewAsMember[] } };
  return { allowed: !!body.data?.allowed, members: body.data?.members ?? [] };
}

/**
 * Views Bash AI as `member`, or as oneself again with null: the choice is kept, and who Command Center answers as, the
 * tools and the brief are read again with it. Throws Command Center's reason when it refuses the member (the view-as is
 * then already off).
 */
export async function setViewAs(member: ViewAs | null): Promise<CommandCenterConnection> {
  await viewAsNoticeStorage.set(null);
  await viewAsStorage.set(member);
  const connection = await freshConnection();
  const saved = await saveConnection(connection.url, connection.clientId, {
    accessToken: connection.accessToken,
    refreshToken: connection.refreshToken,
    expiresAt: connection.expiresAt,
  });
  if (member && !(await viewAsStorage.get())) {
    const reason = (await viewAsNoticeStorage.get()) ?? 'Command Center would not show Bash AI as that person.';
    await viewAsNoticeStorage.set(null);
    throw new CommandCenterError(reason, 403);
  }
  return saved;
}

/* Bash AI's side views (Command Center's /api/ai-browser/panel): tasks, meeting prep, ClickUp lists, Quality Checks,
   churn risk, ad videos. */

/** The side views this build can show. A view Command Center adds later is left off the rail until a build knows it. */
export const PANEL_VIEWS = ['tasks', 'prep', 'lists', 'quality', 'churn', 'videos', 'automations'] as const;
export type PanelView = (typeof PANEL_VIEWS)[number];

export const isPanelView = (v: unknown): v is PanelView => PANEL_VIEWS.includes(v as PanelView);

/** One client call in Meeting prep (the CSM Space calendar), with the client's brief (Command Center's PanelPrepCall). */
export interface PanelPrepCall {
  key: string;
  clientId: string;
  clientName: string;
  at: string;
  endAt: string;
  day: 'today' | 'tomorrow';
  inProgress: boolean;
  kind: string;
  title: string;
  /** The CSMs whose calendars hold the call. */
  owners: string[];
  meetLink: string | null;
  headline: string | null;
  talkingPoints: string[];
  /** The whole brief as markdown; null when the client has no notebook yet. */
  brief: string | null;
  builtAt: string | null;
  stale: boolean;
  clientUrl: string;
  recordingUrl: string | null;
}

export interface PanelTask {
  id: string;
  title: string;
  status: string;
  due: string | null;
  overdue: boolean;
  priority: string | null;
  list: string | null;
  client: string | null;
  url: string | null;
}

export interface PanelListLink {
  id: string;
  name: string;
  kind: 'list' | 'space' | 'folder';
  url: string;
  note?: string;
  folder?: string | null;
}

export interface PanelData {
  automations: { automations: Automation[] };
  tasks: { tasks: PanelTask[]; source: 'clickup' | 'mirror' };
  /** The CSM Space calendar's client calls. `calendars`: the CSMs whose calendars are read; `connected`: any are. */
  prep: { connected: boolean; calendars: string[]; calls: PanelPrepCall[] };
  lists: { yours: PanelListLink[]; spaces: Array<{ id: string; name: string; url: string; lists: PanelListLink[] }> };
  quality: {
    mode: 'off' | 'test' | 'live';
    summary: { urgentClients: number; openClients: number; openProblems: number; clearClients: number };
    clients: Array<{
      id: string;
      name: string;
      stage: string;
      summary: string;
      open: number;
      clear: boolean;
      url: string;
    }>;
    url: string;
  };
  churn: {
    counts: { risk: number; watch: number; ok: number; unchecked: number };
    clients: Array<{
      id: string;
      name: string;
      level: 'risk' | 'watch' | 'ok' | null;
      verdict: string | null;
      csm: string | null;
      url: string;
    }>;
    url: string;
  };
  videos: PanelVideos;
}

/** One ad video Bash AI asked the render machine for (Command Center's VideoJobView). Its text is data, shown as text. */
export interface PanelVideoJob {
  id: string;
  client: string | null;
  by: string | null;
  mine: boolean;
  source: { kind: 'clickup'; ref: string; url: string } | { kind: 'script'; ref: string };
  style: string;
  voice: string;
  sizes: string[];
  status: 'queued' | 'rendering' | 'done' | 'failed';
  /**
   * `url` is the link the render machine sent (opened as is); `play` is what the player plays: for a Google Drive file,
   * Command Center's signed link that streams it (Drive's own link is a page, not a video). An older Command Center
   * sends no `play`, and the url plays.
   */
  files: Array<{ size: string; url: string; play?: string | null }>;
  error: string | null;
  review: 'none' | 'approved' | 'needs_changes';
  createdAt: string;
  updatedAt: string;
  /*
   * Revisions and sections (2026-12-01). Optional: an older Command Center sends none of them, and the view then
   * shows one flat list with the old Approve / Needs changes buttons.
   */
  clientId?: string;
  /** The latest version's number. */
  version?: number;
  /** The first version's id: the video, whatever its version. */
  rootId?: string;
  /** Every version, oldest first: the revision log. */
  versions?: PanelVideoVersion[];
  /** In progress, or changed in the last day. */
  isNew?: boolean;
  /** Finished and neither approved nor sent back. */
  unreviewed?: boolean;
  /** This person may ask for changes (a manager, or the person whose video it is). */
  canRevise?: boolean;
}

/** One version in a video's revision log. */
export interface PanelVideoVersion {
  id: string;
  version: number;
  status: PanelVideoJob['status'];
  review: PanelVideoJob['review'];
  /** What was asked to change for this version; null on the first. */
  note: string | null;
  changes: {
    style?: { from: string; to: string };
    voice?: { from: string; to: string };
    script?: { from: string; to: string };
  } | null;
  /** Who asked for this version. */
  by: string | null;
  createdAt: string;
  files: Array<{ size: string; url: string; play?: string | null }>;
  error: string | null;
}

/** What the "Request changes" form offers for one video. */
export interface ReviseOptions {
  styles: Array<{ name: string; description: string }>;
  voices: Array<{ id: string; name: string }>;
  scripts: Array<{ taskId: string; title: string; words: number; seconds: number }>;
  scriptsProblem: string | null;
  current: { style: string; voice: string };
}

/** What to change: a note, and optionally another style, approved voice or approved script. */
export interface RevisionBody {
  note: string;
  style?: string;
  voice?: string;
  script_task_id?: string;
}

export interface PanelVideos {
  jobs: PanelVideoJob[];
  /** A manager: sees everyone's videos and approves a finished one or sends it back. */
  canReview: boolean;
  voicesReady: boolean;
  connected: boolean;
  quota: { limit: number; used: number };
  /** Command Center's Creative Lab page. */
  url: string;
}

async function panelGet<T>(query: string): Promise<T> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/panel${query}`, { headers: { Authorization: `Bearer ${token}` } }),
  );
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  return ((await response.json()) as { data: T }).data;
}

/**
 * The side views this person's role opens, of those this build can show. `known` tells Command Center which views this
 * build has, so it never lists one an older build would draw as a blank icon. A Command Center without them (older)
 * gives none.
 */
export async function readPanelViews(): Promise<PanelView[]> {
  try {
    const { views } = await panelGet<{ views?: unknown }>(`?known=${PANEL_VIEWS.join(',')}`);
    return Array.isArray(views) ? views.filter(isPanelView) : [];
  } catch (error) {
    if (error instanceof CommandCenterError && error.status === 404) return [];
    throw error;
  }
}

/** One side view's rows, as Command Center has them now. */
export function readPanel<V extends PanelView>(view: V): Promise<PanelData[V]> {
  return panelGet<PanelData[V]>(`?view=${view}`);
}

/** Rebuilds one client's brief for a call on the person's calendar (10-30 s), and gives Meeting prep again. */
export async function refreshPrep(clientId: string): Promise<PanelData['prep']> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/panel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ view: 'prep', refresh: clientId }),
    }),
  );
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  return ((await response.json()) as { data: PanelData['prep'] }).data;
}

/** A meeting Bash AI was sent into (Command Center's /api/ai-browser/meeting-bot). */
export interface MeetingBotStart {
  sessionId: string;
  /** The meeting bot service the panel reads the live transcript from. */
  botUrl: string;
  /** The call's pass: reads this call's transcript, and lets the bot look things up as this person. */
  grant: string;
  expiresAt: string;
  title: string | null;
  invited: string[];
  dialInFromInvite: boolean;
  /** In its own browser as "Bash AI", or by phone. */
  mode?: 'browser' | 'phone';
}

/** Command Center could not find the meeting's phone number: the person pastes Meet's "Join by phone" line. */
export class MeetingNeedsDialInError extends CommandCenterError {}

/**
 * Sends Bash AI into a Google Meet by phone (Aaron 2026-11-26). Command Center finds the meeting on the team's
 * calendars by its Meet link and reads the phone dial-in from the invite; `dialIn` is only needed for a meeting that
 * is on nobody's calendar. Internal meetings only: Command Center refuses an invite with outside guests.
 */
export async function startMeetingBot(input: { meetUrl?: string; dialIn?: string }): Promise<MeetingBotStart> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/meeting-bot`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string; needDialIn?: boolean } | null;
    const message = body?.error ?? `Command Center answered ${response.status}.`;
    if (body?.needDialIn) throw new MeetingNeedsDialInError(message, response.status);
    throw new CommandCenterError(message, response.status);
  }
  return ((await response.json()) as { data: MeetingBotStart }).data;
}

/**
 * The notetaker's recording: Command Center opens a Google Drive resumable upload (its "Bash AI Meeting Recordings"
 * folder) and answers the session address the video is sent to, in pieces, straight to Google.
 */
export async function startRecordingUpload(input: {
  title: string;
  startedAt: string;
  mimeType: string;
}): Promise<{ uploadUrl: string; name: string }> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/recordings`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  return ((await response.json()) as { data: { uploadUrl: string; name: string } }).data;
}

/** The recording's upload is done: Command Center shares the file with this person and answers its link. */
export async function finishRecordingUpload(fileId: string): Promise<{ url: string; name: string }> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/recordings/finish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId }),
    }),
  );
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  return ((await response.json()) as { data: { url: string; name: string } }).data;
}

/* Ad videos (Command Center's /api/ai-browser/videos; Creative Lab): Bash AI's render_ad_video sends a small request,
   Command Center relays it to the render machine, and the Videos side view shows the progress and the files. Nothing is
   rendered in the browser. */

/** The agent tool's name; here so the side panel, which may not import the agent, can tell its rows apart. */
export const RENDER_AD_VIDEO = 'render_ad_video';

/** The tool that reads what to know before asking for an ad video. */
export const AD_VIDEO_GUIDE = 'ad_video_guide';

/** How long an ad's voiceover may be, as Command Center says (about 45 to 160 words, 15 to 60 seconds). */
export interface ScriptLimits {
  minWords: number;
  maxWords: number;
  minSeconds: number;
  maxSeconds: number;
}

/** What render_ad_video may ask for, as Command Center says: nothing of it is written into the extension. */
export interface VideoOptions {
  styles: string[];
  voices: Array<{ id: string; name: string }>;
  sizes: string[];
  defaultSizes: string[];
  quota: { limit: number; used: number };
  connected: boolean;
  /** Null from a Command Center that does not send them yet: the script is then checked there only. */
  script: ScriptLimits | null;
  /** The most ad videos one request may send. */
  maxBatchJobs: number;
  /** How long a video typically takes, in minutes; null before any finished. */
  typicalMinutes: number | null;
}

/** When Command Center does not say: the cap it has always had. */
export const DEFAULT_MAX_BATCH_JOBS = 10;

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

function scriptLimitsOf(v: unknown): ScriptLimits | null {
  const r = (v ?? {}) as Record<string, unknown>;
  const [minWords, maxWords, minSeconds, maxSeconds] = [r.minWords, r.maxWords, r.minSeconds, r.maxSeconds].map(
    positive,
  );
  if (!minWords || !maxWords || !minSeconds || !maxSeconds || minWords > maxWords) return null;
  return { minWords, maxWords, minSeconds, maxSeconds };
}

/** The choices for this person, or null when their role can't make ad videos (or Command Center has no videos). */
export async function readVideoOptions(signal?: AbortSignal): Promise<VideoOptions | null> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/videos/options`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }),
  );
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  const data = ((await response.json()) as { data?: Partial<VideoOptions> }).data;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const voices = Array.isArray(data?.voices)
    ? data.voices.filter(
        (v): v is { id: string; name: string } => !!v && typeof v.id === 'string' && typeof v.name === 'string',
      )
    : [];
  return {
    styles: strings(data?.styles),
    voices,
    sizes: strings(data?.sizes),
    defaultSizes: strings(data?.defaultSizes),
    quota: { limit: Number(data?.quota?.limit) || 0, used: Number(data?.quota?.used) || 0 },
    connected: data?.connected === true,
    script: scriptLimitsOf(data?.script),
    maxBatchJobs: Math.floor(positive(data?.maxBatchJobs) ?? DEFAULT_MAX_BATCH_JOBS),
    typicalMinutes: positive(data?.typicalMinutes),
  };
}

/** A client's approved script, from its Creative Production brief in ClickUp. */
export interface GuideScript {
  taskId: string;
  title: string;
  url: string;
  status: string;
  approvedBy: string;
  approvedOn: string | null;
  script: string;
  words: number;
  seconds: number;
  /** Notes in square brackets inside the script, which the voice would read aloud. */
  bracketNotes: string[];
}

/** What to know before asking for an ad video for one client (Command Center's /api/ai-browser/videos/guide). */
export interface AdVideoGuide {
  client: { id: string; name: string };
  scripts: GuideScript[];
  scriptsNotApproved: number;
  rules: Array<{ label: string; text: string }>;
  styles: Array<{ name: string; description: string }>;
  voices: Array<{ id: string; name: string }>;
  design: { kind: string; note: string };
  /** Sources Command Center could not read, in plain words. */
  problems: string[];
}

export interface RecentClient {
  id: string;
  name: string;
  /** YYYY-MM-DD. */
  signedUp: string;
}

const text = (v: unknown, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];

/** Command Center's guide answer, kept to the fields and sizes it should have. */
export function guideOf(raw: unknown): AdVideoGuide | null {
  const g = (raw ?? {}) as Record<string, unknown>;
  const client = (g.client ?? {}) as Record<string, unknown>;
  if (typeof client.id !== 'string' || typeof client.name !== 'string') return null;
  return {
    client: { id: client.id, name: text(client.name, 120) },
    scripts: list(g.scripts)
      .filter(s => typeof s.taskId === 'string' && typeof s.script === 'string')
      .map(s => ({
        taskId: text(s.taskId, 40),
        title: text(s.title, 200),
        url: text(s.url, 300),
        status: text(s.status, 40),
        approvedBy: text(s.approvedBy, 60),
        approvedOn: typeof s.approvedOn === 'string' ? s.approvedOn.slice(0, 20) : null,
        script: text(s.script),
        words: Number(s.words) || 0,
        seconds: Number(s.seconds) || 0,
        bracketNotes: Array.isArray(s.bracketNotes)
          ? s.bracketNotes.filter(n => typeof n === 'string').map(n => n.slice(0, 160))
          : [],
      })),
    scriptsNotApproved: Number(g.scriptsNotApproved) || 0,
    rules: list(g.rules)
      .filter(r => typeof r.label === 'string' && typeof r.text === 'string')
      .map(r => ({ label: text(r.label, 80), text: text(r.text, 1500) })),
    styles: list(g.styles)
      .filter(s => typeof s.name === 'string')
      .map(s => ({ name: text(s.name, 40), description: text(s.description, 200) })),
    voices: list(g.voices)
      .filter(v => typeof v.id === 'string' && typeof v.name === 'string')
      .map(v => ({ id: text(v.id, 40), name: text(v.name, 40) })),
    design: {
      kind: text(((g.design ?? {}) as Record<string, unknown>).kind, 20) || 'neutral',
      note: text(((g.design ?? {}) as Record<string, unknown>).note, 300),
    },
    problems: Array.isArray(g.problems) ? g.problems.filter(p => typeof p === 'string').map(p => p.slice(0, 300)) : [],
  };
}

/**
 * Reads Command Center's ad video guide: one client's ({ client }), or the newest clients ({ recent }). Throws Command
 * Center's own words when it refuses (an unknown or unclear client, a role without ad videos).
 */
export async function readAdVideoGuide(
  query: { client: string } | { recent: number },
  signal?: AbortSignal,
): Promise<{ guide: AdVideoGuide } | { recent: RecentClient[] }> {
  const connection = await freshConnection();
  const params = new URLSearchParams('client' in query ? { client: query.client } : { recent: String(query.recent) });
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/videos/guide?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }),
  );
  const body = (await response.json().catch(() => null)) as {
    data?: { guide?: unknown; recent?: unknown };
    error?: string;
  } | null;
  if (!response.ok || !body?.data) {
    throw new CommandCenterError(body?.error ?? `Command Center answered ${response.status}.`, response.status);
  }
  if ('recent' in query) {
    return {
      recent: list(body.data.recent)
        .filter(c => typeof c.id === 'string' && typeof c.name === 'string')
        .map(c => ({ id: text(c.id, 40), name: text(c.name, 120), signedUp: text(c.signedUp, 10) })),
    };
  }
  const guide = guideOf(body.data.guide);
  if (!guide) throw new CommandCenterError('Command Center sent a guide that could not be read.', 502);
  return { guide };
}

/** What render_ad_video sends: ids and allowlisted words, and the ad's own script. */
export interface AdVideoRequest {
  client: string;
  source: { clickup_task_id: string } | { script: string };
  style: string;
  voice: string;
  sizes: string[];
}

export interface AdVideoQueued {
  jobId: string;
  status: 'queued' | 'failed';
  error: string | null;
  client: string;
  style: string;
  voice: string;
  sizes: string[];
}

/**
 * Asks Command Center for an ad video. Answers at once (the job is queued, or failed when the render machine did not
 * take it); the video is never waited for. Throws Command Center's own words when it refuses.
 */
export async function requestAdVideo(input: AdVideoRequest, signal?: AbortSignal): Promise<AdVideoQueued> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/videos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    }),
  );
  const body = (await response.json().catch(() => null)) as {
    data?: { job_id?: string; status?: string; error?: string; client?: string; voice?: string; sizes?: string[] };
    error?: string;
  } | null;
  const data = body?.data;
  if (!data?.job_id) {
    throw new CommandCenterError(body?.error ?? `Command Center answered ${response.status}.`, response.status);
  }
  return {
    jobId: data.job_id,
    status: data.status === 'failed' ? 'failed' : 'queued',
    error: typeof data.error === 'string' ? data.error : null,
    client: data.client ?? input.client,
    style: input.style,
    voice: data.voice ?? input.voice,
    sizes: Array.isArray(data.sizes) ? data.sizes : input.sizes,
  };
}

/** The "Request changes" form's choices for a video: styles, approved voices, the client's approved scripts. */
export async function readReviseOptions(jobId: string, signal?: AbortSignal): Promise<ReviseOptions> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/videos/${encodeURIComponent(jobId)}/revise-options`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }),
  );
  const body = (await response.json().catch(() => null)) as { data?: ReviseOptions; error?: string } | null;
  if (!response.ok || !body?.data) {
    throw new CommandCenterError(body?.error ?? `Command Center answered ${response.status}.`, response.status);
  }
  return body.data;
}

/**
 * Asks for changes on a video: Command Center makes its next version and sends it to the render machine. Answers the
 * video as the Videos view shows it, its new version queued. Throws Command Center's own words when it refuses.
 */
export async function requestRevision(jobId: string, revision: RevisionBody): Promise<PanelVideoJob> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/videos/${encodeURIComponent(jobId)}/revise`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(revision),
    }),
  );
  const body = (await response.json().catch(() => null)) as { data?: { job?: PanelVideoJob }; error?: string } | null;
  if (!response.ok || !body?.data?.job) {
    throw new CommandCenterError(body?.error ?? `Command Center answered ${response.status}.`, response.status);
  }
  return body.data.job;
}

/** A manager's answer on a finished video; answers the job as the Videos view shows it. */
export async function reviewVideo(jobId: string, decision: 'approved' | 'needs_changes'): Promise<PanelVideoJob> {
  const connection = await freshConnection();
  const response = await withCommandCenterToken(token =>
    ccFetch(`${connection.url}/api/ai-browser/videos/${encodeURIComponent(jobId)}/review`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    }),
  );
  if (!response.ok) throw new CommandCenterError(await oauthError(response), response.status);
  return ((await response.json()) as { data: { job: PanelVideoJob } }).data.job;
}
