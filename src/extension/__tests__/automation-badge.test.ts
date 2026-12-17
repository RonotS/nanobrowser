// The number on the icon: asked for at the start and by an alarm, drawn when it changes, gone on sign-out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const badge: Array<string> = [];
const alarms: Array<{ name: string; delayInMinutes: number }> = [];
let onAlarm: ((alarm: { name: string }) => void) | undefined;
let answer: () => Promise<{ count: number; running: number }>;

const connection = { value: { url: 'https://cc.example', user: { id: 'u1' } } as object | null };
const news = { value: null as { count: number; running: number } | null };
const heard = { news: [] as Array<() => void>, connection: [] as Array<() => void> };

vi.mock('@src/store/automations', () => ({
  badgeText: (n: number) => (n <= 0 ? '' : String(n)),
  automationNewsStorage: {
    get: async () => news.value,
    set: async (v: typeof news.value) => {
      news.value = v;
      heard.news.forEach(f => f());
    },
    getSnapshot: () => news.value,
    subscribe: (f: () => void) => heard.news.push(f),
  },
  readAutomationNews: async () => {
    news.value = await answer();
    heard.news.forEach(f => f());
    return news.value;
  },
}));
vi.mock('@src/store/command-center', () => ({
  commandCenterStorage: {
    get: async () => connection.value,
    getSnapshot: () => connection.value,
    subscribe: (f: () => void) => heard.connection.push(f),
  },
}));

beforeEach(() => {
  vi.resetModules();
  badge.length = alarms.length = heard.news.length = heard.connection.length = 0;
  news.value = null;
  connection.value = { url: 'https://cc.example', user: { id: 'u1' } };
  answer = async () => ({ count: 0, running: 0 });
  vi.stubGlobal('chrome', {
    action: {
      setBadgeText: async ({ text }: { text: string }) => void badge.push(text),
      setBadgeBackgroundColor: async () => undefined,
      setBadgeTextColor: async () => undefined,
    },
    alarms: {
      create: async (name: string, o: { delayInMinutes: number }) => void alarms.push({ name, ...o }),
      onAlarm: { addListener: (f: typeof onAlarm) => (onAlarm = f) },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('the number on the icon', () => {
  it('shows what waits to be read, and asks again by an alarm', async () => {
    answer = async () => ({ count: 2, running: 0 });
    const { watchAutomationBadge } = await import('../automation-badge');
    watchAutomationBadge();
    await settle();
    expect(badge.at(-1)).toBe('2');
    expect(alarms.at(-1)).toMatchObject({ name: 'kai-automation-news', delayInMinutes: 5 });
    answer = async () => ({ count: 3, running: 0 });
    onAlarm?.({ name: 'something-else' });
    await settle();
    expect(badge.at(-1)).toBe('2');
    onAlarm?.({ name: 'kai-automation-news' });
    await settle();
    expect(badge.at(-1)).toBe('3');
  });

  it('asks sooner while a run goes on', async () => {
    answer = async () => ({ count: 0, running: 1 });
    const { refreshAutomationBadge } = await import('../automation-badge');
    await refreshAutomationBadge();
    expect(alarms.at(-1)?.delayInMinutes).toBe(1);
  });

  it('follows a panel that read a result, and clears with nothing left', async () => {
    answer = async () => ({ count: 1, running: 0 });
    const { watchAutomationBadge } = await import('../automation-badge');
    watchAutomationBadge();
    await settle();
    news.value = { count: 0, running: 0 };
    heard.news.forEach(f => f());
    await settle();
    expect(badge.at(-1)).toBe('');
  });

  it('keeps the number there was when Command Center does not answer, and asks again later', async () => {
    news.value = { count: 4, running: 0 };
    answer = async () => {
      throw new Error('offline');
    };
    const { refreshAutomationBadge } = await import('../automation-badge');
    await refreshAutomationBadge();
    expect(badge.at(-1)).toBe('4');
    expect(alarms).toHaveLength(1);
  });

  it('goes when the person signs out', async () => {
    answer = async () => ({ count: 2, running: 0 });
    const { watchAutomationBadge } = await import('../automation-badge');
    watchAutomationBadge();
    await settle();
    connection.value = null;
    heard.connection.forEach(f => f());
    await settle();
    expect(badge.at(-1)).toBe('');
    expect(news.value).toBeNull();
  });
});
