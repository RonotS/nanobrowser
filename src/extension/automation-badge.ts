// The number on Bash AI's icon: automation results the person has not read, or with a change waiting for their OK
// (Aaron 2026-12-17: "it'll just put a badge on the Chrome application icon"). Command Center does the runs; the
// worker only asks how many there are: at its start, when a panel opens, and by an alarm, sooner while a run is going.
// A tab where Bash AI works or waits has its own mark (TabScope.status), which Chrome shows there instead.
import { automationNewsStorage, badgeText, readAutomationNews } from '@src/store/automations';
import type { AutomationNews } from '@src/store/automations';
import { commandCenterStorage } from '@src/store/command-center';

const ALARM = 'kai-automation-news';
/** Chrome's alarms are to the half minute; a person is not waiting on this number. */
const EVERY_MIN = 5;
const WHILE_RUNNING_MIN = 1;
export const NEWS_COLOR = '#dc2626';

let drawn: string | null = null;

async function draw(news: AutomationNews | null): Promise<void> {
  const text = badgeText(news?.count ?? 0);
  if (text === drawn) return;
  drawn = text;
  await chrome.action.setBadgeText({ text }).catch(() => undefined);
  if (text) {
    await chrome.action.setBadgeBackgroundColor({ color: NEWS_COLOR }).catch(() => undefined);
    await chrome.action.setBadgeTextColor?.({ color: '#ffffff' }).catch(() => undefined);
  }
}

const next = (news: AutomationNews | null) =>
  chrome.alarms?.create(ALARM, { delayInMinutes: news?.running ? WHILE_RUNNING_MIN : EVERY_MIN });

let asking: Promise<void> | null = null;

/** Asks Command Center and draws the number. One question at a time; a failed one leaves the number there was. */
export function refreshAutomationBadge(): Promise<void> {
  asking ??= (async () => {
    let news: AutomationNews | null = null;
    try {
      if (await commandCenterStorage.get()) news = await readAutomationNews();
      else if (await automationNewsStorage.get()) await automationNewsStorage.set(null);
    } catch {
      // Offline, or a Command Center without automations: asked again at the next alarm.
      news = await automationNewsStorage.get();
    } finally {
      await draw(news);
      await next(news);
      asking = null;
    }
  })();
  return asking;
}

/** Registered while the worker starts: the alarm, and a number a panel learned (a result read, a run started). */
export function watchAutomationBadge(): void {
  chrome.alarms?.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) void refreshAutomationBadge();
  });
  automationNewsStorage.subscribe(() => {
    const news = automationNewsStorage.getSnapshot();
    void draw(news);
    if (news?.running) void next(news);
  });
  // Signing in or out, or becoming someone else.
  let who: string | undefined;
  void commandCenterStorage.get().then(connection => (who ??= connection?.user.id ?? ''));
  commandCenterStorage.subscribe(() => {
    const now = commandCenterStorage.getSnapshot()?.user.id ?? '';
    if (who !== undefined && who !== now) void refreshAutomationBadge();
    who = now;
  });
  void refreshAutomationBadge();
}
