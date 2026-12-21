import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** chrome.storage.local in memory, enough for createStorage. */
function stubChrome(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]])),
        set: async (items: Record<string, unknown>) => void Object.assign(data, items),
        onChanged: { addListener: () => undefined },
      },
    },
    identity: { getRedirectURL: (path: string) => `https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/${path}` },
  });
  return data;
}

const BASE = 'https://cc.example';
const AT_NOW = new Date().toISOString();

function connection(overrides: Record<string, unknown> = {}) {
  return {
    url: BASE,
    clientId: 'client-1',
    accessToken: 'ks_oauth_at_old',
    refreshToken: 'ks_oauth_rt_1',
    expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
    user: { id: 'm1', name: 'Aaron', email: 'a@example.com', role: 'developer' },
    models: [
      { provider: 'claude', name: 'claude-sonnet-5-5' },
      { provider: 'openai', name: 'gpt-6.2-sol' },
    ],
    defaultModel: { provider: 'claude', name: 'claude-sonnet-5-5' },
    tools: [],
    syncedAt: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_COMMAND_CENTER_URL', BASE);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the tools Command Center lists', () => {
  it('leaves out the tools only Command Center’s own assistant can fill, and reads the read-only mark', async () => {
    stubChrome();
    const { usableTools } = await import('../command-center');
    const tools = usableTools([
      { name: 'list_clients', description: 'List clients.', annotations: { readOnlyHint: true } },
      { name: 'add_client_note', inputSchema: { type: 'object', required: ['clientId'] } },
      { name: 'remember', inputSchema: { type: 'object', required: ['text', 'memberToken'] } },
      { name: 'client_performance', inputSchema: { type: 'object', required: ['clientPass'] } },
    ]);
    expect(tools.map(t => [t.name, t.readOnly])).toEqual([
      ['list_clients', true],
      ['add_client_note', false],
    ]);
  });

  it("keeps Command Center's mark on a change that runs at once, and only when it is exactly that mark", async () => {
    stubChrome();
    const { usableTools } = await import('../command-center');
    const tools = usableTools([
      { name: 'send_back_launch_work', _meta: { 'kinetic-scaling/runs-at-once': true } },
      { name: 'approve_launch_step', _meta: { 'kinetic-scaling/runs-at-once': 'yes' } },
      { name: 'add_client_note' },
    ]);
    expect(tools.map(t => [t.name, t.readOnly, t.runsAtOnce])).toEqual([
      ['send_back_launch_work', false, true],
      ['approve_launch_step', false, undefined],
      ['add_client_note', false, undefined],
    ]);
  });

  it('makes a PKCE pair Command Center can check (S256)', async () => {
    stubChrome();
    const { pkcePair } = await import('../command-center');
    const { verifier, challenge } = await pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
  });
});

describe('the provider cards', () => {
  it('makes one card per provider with models, pointed at Command Center, and drops every other provider', async () => {
    stubChrome();
    const { commandCenterProviders } = await import('../command-center-providers');
    const cards = commandCenterProviders(connection() as never, [
      { id: 'own-key', kind: 'openai', name: 'My OpenAI', models: [{ name: 'gpt-4o' }] },
    ]);
    expect(cards).toEqual([
      {
        id: 'cc-claude',
        kind: 'anthropic',
        name: 'Claude',
        baseUrl: `${BASE}/api/ai-browser/llm/anthropic`,
        models: [{ name: 'claude-sonnet-5-5' }],
      },
      {
        id: 'cc-openai',
        kind: 'openai',
        name: 'OpenAI',
        baseUrl: `${BASE}/api/ai-browser/llm/openai`,
        models: [{ name: 'gpt-6.2-sol' }],
      },
    ]);
    expect(commandCenterProviders(null, cards)).toEqual([]);
  });

  it('keeps what a run learnt about a model while the address is the same', async () => {
    stubChrome();
    const { commandCenterProviders } = await import('../command-center-providers');
    const learnt = { name: 'claude-sonnet-5-5', tested: { contextWindow: 900_000, at: 'x' } };
    const previous = [
      {
        id: 'cc-claude',
        kind: 'anthropic' as const,
        name: 'Claude',
        baseUrl: `${BASE}/api/ai-browser/llm/anthropic`,
        models: [learnt],
      },
    ];
    expect(commandCenterProviders(connection() as never, previous)[0].models).toEqual([learnt]);
    const moved = commandCenterProviders(connection({ url: 'https://other.example' }) as never, previous);
    expect(moved[0].models).toEqual([{ name: 'claude-sonnet-5-5' }]);
  });

  it('sets the default model to Command Center’s when the current one is gone', async () => {
    stubChrome({ 'nb.settings': { defaultModel: { providerId: 'own-key', model: 'gpt-4o' } } });
    const { syncCommandCenterProviders } = await import('../command-center-providers');
    const { settingsStorage, providersStorage } = await import('../settings');
    await syncCommandCenterProviders(connection() as never);
    expect((await settingsStorage.get()).defaultModel).toEqual({ providerId: 'cc-claude', model: 'claude-sonnet-5-5' });
    expect((await providersStorage.get()).map(p => p.id)).toEqual(['cc-claude', 'cc-openai']);
  });
});

// Aaron 2026-12-02: "we will only use the one best model for everything as default. hide other options for non
// developer staff members."
describe("the company's one model", () => {
  const OPUS = { providerId: 'cc-claude', model: 'claude-opus-5-5' };
  const SONNET = { providerId: 'cc-claude', model: 'claude-sonnet-5-5' };
  const cards = [
    {
      id: 'cc-claude',
      kind: 'anthropic' as const,
      name: 'Claude',
      models: [{ name: 'claude-opus-5-5' }, { name: 'claude-sonnet-5-5' }],
    },
    { id: 'cc-openai', kind: 'openai' as const, name: 'OpenAI', models: [{ name: 'gpt-6.2-sol' }] },
  ];
  const company = { defaultModel: { provider: 'claude' as const, name: 'claude-opus-5-5' } };

  it("moves a person with no choice to the company's model and effort, whatever this browser held", async () => {
    const { defaultAfterSync } = await import('../command-center-providers');
    const only = [{ ...cards[0], models: [{ name: 'claude-opus-5-5' }] }];
    expect(
      defaultAfterSync({ defaultModel: SONNET, companyDefault: 'cc-claude:claude-opus-5-5' }, only, {
        ...company,
        modelChoice: false,
        defaultReasoning: 'high',
      }),
    ).toEqual({ defaultModel: OPUS, reasoning: 'high', companyDefault: 'cc-claude:claude-opus-5-5@high' });
    // Extra high, the company's effort since 2026-12-02.
    expect(
      defaultAfterSync({ defaultModel: OPUS }, only, { ...company, modelChoice: false, defaultReasoning: 'xhigh' }),
    ).toEqual({ defaultModel: OPUS, reasoning: 'xhigh', companyDefault: 'cc-claude:claude-opus-5-5@xhigh' });
    // An effort this build does not know is not passed on.
    expect(
      defaultAfterSync({ defaultModel: null }, only, { ...company, modelChoice: false, defaultReasoning: 'ultra' }),
    ).toMatchObject({ defaultModel: OPUS, reasoning: 'medium' });
    expect(defaultAfterSync({ defaultModel: null }, only, { ...company, modelChoice: false })).toMatchObject({
      reasoning: 'medium',
    });
  });

  it('gives a person who may choose a new company default once, and keeps what they pick after', async () => {
    const { defaultAfterSync } = await import('../command-center-providers');
    // The first sync after Command Center names Opus: taken, and remembered.
    expect(defaultAfterSync({ defaultModel: SONNET }, cards, company)).toEqual({
      defaultModel: OPUS,
      companyDefault: 'cc-claude:claude-opus-5-5',
    });
    // They pick Sonnet again: the next syncs leave it, and their effort is never touched.
    expect(
      defaultAfterSync({ defaultModel: SONNET, companyDefault: 'cc-claude:claude-opus-5-5' }, cards, company),
    ).toEqual({});
    // Command Center moves its default: taken once more.
    expect(
      defaultAfterSync({ defaultModel: SONNET, companyDefault: 'cc-claude:claude-opus-5-5' }, cards, {
        defaultModel: { provider: 'openai', name: 'gpt-6.2-sol' },
      }),
    ).toEqual({
      defaultModel: { providerId: 'cc-openai', model: 'gpt-6.2-sol' },
      companyDefault: 'cc-openai:gpt-6.2-sol',
    });
  });

  it('gives a person who may choose a new company effort once, as a new model, and keeps what they pick after', async () => {
    const { defaultAfterSync } = await import('../command-center-providers');
    const xhigh = { ...company, defaultReasoning: 'xhigh' };
    // Marked before the effort was part of the mark: the same model at a new effort is a new default.
    expect(
      defaultAfterSync({ defaultModel: SONNET, companyDefault: 'cc-claude:claude-opus-5-5' }, cards, xhigh),
    ).toEqual({ defaultModel: OPUS, reasoning: 'xhigh', companyDefault: 'cc-claude:claude-opus-5-5@xhigh' });
    expect(
      defaultAfterSync({ defaultModel: SONNET, companyDefault: 'cc-claude:claude-opus-5-5@xhigh' }, cards, xhigh),
    ).toEqual({});
  });

  it('falls back as before when a default is gone, a named default is not offered, or nobody is signed in', async () => {
    const { defaultAfterSync } = await import('../command-center-providers');
    const gone = { providerId: 'own-key', model: 'gpt-4o' };
    expect(
      defaultAfterSync({ defaultModel: gone, companyDefault: 'cc-claude:claude-opus-5-5' }, cards, company),
    ).toEqual({
      defaultModel: OPUS,
    });
    // Command Center names a model its keys do not offer: the first one there is, and nothing is remembered.
    expect(
      defaultAfterSync({ defaultModel: gone }, cards, {
        defaultModel: { provider: 'gemini', name: 'gemini-4-carbon' },
      }),
    ).toEqual({ defaultModel: OPUS });
    expect(defaultAfterSync({ defaultModel: SONNET }, [], null)).toEqual({ defaultModel: null });
  });

  it('writes it to the settings at sign-in, and keeps the flag only when Command Center says there is no choice', async () => {
    stubChrome({ 'nb.settings': { defaultModel: SONNET, reasoning: 'low' } });
    const { syncCommandCenterProviders } = await import('../command-center-providers');
    const { settingsStorage } = await import('../settings');
    await syncCommandCenterProviders(
      connection({
        models: [{ provider: 'claude', name: 'claude-opus-5-5' }],
        defaultModel: { provider: 'claude', name: 'claude-opus-5-5' },
        modelChoice: false,
      }) as never,
    );
    const settings = await settingsStorage.get();
    expect(settings.defaultModel).toEqual(OPUS);
    expect(settings.reasoning).toBe('medium');
  });
});

describe('model requests through Command Center', () => {
  it('puts the access token where the SDK put its placeholder key', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(Object.fromEntries(new Headers(init.headers).entries()));
      return new Response('{}', { status: 200 });
    });
    const { commandCenterFetch } = await import('../command-center');
    await commandCenterFetch(`${BASE}/api/ai-browser/llm/anthropic/messages`, {
      method: 'POST',
      headers: { 'x-api-key': 'command-center' },
    });
    await commandCenterFetch(`${BASE}/api/ai-browser/llm/openai/responses`, {
      method: 'POST',
      headers: { Authorization: 'Bearer command-center' },
    });
    expect(seen[0]['x-api-key']).toBe('ks_oauth_at_old');
    expect(seen[0].authorization).toBeUndefined();
    expect(seen[1].authorization).toBe('Bearer ks_oauth_at_old');
  });

  it('renews an access token that is about to run out, before the request', async () => {
    stubChrome({ 'kai.commandCenter': connection({ expiresAt: new Date(Date.now() + 60_000).toISOString() }) });
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/oauth/token')) {
        expect(String(init.body)).toContain('grant_type=refresh_token');
        return Response.json({ access_token: 'ks_oauth_at_new', refresh_token: 'ks_oauth_rt_1', expires_in: 43200 });
      }
      if (String(url).endsWith('/api/ai-browser/me')) {
        return Response.json({ user: connection().user, models: connection().models });
      }
      if (String(url).endsWith('/api/mcp')) return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
      return new Response(new Headers(init.headers).get('authorization'), { status: 200 });
    });
    const { commandCenterFetch, commandCenterStorage } = await import('../command-center');
    const answer = await commandCenterFetch(`${BASE}/api/ai-browser/llm/openai/responses`, {
      method: 'POST',
      headers: { Authorization: 'Bearer command-center' },
    });
    expect(await answer.text()).toBe('Bearer ks_oauth_at_new');
    expect(calls[0]).toBe(`${BASE}/api/oauth/token`);
    expect((await commandCenterStorage.get())?.accessToken).toBe('ks_oauth_at_new');
  });

  it('signs out when Command Center refuses the refresh token', async () => {
    stubChrome({ 'kai.commandCenter': connection({ expiresAt: new Date(Date.now() - 1000).toISOString() }) });
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: 'invalid_grant', error_description: 'Refresh token is not valid.' }, { status: 400 }),
    );
    const { freshConnection, commandCenterStorage } = await import('../command-center');
    await expect(freshConnection()).rejects.toThrow(/Sign in again/);
    expect(await commandCenterStorage.get()).toBeNull();
  });
});

