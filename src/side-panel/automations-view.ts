// What the Automations view works out from Command Center's answer, apart from how it draws it.
import type { Automation, AutomationRun, AutomationRunAction, AutomationRunRow } from '@src/store/automations';
import type { MessageKey } from '@src/ui/i18n';
import type { SideAsk } from './side-view';

/** A result the person has not read, or with something waiting for their OK, with the automation it is from. */
export interface NewResult {
  automation: Automation;
  run: AutomationRunRow;
}

export const needsLook = (run: AutomationRunRow) => run.status !== 'running' && (run.unread || run.waiting > 0);

/** Results to look at: the ones that wait for an OK first, then the newest. */
export function newResults(automations: Automation[]): NewResult[] {
  return automations
    .flatMap(automation => automation.runs.filter(needsLook).map(run => ({ automation, run })))
    .sort((a, b) => Number(b.run.waiting > 0) - Number(a.run.waiting > 0) || b.run.at.localeCompare(a.run.at));
}

export type AutomationState = 'running' | 'active' | 'paused' | 'done';

export function stateOf(automation: Automation): AutomationState {
  if (automation.running) return 'running';
  return automation.status === 'paused' ? 'paused' : automation.status === 'done' ? 'done' : 'active';
}

const ACTION_STATES = ['waiting', 'running', 'done', 'queued', 'failed', 'skipped', 'expired', 'unsure'];

/** What became of a change, in words; one this build does not know reads as not sure. */
export const actionStateKey = (action: Pick<AutomationRunAction, 'status'>): MessageKey =>
  `automations.action.${ACTION_STATES.includes(action.status) ? action.status : 'unsure'}` as MessageKey;

/** What a change is called in a list: the name of the thing it makes, when it has one ("Call Paul back"). */
export const actionName = (action: Pick<AutomationRunAction, 'what' | 'lines'>): string =>
  action.lines.find(line => line.label === 'Title')?.value || action.what;

/** One that did not work can be tried again: Command Center takes a second approval for it. */
export const canApprove = (action: Pick<AutomationRunAction, 'status'>) =>
  action.status === 'waiting' || action.status === 'failed';

const MAX_DETAILS = 12_000;
const rows = (list: Array<string | false | null | undefined>) => list.filter(Boolean).join('\n').slice(0, MAX_DETAILS);

/** The automation as the chat is given it, to change it: what it does now, with its id. */
export function automationDetails(a: Automation): string {
  return rows([
    `Automation: ${a.title} (id ${a.id})`,
    `When: ${a.when}`,
    a.nextRun && `Next run: ${a.nextRun}`,
    `Status: ${a.status}`,
    `Instructions: ${a.instructions}`,
    ...a.actions.map(
      x => `May: ${x.what} (tool ${x.tool}; ${x.choice === 'auto' ? 'pre-approved, on its own' : 'asks first'})`,
    ),
    a.alsoClickup && 'Each result also goes to them as a ClickUp message.',
  ]);
}

/** A result as the chat is given it, to ask about it. */
export function resultDetails(run: AutomationRun): string {
  return rows([
    `Result of the automation "${run.title}" (id ${run.automationId}), ${run.when}`,
    run.error && `It did not finish: ${run.error}`,
    run.result,
    ...run.pages.map(p => `Page it wrote: ${p.title} ${p.url}`),
    ...run.actions.map(a => `${a.what}: ${a.status}. ${a.lines.map(l => `${l.label}: ${l.value}`).join('; ')}`),
  ]);
}

export const askToChange = (a: Automation, text: string): SideAsk => ({
  text,
  title: a.title,
  url: null,
  details: automationDetails(a),
});

export const askAbout = (run: AutomationRun, text: string): SideAsk => ({
  text,
  title: run.title,
  url: null,
  details: resultDetails(run),
});
