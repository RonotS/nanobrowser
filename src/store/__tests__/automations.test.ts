// The calls behind automations: whose they are, what an older Command Center answers, and the number that is kept.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const BASE = 'https://cc.example';
const calls: Array<{ path: string; method: string; body: unknown }> = [];
let answer: (path: string, method: string) => Response;

function start(stored: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = {
    'kai.commandCenter': {
      url: BASE,
      clientId: 'c',
      accessToken: 'ks_oauth_at_1',
      refreshToken: 'ks_oauth_rt_1',
      expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
      user: { id: 'm1', name: 'Dana', email: 'd@example.com', role: 'manager' },
      models: [],
      tools: [],
      syncedAt: new Date().toISOString(),
    },
    ...stored,
  };
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string[]) =>
          Object.fromEntries([keys].flat().flatMap(k => (k in data ? [[k, data[k]] as const] : []))),
        set: async (items: Record<string, unknown>) => void Object.assign(data, items),
        onChanged: { addListener: () => undefined },
      },
    },
  });
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const path = String(url).replace(`${BASE}/api/ai-browser/automations`, '');
    const method = init.method ?? 'GET';
    calls.push({ path, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer ks_oauth_at_1');
    return answer(path, method);
  });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_COMMAND_CENTER_URL', BASE);
  calls.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('automations', () => {
  it('sends the request with the choice for each change', async () => {
    start();
    answer = () => json({ data: { id: 'a1', text: 'Saved.' } });
    const { saveAutomation } = await import('../automations');
    expect(await saveAutomation({ title: 'T' }, ['auto', 'ask'])).toEqual({ id: 'a1', text: 'Saved.' });
    expect(calls).toEqual([
      { path: '', method: 'POST', body: { arguments: { title: 'T' }, choices: ['auto', 'ask'] } },
    ]);
  });

  it('has no card for a Command Center without automations, and gives a refusal in its own words', async () => {
    start();
    const { previewAutomation } = await import('../automations');
    answer = () => new Response('not found', { status: 404 });
    expect(await previewAutomation({})).toBeNull();
    answer = () => json({ error: 'That time has already passed.' }, 400);
    await expect(previewAutomation({})).rejects.toThrow('That time has already passed.');
  });

  it('keeps the new number after a result is read or all are', async () => {
    start();
    answer = () => json({ data: { count: 1, running: 0 } });
    const { automationNewsStorage, markAllRead, markRunRead } = await import('../automations');
    await markRunRead('r/1');
    expect(await automationNewsStorage.get()).toEqual({ count: 1, running: 0 });
    answer = () => json({ data: { count: 0, running: 0 } });
    await markAllRead();
    expect(await automationNewsStorage.get()).toEqual({ count: 0, running: 0 });
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['POST /runs/r%2F1', 'POST /news']);
  });

  it("leaves the person's own number alone while they view as someone, and reads nothing for them", async () => {
    start({ 'kai.viewAs': { id: 'm2', name: 'Sam', role: 'csm' }, 'kai.automationNews': { count: 3, running: 0 } });
    answer = () => json({ data: { count: 9, running: 0 } });
    const { markAllRead, markRunRead, readAutomationNews } = await import('../automations');
    expect(await readAutomationNews()).toEqual({ count: 3, running: 0 });
    await markRunRead('r1');
    await markAllRead();
    expect(calls).toEqual([]);
  });

  it('shows nothing, the number, or 99+', async () => {
    start();
    const { badgeText } = await import('../automations');
    expect([0, -1, 1, 99, 100].map(badgeText)).toEqual(['', '', '1', '99', '99+']);
  });
});