describe('Command Center tool calls', () => {
  it('sends a JSON-RPC tools/call and returns the text and the error mark', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    let body: { method?: string; params?: { name?: string; arguments?: unknown } } = {};
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { isError: true, content: [{ type: 'text', text: 'Not permitted' }] },
      });
    });
    const { callCommandCenterTool } = await import('../command-center');
    const result = await callCommandCenterTool('get_payment_analytics', { window: 'MTD' });
    expect(body.method).toBe('tools/call');
    expect(body.params).toEqual({ name: 'get_payment_analytics', arguments: { window: 'MTD' } });
    expect(result).toEqual({ text: 'Not permitted', isError: true });
  });
});

describe('the address each SDK calls', () => {
  it('is Command Center’s model route plus only the endpoint, with the token where the key goes', async () => {
    stubChrome({
      'kai.commandCenter': connection({
        models: [...connection().models, { provider: 'gemini', name: 'gemini-4-carbon' }],
      }),
    });
    const sent: Array<{ url: string; key: string | null; auth: string | null; model?: string }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      sent.push({
        url: String(url),
        key: headers.get('x-api-key'),
        auth: headers.get('authorization'),
        model: JSON.parse(String(init.body)).model,
      });
      return Response.json({ error: { message: 'stop here' } }, { status: 400 });
    });
    const { generateText } = await import('ai');
    const { createModel } = await import('@src/llm');
    const { commandCenterFetch } = await import('../command-center');
    const { commandCenterProviders } = await import('../command-center-providers');
    const cards = commandCenterProviders(
      connection({ models: [...connection().models, { provider: 'gemini', name: 'gemini-4-carbon' }] }) as never,
      [],
    );
    for (const card of cards) {
      const chat = createModel(
        { kind: card.kind, modelName: card.models[0].name, apiKey: 'command-center', baseUrl: card.baseUrl },
        { fetch: commandCenterFetch },
      );
      await generateText({ model: chat.model, prompt: 'hi', maxRetries: 0 }).catch(() => undefined);
    }
    // Command Center's route is /api/ai-browser/llm/<service>/<path>, and <path> must be the bare endpoint.
    expect(sent.map(s => s.url)).toEqual([
      `${BASE}/api/ai-browser/llm/anthropic/messages`,
      `${BASE}/api/ai-browser/llm/openai/responses`,
      `${BASE}/api/ai-browser/llm/gemini/models/gemini-4-carbon:generateContent`,
    ]);
    expect(sent[0].key).toBe('ks_oauth_at_old');
    expect(sent[1].auth).toBe('Bearer ks_oauth_at_old');
    expect(sent[2].auth).toBe('Bearer ks_oauth_at_old');
    // Gemini's model is in its address; its body names none.
    expect(sent.map(s => s.model)).toEqual(['claude-sonnet-5-5', 'gpt-6.2-sol', undefined]);
    expect(JSON.stringify(sent)).not.toContain('command-center');
  });

  it('has no Grok card, and still has the address Grok makes images and videos at', async () => {
    stubChrome();
    const { commandCenterBaseUrl, commandCenterProviders } = await import('../command-center-providers');
    const grok = { provider: 'grok', name: 'grok-4.7' };
    const cards = commandCenterProviders(connection({ models: [...connection().models, grok] }) as never, []);
    expect(cards.map(c => c.id)).toEqual(['cc-claude', 'cc-openai']);
    expect(commandCenterBaseUrl(BASE, 'grok')).toBe(`${BASE}/api/ai-browser/llm/xai`);
  });
});

