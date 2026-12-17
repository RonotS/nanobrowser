// What an automation may change, one row each, with the person's answer to "may it do this by itself?": On its own is
// the pre-approval, Ask me first makes it wait for their OK every time. The same rows are on the card that saves an
// automation and in the Automations view, where the answer can be changed later.
import type { ActionChoice, AutomationAction } from '@src/store/automations';
import { t } from '@src/ui/i18n';
import { plain } from './plain';

export function ActionChoices({
  actions,
  choices,
  disabled = false,
  onChoose,
}: {
  actions: AutomationAction[];
  choices: ActionChoice[];
  disabled?: boolean;
  onChoose: (index: number, choice: ActionChoice) => void;
}) {
  return (
    <ul className="flex flex-col gap-2">
      {actions.map((action, i) => {
        const what = plain(action.what);
        const settled = action.settled.map(plain).filter(name => name && !what.includes(name));
        const choice: ActionChoice = action.askOnly ? 'ask' : (choices[i] ?? 'ask');
        return (
          <li key={i} className="flex flex-col gap-1.5 rounded-lg bg-nb-surface p-2">
            <p className="text-xs text-nb-fg">
              {what}
              {settled.length ? <span className="text-nb-muted"> · {settled.join(' · ')}</span> : null}
            </p>
            <div role="group" aria-label={what} className="flex gap-1 rounded-md bg-nb-bg p-0.5">
              {(['auto', 'ask'] as const).map(option => {
                const on = choice === option;
                const closed = option === 'auto' && !!action.askOnly;
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={on}
                    disabled={disabled || closed}
                    title={closed ? plain(action.askOnly) : undefined}
                    onClick={() => !on && onChoose(i, option)}
                    className={`flex-1 rounded px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent ${
                      on
                        ? option === 'auto'
                          ? 'bg-nb-accent text-white'
                          : 'bg-nb-surface text-nb-fg'
                        : 'cursor-pointer text-nb-muted hover:text-nb-fg'
                    } disabled:cursor-not-allowed ${closed ? 'opacity-40' : ''}`}>
                    {t(option === 'auto' ? 'automations.onItsOwn' : 'automations.askMe')}
                  </button>
                );
              })}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
