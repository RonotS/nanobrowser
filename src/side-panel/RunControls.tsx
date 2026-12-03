// The user during a run: Continue after the turn cap, Resume after a restart, and the queue of messages typed while the
// agent works. There is no Take over: Stop gives the page back to the user, and a message carries the task on.
import type { QueuedMessage, RunStatus } from '@src/store/types';
import type { HelperItem } from '@src/ui/protocol';
import { t } from '@src/ui/i18n';
import { SpinnerIcon } from '@src/ui/icons';

const button =
  'rounded-lg border border-nb-border bg-nb-bg px-2.5 py-1 text-xs font-medium shadow-sm transition-colors hover:border-nb-accent/40 hover:bg-nb-surface';

export function RunBar({
  status,
  onContinue,
  onResume,
}: {
  status: RunStatus;
  onContinue: () => void;
  onResume: () => void;
}) {
  if (status === 'capped') {
    return (
      <Bar text={t('run.capped')}>
        <button type="button" className={button} onClick={onContinue}>
          {t('run.continue')}
        </button>
      </Bar>
    );
  }
  if (status === 'interrupted') {
    return (
      <Bar text={t('run.interrupted')}>
        <button type="button" className={button} onClick={onResume}>
          {t('run.resume')}
        </button>
      </Bar>
    );
  }
  return null;
}

function Bar({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="mx-2 flex items-center gap-2 rounded-xl border border-nb-accent/15 bg-nb-surface px-3 py-1.5 text-xs">
      <span className="flex-1">{text}</span>
      {children}
    </div>
  );
}

export function QueueList({
  items,
  onEdit,
  onDelete,
}: {
  items: QueuedMessage[];
  onEdit: (item: QueuedMessage) => void;
  onDelete: (item: QueuedMessage) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="mx-2 flex flex-col gap-1 rounded-xl border border-dashed border-nb-border bg-nb-bg/60 p-2 text-xs">
      <span className="text-nb-muted">{t('queue.title')}</span>
      {items.map(item => (
        <div key={item.id} className="flex items-start gap-2">
          <span className="flex-1 whitespace-pre-wrap">{item.text}</span>
          <button type="button" className="text-nb-link underline" onClick={() => onEdit(item)}>
            {t('queue.edit')}
          </button>
          <button type="button" className="text-nb-link underline" onClick={() => onDelete(item)}>
            {t('queue.delete')}
          </button>
        </div>
      ))}
    </div>
  );
}

/** The helpers working for this chat (src/agent/helpers.ts): each one's job, with Open and Stop. */
export function HelperStrip({
  items,
  onOpen,
  onStop,
}: {
  items: HelperItem[];
  onOpen: (item: HelperItem) => void;
  onStop: (item: HelperItem) => void;
}) {
  if (!items.length) return null;
  return (
    <div
      role="group"
      aria-label={t('helper.strip')}
      className="mx-2 flex flex-col gap-1 rounded-xl border border-nb-border bg-nb-bg/60 p-2 text-xs">
      {items.map(item => (
        <div key={item.id} className="flex items-center gap-2">
          {item.status === 'awaiting_user' ? (
            <span className="size-2 shrink-0 rounded-full bg-amber-500" aria-label={t('status.awaiting_user')} />
          ) : (
            <SpinnerIcon size={12} className="shrink-0 text-nb-link motion-safe:animate-spin" />
          )}
          <span className="min-w-0 flex-1 truncate">{t('helper.title', { title: item.title })}</span>
          <button type="button" className="text-nb-link underline" onClick={() => onOpen(item)}>
            {t('helper.open')}
          </button>
          <button type="button" className="text-nb-link underline" onClick={() => onStop(item)}>
            {t('helper.stop')}
          </button>
        </div>
      ))}
    </div>
  );
}