describe("Bash AI's own tools and the brief", () => {
  const own = {
    name: 'read_sop',
    description: 'Read one SOP.',
    inputSchema: {},
    readOnly: true,
    via: 'bash-ai' as const,
  };

  it('lists its own tools first and drops an MCP tool of the same name', async () => {
    stubChrome();
    const { allCommandCenterTools } = await import('../command-center');
    const tools = allCommandCenterTools({
      tools: [
        { name: 'read_sop', description: 'old', inputSchema: {}, readOnly: true },
        { name: 'list_clients', description: '', inputSchema: {}, readOnly: true },
      ],
      knowledge: { brief: 'b', tools: [own], at: AT_NOW },
    });
    expect(tools.map(t => [t.name, t.via])).toEqual([
      ['read_sop', 'bash-ai'],
      ['list_clients', undefined],
    ]);
  });

  it("sends its own tools to Bash AI's route and the rest to MCP", async () => {
    stubChrome({ 'kai.commandCenter': connection({ knowledge: { brief: 'b', tools: [own], at: AT_NOW } }) });
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      urls.push(String(url));
      if (String(url).endsWith('/api/ai-browser/tools/call')) {
        // `panel`: this panel shows how_to_video's videos itself.
        expect(JSON.parse(String(init.body))).toEqual({
          name: 'read_sop',
          arguments: { id: 'doc1' },
          panel: { howTo: true },
        });
        return Response.json({ text: 'Step 1…', isError: false });
      }
      return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'clients' }] } });
    });
    const { callCommandCenterTool } = await import('../command-center');
    expect(await callCommandCenterTool('read_sop', { id: 'doc1' })).toEqual({ text: 'Step 1…', isError: false });
    expect(await callCommandCenterTool('list_clients', {})).toEqual({ text: 'clients', isError: false });
    expect(urls).toEqual([`${BASE}/api/ai-browser/tools/call`, `${BASE}/api/mcp`]);
  });

  it("renews a How To video's links, keeping only Command Center's own, and throws its words when it refuses", async () => {
    stubChrome({ 'kai.commandCenter': connection({ expiresAt: new Date(Date.now() + 3_600_000).toISOString() }) });
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(String(url));
      if (String(url).endsWith('/tutorials/churn-risk')) {
        return Response.json({
          video: {
            id: 'churn-risk',
            title: 'How the Churn Risk Detector works',
            play: `${BASE}/api/ai-browser/tutorials/churn-risk/video?exp=1&sig=x`,
            poster: 'https://elsewhere.example/p.jpg',
            page: { name: 'Churn Risk Detector', url: `${BASE}/clients?tab=churn-risk` },
          },
        });
      }
      return Response.json({ error: "Your role can't open the page this video is about." }, { status: 403 });
    });
    const { renewHowToLinks } = await import('../command-center');
    expect(await renewHowToLinks('churn-risk')).toEqual({
      play: `${BASE}/api/ai-browser/tutorials/churn-risk/video?exp=1&sig=x`,
      poster: null,
    });
    expect(urls[0]).toBe(`${BASE}/api/ai-browser/tutorials/churn-risk`);
    await expect(renewHowToLinks('cashflow-overview')).rejects.toThrow(/can't open the page/);
  });

  it("keeps Command Center's read-only mark on its own tools, so remember asks first", async () => {
    stubChrome({ 'kai.commandCenter': connection({ expiresAt: new Date(Date.now() + 3_600_000).toISOString() }) });
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).endsWith('/api/ai-browser/knowledge')) {
        return Response.json({
          brief: 'new brief',
          tools: [
            { name: 'search_knowledge', description: 'Search.', inputSchema: {}, annotations: { readOnlyHint: true } },
            { name: 'remember', description: 'Save.', inputSchema: {}, annotations: { readOnlyHint: false } },
          ],
          at: AT_NOW,
        });
      }
      return new Response('unexpected', { status: 500 });
    });
    const { refreshKnowledge, commandCenterStorage } = await import('../command-center');
    await refreshKnowledge();
    const saved = await commandCenterStorage.get();
    expect(saved?.knowledge?.brief).toBe('new brief');
    expect(saved?.knowledge?.tools.map(t => [t.name, t.readOnly, t.via])).toEqual([
      ['search_knowledge', true, 'bash-ai'],
      ['remember', false, 'bash-ai'],
    ]);
  });

  it("reads the side views from Command Center with the person's token", async () => {
    stubChrome({ 'kai.commandCenter': connection({ expiresAt: new Date(Date.now() + 3_600_000).toISOString() }) });
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      urls.push(String(url));
      expect(new Headers(init.headers).get('Authorization')).toMatch(/^Bearer /);
      if (String(url).includes('/api/ai-browser/panel?known='))
        return Response.json({ data: { views: ['tasks', 'lists'] } });
      return Response.json({ data: { view: 'tasks', tasks: [], source: 'clickup' } });
    });
    const { readPanel, readPanelViews } = await import('../command-center');
    expect(await readPanelViews()).toEqual(['tasks', 'lists']);
    expect(await readPanel('tasks')).toMatchObject({ tasks: [], source: 'clickup' });
    expect(urls).toEqual([
      `${BASE}/api/ai-browser/panel?known=tasks,prep,lists,quality,churn,videos,automations`,
      `${BASE}/api/ai-browser/panel?view=tasks`,
    ]);
  });

  it('keeps working with a Command Center that has no brief yet', async () => {
    stubChrome({ 'kai.commandCenter': connection({ expiresAt: new Date(Date.now() + 60_000).toISOString() }) });
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).endsWith('/api/oauth/token')) {
        return Response.json({ access_token: 'ks_oauth_at_new', refresh_token: 'ks_oauth_rt_1', expires_in: 43200 });
      }
      if (String(url).endsWith('/api/ai-browser/me')) return Response.json({ user: connection().user, models: [] });
      if (String(url).endsWith('/api/ai-browser/knowledge')) return new Response('not found', { status: 404 });
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    });
    const { renewCommandCenter } = await import('../command-center');
    const renewed = await renewCommandCenter();
    expect(renewed.knowledge).toBeUndefined();
    expect(renewed.accessToken).toBe('ks_oauth_at_new');
  });
});

