// Automations for the agent: when to set one up and what to ask first, and the save itself. Aaron 2026-12-17: a job
// the person wants again and again runs in Command Center on a schedule, with their browser closed; "let's also record
// pre-approvals … make sure to ask the user a follow-up question: if this is pre-approved … if we're going to be
// sending a message". The question is the agent's; the pre-approval itself is the person's, given on the card that
// always comes before a save, in Auto mode too. Command Center takes a pre-approval only from that card's answer.
import { firstSentence } from '@src/store/command-center-tools';
import type { ActionChoice, AutomationDraft } from '@src/store/automations';

/** The rules in the system prompt, for a person whose Command Center has `save_automation`. */
export const AUTOMATIONS_WORK = [
  '- When the user wants a job done again and again or at a set time ("every morning", "each Monday", "keep an eye on", "tomorrow at 8"), set it up as an automation with save_automation: Command Center does it on schedule, even when their browser is closed. It works from Command Center\'s data only (clients, numbers, calls, meetings, Discord, tasks, SOPs) and cannot open a website or a page. When the job needs one, say which part it cannot do and offer the part it can.',
  '- Before you save an automation, work out everything it would send, post, create or change each time, then ask one follow-up question with ask_user about what they have not said yet: what it should do or when, if that is missing; whether each result should only show in Bash AI or also be sent or posted, and where exactly; and for each thing it would send, post, create or change, named with its exact channel, person or place, whether it is pre-approved to happen on its own or should wait for their OK each time. Number the points, each on a line of its own, in few words. Skip only what they already told you. Times are Central unless they name another.',
  '- In its actions, put what they pre-approved as "on_its_own" with the channel, person or place in fixed, and everything else as "ask_me". Never mark something pre-approved that the user did not say is. Leave all of that out of its instructions ("wait for my OK", "post it by yourself"): the actions decide it, and the user can switch them later.',
  "- save_automation shows them a card to check and save, so do not ask again whether to save it. Afterwards say in a sentence or two what it does, when it first runs, what it does on its own and what waits for their OK. Results show in Bash AI's Automations view, with a number on its icon.",
  '- For an automation they already have (how it is going, its last result, changing, pausing, running or deleting it), call my_automations first for its id. Never say one exists, ran or sent something unless a tool says so.',
];

/** What the save needs from outside: Command Center's check, the card, and the save. */
export interface SaveAutomationPorts {
  /** Command Center's check of the request, as the card shows it; null when it has no automations route. */
  preview: () => Promise<AutomationDraft | null>;
  /** The card: the person's choice for each action, in order, or null when they declined. */
  ask: (draft: AutomationDraft) => Promise<ActionChoice[] | null>;
  save: (choices: ActionChoice[]) => Promise<{ text: string }>;
}

/**
 * `save_automation`: checked by Command Center, shown to the person, saved with what they chose. Null when this Command
 * Center has no route for it, so the call goes on as any other action.
 */
export async function runSaveAutomation(
  label: string,
  ports: SaveAutomationPorts,
  help: string,
): Promise<{ text: string; isError: boolean } | null> {
  let draft: AutomationDraft | null;
  try {
    draft = await ports.preview();
  } catch (error) {
    return { text: `${label} · not saved\n${messageOf(error)}\n${help}`, isError: true };
  }
  if (!draft) return null;
  const chosen = await ports.ask(draft);
  if (!chosen) {
    return {
      text: `${label} · the user did not save "${firstSentence(draft.title, 80)}". Nothing was saved or changed. Ask what they would like different.`,
      isError: true,
    };
  }
  try {
    return { text: `${label}\n${(await ports.save(choicesFor(draft, chosen))).text}`, isError: false };
  } catch (error) {
    return { text: `${label} · not saved\n${messageOf(error)}`, isError: true };
  }
}

/** The card's answer held to what it offered: one choice for each action, and none on its own that must be asked. */
export function choicesFor(draft: AutomationDraft, chosen: readonly unknown[]): ActionChoice[] {
  return draft.actions.map((action, i) => (chosen[i] === 'auto' && !action.askOnly ? 'auto' : 'ask'));
}

const messageOf = (error: unknown) => String((error as Error)?.message ?? error);
