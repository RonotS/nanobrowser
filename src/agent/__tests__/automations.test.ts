// The save of an automation: checked, shown, and saved only with what the person chose.
import { describe, expect, it, vi } from 'vitest';
import { AUTOMATIONS_WORK, choicesFor, runSaveAutomation } from '../automations';
import type { SaveAutomationPorts } from '../automations';
import { commandCenterPrompt } from '../command-center';
import type { AutomationAction, AutomationDraft } from '@src/store/automations';

const action = (over: Partial<AutomationAction> = {}): AutomationAction => ({
  tool: 'send_discord_message',
  label: 'Send a Discord message',
  what: 'Post the summary in #floor',
  settled: ['#floor'],
  choice: 'auto',
  askOnly: null,
  ...over,
});
const draft = (actions: AutomationAction[] = [action()]): AutomationDraft => ({
  id: null,
  title: 'Morning check',
  instructions: 'Read the accounts. Write the three worst.',
  when: 'Every weekday at 8:00 AM Central',
  firstRun: 'Fri, Dec 18, 8:00 AM Central',
  actions,
  alsoClickup: false,
});
const ports = (over: Partial<SaveAutomationPorts> = {}) => ({
  preview: vi.fn(async (): Promise<AutomationDraft | null> => draft()),
  ask: vi.fn(async (): Promise<Array<'auto' | 'ask'> | null> => ['auto']),
  save: vi.fn(async () => ({ text: 'Saved: "Morning check".' })),
  ...over,
});
const LABEL = 'command_center_action · save_automation';

describe('saving an automation', () => {
  it('shows what Command Center checked, and saves what the person chose on it', async () => {
    const p = ports({ ask: vi.fn(async (): Promise<Array<'auto' | 'ask'>> => ['ask']) });
    const answer = await runSaveAutomation(LABEL, p, 'help');
    expect(p.ask).toHaveBeenCalledWith(draft());
    expect(p.save).toHaveBeenCalledWith(['ask']);
    expect(answer).toEqual({ text: `${LABEL}\nSaved: "Morning check".`, isError: false });
  });

  it('saves nothing when the person declines', async () => {
    const p = ports({ ask: vi.fn(async () => null) });
    const answer = await runSaveAutomation(LABEL, p, 'help');
    expect(p.save).not.toHaveBeenCalled();
    expect(answer?.isError).toBe(true);
    expect(answer?.text).toContain('Nothing was saved or changed');
  });

  it('gives a refused request back with how to call it, and shows no card', async () => {
    const p = ports({
      preview: vi.fn(async () => {
        throw new Error('There is no channel "floors". Closest: #floor.');
      }),
    });
    const answer = await runSaveAutomation(LABEL, p, 'The arguments of save_automation:');
    expect(p.ask).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ isError: true });
    expect(answer?.text).toContain('Closest: #floor');
    expect(answer?.text).toContain('The arguments of save_automation:');
  });

  it('says so when the save itself fails', async () => {
    const p = ports({
      save: vi.fn(async () => {
        throw new Error('You have 20 automations on, the most there can be.');
      }),
    });
    expect(await runSaveAutomation(LABEL, p, 'help')).toEqual({
      text: `${LABEL} · not saved\nYou have 20 automations on, the most there can be.`,
      isError: true,
    });
  });

  it('goes on as any other action with a Command Center that has no route for it', async () => {
    expect(await runSaveAutomation(LABEL, ports({ preview: vi.fn(async () => null) }), 'help')).toBeNull();
  });

  it('never pre-approves what must be asked, what was not answered, or what is no choice', () => {
    const three = draft([action(), action({ askOnly: 'It changes money.' }), action()]);
    expect(choicesFor(three, ['auto', 'auto'])).toEqual(['auto', 'ask', 'ask']);
    expect(choicesFor(three, ['yes', 'ask', 'auto'])).toEqual(['ask', 'ask', 'auto']);
  });
});

describe('the rules in the prompt', () => {
  const tool = (name: string, readOnly: boolean) => ({ name, description: `${name}.`, inputSchema: {}, readOnly });

  it('are there only when Command Center has the tool', () => {
    const without = commandCenterPrompt([tool('list_clients', true), tool('create_task', false)]);
    const with_ = commandCenterPrompt([tool('list_clients', true), tool('save_automation', false)]);
    for (const rule of AUTOMATIONS_WORK) {
      expect(without).not.toContain(rule);
      expect(with_).toContain(rule);
    }
  });

  it('have the agent ask about sending and pre-approval before it saves', () => {
    const rules = AUTOMATIONS_WORK.join('\n');
    expect(rules).toMatch(/ask one follow-up question with ask_user/);
    expect(rules).toMatch(/pre-approved to happen on its own or should wait for their OK/);
    expect(rules).toMatch(/cannot open a website/);
  });
});