describe('a fresh brief when a conversation starts', () => {
  const knowledge = (at: string) => ({ brief: 'old brief', tools: [], at });
  const briefFetch =
    (calls: string[], delayMs = 0) =>
    async (url: string) => {
      calls.push(String(url).replace(BASE, ''));
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      return Response.json({ brief: 'new brief with what was learned', tools: [], at: new Date().toISOString() });
    };

  it('reads the brief again when the saved one is older than ten minutes', async () => {
    const data = stubChrome({
      'kai.commandCenter': connection({ knowledge: knowledge(new Date(Date.now() - 11 * 60_000).toISOString()) }),
    });
    const calls: string[] = [];
    vi.stubGlobal('fetch', briefFetch(calls));
    const { freshBrief } = await import('../command-center');
    await freshBrief();
    expect(calls).toEqual(['/api/ai-browser/knowledge']);
    expect((data['kai.commandCenter'] as { knowledge: { brief: string } }).knowledge.brief).toBe(
      'new brief with what was learned',
    );
  });

  it('asks nothing when the brief is recent, or when nobody is signed in', async () => {
    stubChrome({
      'kai.commandCenter': connection({ knowledge: knowledge(new Date(Date.now() - 2 * 60_000).toISOString()) }),
    });
    const calls: string[] = [];
    vi.stubGlobal('fetch', briefFetch(calls));
    const { freshBrief } = await import('../command-center');
    await freshBrief();
    stubChrome({});
    await freshBrief();
    expect(calls).toEqual([]);
  });

  it('never holds a first message longer than its wait, and keeps the old brief when the read fails', async () => {
    const data = stubChrome({
      'kai.commandCenter': connection({ knowledge: knowledge(new Date(Date.now() - 60 * 60_000).toISOString()) }),
    });
    const calls: string[] = [];
    vi.stubGlobal('fetch', briefFetch(calls, 300));
    const { freshBrief } = await import('../command-center');
    const started = Date.now();
    await freshBrief(10 * 60_000, 40);
    expect(Date.now() - started).toBeLessThan(250);
    expect((data['kai.commandCenter'] as { knowledge: { brief: string } }).knowledge.brief).toBe('old brief');
    // The slow read still lands, for the next message.
    await new Promise(resolve => setTimeout(resolve, 400));
    expect((data['kai.commandCenter'] as { knowledge: { brief: string } }).knowledge.brief).toBe(
      'new brief with what was learned',
    );

    vi.stubGlobal('fetch', async () => new Response('down', { status: 500 }));
    const failing = stubChrome({
      'kai.commandCenter': connection({ knowledge: knowledge(new Date(Date.now() - 60 * 60_000).toISOString()) }),
    });
    await expect(freshBrief()).resolves.toBeUndefined();
    expect((failing['kai.commandCenter'] as { knowledge: { brief: string } }).knowledge.brief).toBe('old brief');
  });
});

describe('a fresh copy of what Command Center offers (2026-12-03)', () => {
  type Saved = { tools: { name: string }[]; defaultModel?: { name: string }; syncedAt: string; accessToken: string };
  /** Command Center after a deploy: a new company model and a new tool. */
  const deployed =
    (calls: string[], meStatus: () => number = () => 200) =>
    async (url: string, init?: RequestInit) => {
      const path = String(url).replace(BASE, '');
      calls.push(path);
      if (path === '/api/oauth/token') {
        return Response.json({ access_token: 'ks_oauth_at_new', refresh_token: 'ks_oauth_rt_1', expires_in: 43_200 });
      }
      if (path === '/api/ai-browser/me') {
        const status = meStatus();
        if (status !== 200) return Response.json({ error: 'invalid_token' }, { status });
        return Response.json({
          user: connection().user,
          models: [{ provider: 'claude', name: 'claude-opus-5-5' }],
          defaultModel: { provider: 'claude', name: 'claude-opus-5-5' },
          defaultReasoning: 'xhigh',
        });
      }
      if (path === '/api/mcp') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
        expect(body.method).toBe('tools/list');
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: { tools: [{ name: 'assign_media_buyer', description: 'Sets the media buyer.' }] },
        });
      }
      if (path === '/api/ai-browser/knowledge') return Response.json({ brief: 'brief', tools: [], at: AT_NOW });
      return new Response('unexpected', { status: 404 });
    };

  it('reads the models and tools again when the copy is older than 15 minutes, even with a brief read just now', async () => {
    // The brief is read every ten minutes on its own; before this fix that kept the old models and tools for 12 hours.
    const data = stubChrome({
      'kai.commandCenter': connection({
        syncedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        knowledge: { brief: 'old brief', tools: [], at: AT_NOW },
      }),
    });
    const calls: string[] = [];
    vi.stubGlobal('fetch', deployed(calls));
    const { freshCommandCenter } = await import('../command-center');
    await freshCommandCenter();
    const saved = data['kai.commandCenter'] as Saved;
    expect(saved.tools.map(t => t.name)).toEqual(['assign_media_buyer']);
    expect(saved.defaultModel?.name).toBe('claude-opus-5-5');
    expect(Date.now() - Date.parse(saved.syncedAt)).toBeLessThan(5_000);
    // The access token there was is used: no renewal.
    expect(calls).not.toContain('/api/oauth/token');
    expect(saved.accessToken).toBe('ks_oauth_at_old');
  });

  it('asks nothing when the copy is recent, unless told to read now (a reload of the extension)', async () => {
    stubChrome({ 'kai.commandCenter': connection({ syncedAt: new Date(Date.now() - 5 * 60_000).toISOString() }) });
    const calls: string[] = [];
    vi.stubGlobal('fetch', deployed(calls));
    const { freshCommandCenter } = await import('../command-center');
    await freshCommandCenter();
    expect(calls).toEqual([]);
    await freshCommandCenter(0);
    expect(calls).toContain('/api/ai-browser/me');
  });

  it('renews the sign-in when Command Center refuses the token, and keeps the old copy when it is down', async () => {
    const data = stubChrome({
      'kai.commandCenter': connection({ syncedAt: new Date(Date.now() - 60 * 60_000).toISOString() }),
    });
    const calls: string[] = [];
    let first = true;
    vi.stubGlobal(
      'fetch',
      deployed(calls, () => {
        const status = first ? 401 : 200;
        first = false;
        return status;
      }),
    );
    const { freshCommandCenter } = await import('../command-center');
    await freshCommandCenter();
    expect(calls.filter(c => c === '/api/oauth/token')).toHaveLength(1);
    expect((data['kai.commandCenter'] as Saved).tools.map(t => t.name)).toEqual(['assign_media_buyer']);

    vi.resetModules();
    const down = stubChrome({
      'kai.commandCenter': connection({ syncedAt: new Date(Date.now() - 60 * 60_000).toISOString() }),
    });
    vi.stubGlobal('fetch', async () => new Response('down', { status: 502 }));
    const again = await import('../command-center');
    await expect(again.freshCommandCenter()).resolves.toBeUndefined();
    expect((down['kai.commandCenter'] as Saved).defaultModel?.name).toBe('claude-sonnet-5-5');
  });

  it('never holds a first message longer than its wait', async () => {
    stubChrome({ 'kai.commandCenter': connection({ syncedAt: new Date(Date.now() - 60 * 60_000).toISOString() }) });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      await new Promise(resolve => setTimeout(resolve, 300));
      return deployed([])(url, init);
    });
    const { freshCommandCenter } = await import('../command-center');
    const started = Date.now();
    await freshCommandCenter(15 * 60_000, 40);
    expect(Date.now() - started).toBeLessThan(250);
  });
});

describe('view as (a developer sees Bash AI as another member)', () => {
  const VIEWED = { id: 'm2', name: 'Zach', role: 'csm' };
  const headerOf = (init?: RequestInit) => new Headers(init?.headers).get('X-Bash-AI-View-As');

  it('sends the view-as header on every Command Center request only while viewing as someone', async () => {
    stubChrome({ 'kai.commandCenter': connection(), 'kai.viewAs': VIEWED });
    const seen: Array<[string, string | null]> = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      seen.push([String(url).replace(BASE, ''), headerOf(init)]);
      if (String(url).endsWith('/api/ai-browser/view-as'))
        return Response.json({ data: { allowed: true, members: [] } });
      if (String(url).endsWith('/api/mcp')) {
        return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } });
      }
      return Response.json({});
    });
    const { callCommandCenterTool, commandCenterFetch, listViewAsMembers, viewAsStorage } =
      await import('../command-center');
    await callCommandCenterTool('list_clients', {});
    await commandCenterFetch(`${BASE}/api/ai-browser/llm/anthropic/messages`, {
      method: 'POST',
      headers: { 'x-api-key': 'placeholder' },
    });
    // The member list is always asked as the person signed in.
    await listViewAsMembers();
    await viewAsStorage.set(null);
    await callCommandCenterTool('list_clients', {});
    expect(seen).toEqual([
      ['/api/mcp', 'm2'],
      ['/api/ai-browser/llm/anthropic/messages', 'm2'],
      ['/api/ai-browser/view-as', null],
      ['/api/mcp', null],
    ]);
  });

  it('reads the member viewed as, with the real person beside it, and back again on exit', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/ai-browser/me')) {
        return headerOf(init)
          ? Response.json({
              user: { id: 'm2', name: 'Zach', email: 'z@example.com', role: 'csm' },
              viewer: { id: 'm1', name: 'Aaron' },
              models: [],
            })
          : Response.json({ user: connection().user, models: [] });
      }
      if (String(url).endsWith('/api/ai-browser/knowledge')) return new Response('not found', { status: 404 });
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    });
    const { setViewAs } = await import('../command-center');
    const viewing = await setViewAs(VIEWED);
    expect([viewing.user.name, viewing.viewer?.name]).toEqual(['Zach', 'Aaron']);
    const back = await setViewAs(null);
    expect([back.user.name, back.viewer]).toEqual(['Aaron', undefined]);
  });

  it('drops a view-as Command Center refuses, says why, and reads as the person signed in again', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/ai-browser/me')) {
        return headerOf(init)
          ? Response.json({ error: 'That member is not active.' }, { status: 403 })
          : Response.json({ user: connection().user, models: [] });
      }
      if (String(url).endsWith('/api/ai-browser/knowledge')) return new Response('not found', { status: 404 });
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    });
    const { commandCenterStorage, setViewAs, viewAsStorage } = await import('../command-center');
    await expect(setViewAs({ id: 'gone', name: 'Former', role: 'isa' })).rejects.toThrow('That member is not active.');
    expect(await viewAsStorage.get()).toBeNull();
    const saved = await commandCenterStorage.get();
    expect([saved?.user.name, saved?.viewer]).toEqual(['Aaron', undefined]);
  });

  it('hides the picker from a person Command Center does not let view as others', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    vi.stubGlobal('fetch', async () => Response.json({ error: 'Developers only.' }, { status: 403 }));
    const { listViewAsMembers } = await import('../command-center');
    expect(await listViewAsMembers()).toEqual({ allowed: false, members: [] });
  });
});

describe('ad videos and the Videos view', () => {
  const request = {
    client: 'Lux Design Builds',
    source: { script: 'Your kitchen, done in 10 days.' },
    style: 'karaoke',
    voice: 'Rachel',
    sizes: ['9x16'],
  };

  it('names the views this build can show, and leaves out one it cannot', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    let asked = '';
    vi.stubGlobal('fetch', async (url: string) => {
      asked = String(url);
      return Response.json({ data: { views: ['tasks', 'videos', 'something-new'] } });
    });
    const { readPanelViews } = await import('../command-center');
    expect(await readPanelViews()).toEqual(['tasks', 'videos']);
    expect(asked).toBe(`${BASE}/api/ai-browser/panel?known=tasks,prep,lists,quality,churn,videos,automations`);
  });

  it("reads render_ad_video's choices from Command Center, and none for a role without ad videos", async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    vi.stubGlobal('fetch', async () =>
      Response.json({
        data: {
          styles: ['pop', 7],
          voices: [{ id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel' }, { id: 3 }],
          sizes: ['9x16', '1x1'],
          defaultSizes: ['9x16'],
          quota: { limit: 10, used: 2 },
          connected: true,
        },
      }),
    );
    const { readVideoOptions } = await import('../command-center');
    // A Command Center that sends no script limits yet: the length is checked there only; the cap is the usual 10.
    expect(await readVideoOptions()).toEqual({
      styles: ['pop'],
      voices: [{ id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel' }],
      sizes: ['9x16', '1x1'],
      defaultSizes: ['9x16'],
      quota: { limit: 10, used: 2 },
      connected: true,
      script: null,
      maxBatchJobs: 10,
      typicalMinutes: null,
    });
    vi.stubGlobal('fetch', async () => Response.json({ error: "Sam's role can't make ad videos." }, { status: 403 }));
    expect(await readVideoOptions()).toBeNull();
  });

  it("takes the script limits, the batch cap and the typical time from Command Center, and drops ones that don't fit", async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    const answer = (extra: Record<string, unknown>) =>
      vi.stubGlobal('fetch', async () =>
        Response.json({ data: { styles: ['pop'], voices: [], sizes: ['9x16'], defaultSizes: ['9x16'], ...extra } }),
      );
    const { readVideoOptions } = await import('../command-center');
    answer({
      script: { minWords: 45, maxWords: 160, minSeconds: 15, maxSeconds: 60 },
      maxBatchJobs: 6,
      typicalMinutes: 4,
    });
    expect(await readVideoOptions()).toMatchObject({
      script: { minWords: 45, maxWords: 160, minSeconds: 15, maxSeconds: 60 },
      maxBatchJobs: 6,
      typicalMinutes: 4,
    });
    answer({
      script: { minWords: 200, maxWords: 100, minSeconds: 15, maxSeconds: 60 },
      maxBatchJobs: -1,
      typicalMinutes: 'soon',
    });
    expect(await readVideoOptions()).toMatchObject({ script: null, maxBatchJobs: 10, typicalMinutes: null });
  });

  it("reads a client's guide, or the newest clients, with the token in the header only", async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    const asked: string[] = [];
    const guide = {
      client: { id: 'c1', name: 'The Shower Guys' },
      scripts: [
        {
          taskId: '17tu7rphxxf',
          title: 'Price objection owner video',
          url: 'https://app.clickup.com/t/17tu7rphxxf',
          status: 'due for review',
          approvedBy: 'AJ',
          approvedOn: 'Nov 27',
          script: 'I know, a brand-new shower…',
          words: 98,
          seconds: 36,
          bracketNotes: [],
        },
        { taskId: 4 },
      ],
      scriptsNotApproved: 1,
      rules: [{ label: 'Service & Material Rules', text: '❌ Tile. Never show it in the ads.' }, { label: 1 }],
      styles: [{ name: 'pop', description: 'Bright words.' }],
      voices: [{ id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel' }],
      design: { kind: 'neutral', note: 'No client design.' },
      problems: [],
      extra: 'ignored',
    };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(String(url));
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer ks_oauth_at_old');
      return String(url).includes('recent=')
        ? Response.json({ data: { recent: [{ id: 'c9', name: 'SIR Home Improvement', signedUp: '2026-11-09' }, {}] } })
        : Response.json({ data: { guide } });
    });
    const { readAdVideoGuide } = await import('../command-center');
    const read = await readAdVideoGuide({ client: 'Shower Guys & Co' });
    expect(asked[0]).toBe(`${BASE}/api/ai-browser/videos/guide?client=Shower+Guys+%26+Co`);
    expect('guide' in read && read.guide.scripts.map(s => s.taskId)).toEqual(['17tu7rphxxf']);
    expect('guide' in read && read.guide.rules).toEqual([
      { label: 'Service & Material Rules', text: '❌ Tile. Never show it in the ads.' },
    ]);
    expect('guide' in read && Object.keys(read.guide)).not.toContain('extra');
    expect(await readAdVideoGuide({ recent: 3 })).toEqual({
      recent: [{ id: 'c9', name: 'SIR Home Improvement', signedUp: '2026-11-09' }],
    });
    expect(asked[1]).toBe(`${BASE}/api/ai-browser/videos/guide?recent=3`);
  });

  it("throws Command Center's own words when the guide is refused", async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { error: 'No client is called "Nobody". Use the client\'s name as Command Center has it, or its id.' },
        { status: 404 },
      ),
    );
    const { readAdVideoGuide, CommandCenterError } = await import('../command-center');
    const error = await readAdVideoGuide({ client: 'Nobody' }).catch(e => e);
    expect(error).toBeInstanceOf(CommandCenterError);
    expect(error.message).toMatch(/^No client is called "Nobody"/);
    expect(error.status).toBe(404);
  });

  it('sends the request with the token in the header only, and answers with the job at once', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    let sent: { url: string; init: RequestInit } | null = null;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent = { url: String(url), init };
      return Response.json(
        { data: { job_id: 'cjob1', status: 'queued', client: 'Lux Design Builds', voice: 'Rachel', sizes: ['9x16'] } },
        { status: 202 },
      );
    });
    const { requestAdVideo } = await import('../command-center');
    expect(await requestAdVideo(request)).toEqual({
      jobId: 'cjob1',
      status: 'queued',
      error: null,
      client: 'Lux Design Builds',
      style: 'karaoke',
      voice: 'Rachel',
      sizes: ['9x16'],
    });
    const { url, init } = sent!;
    expect(url).toBe(`${BASE}/api/ai-browser/videos`);
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer ks_oauth_at_old');
    expect(JSON.parse(String(init.body))).toEqual(request);
    expect(String(init.body)).not.toContain('ks_oauth');
  });

  it("throws Command Center's own words when it refuses", async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: 'That is 10 videos in the last 24 hours, the daily limit of 10.' }, { status: 429 }),
    );
    const { requestAdVideo, CommandCenterError } = await import('../command-center');
    const error = await requestAdVideo(request).catch(e => e);
    expect(error).toBeInstanceOf(CommandCenterError);
    expect(error.message).toBe('That is 10 videos in the last 24 hours, the daily limit of 10.');
    expect(error.status).toBe(429);
  });

  it('reads the revision choices and asks for changes, with the token in the header only', async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    const sent: Array<{ url: string; method: string; body: unknown; auth: string | null }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      sent.push({
        url: String(url),
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(String(init.body)) : null,
        auth: new Headers(init.headers).get('Authorization'),
      });
      return String(url).endsWith('/revise-options')
        ? Response.json({
            data: {
              styles: [{ name: 'pop', description: 'x' }],
              voices: [],
              scripts: [],
              scriptsProblem: null,
              current: { style: 'pop', voice: 'John' },
            },
          })
        : Response.json({ data: { job: { id: 'cjob2', rootId: 'cjob1', version: 2, status: 'queued' } } });
    });
    const { readReviseOptions, requestRevision } = await import('../command-center');
    expect((await readReviseOptions('cjob1')).current).toEqual({ style: 'pop', voice: 'John' });
    expect(await requestRevision('cjob1', { note: 'Captions are too small', style: 'karaoke' })).toMatchObject({
      id: 'cjob2',
      version: 2,
    });
    expect(sent.map(s => [s.method, s.url])).toEqual([
      ['GET', `${BASE}/api/ai-browser/videos/cjob1/revise-options`],
      ['POST', `${BASE}/api/ai-browser/videos/cjob1/revise`],
    ]);
    expect(sent[1].body).toEqual({ note: 'Captions are too small', style: 'karaoke' });
    expect(sent.every(s => s.auth === 'Bearer ks_oauth_at_old')).toBe(true);
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: 'There is a newer version of this video: ask for changes on that one.' }, { status: 409 }),
    );
    const error = await requestRevision('cjob1', { note: 'Again' }).catch(e => e);
    expect(error.message).toBe('There is a newer version of this video: ask for changes on that one.');
    expect(error.status).toBe(409);
  });

  it("sends a manager's review to the job's own address", async () => {
    stubChrome({ 'kai.commandCenter': connection() });
    let sent: { url: string; body: unknown } | null = null;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent = { url: String(url), body: JSON.parse(String(init.body)) };
      return Response.json({ data: { job: { id: 'cjob1', review: 'approved' } } });
    });
    const { reviewVideo } = await import('../command-center');
    expect(await reviewVideo('cjob1', 'approved')).toEqual({ id: 'cjob1', review: 'approved' });
    expect(sent).toEqual({ url: `${BASE}/api/ai-browser/videos/cjob1/review`, body: { decision: 'approved' } });
  });
});
