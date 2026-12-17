// The automatic pause (Aaron 2026-12-16: "yes build the automatic pause"): when the person clicks or types on the page a
// run works in, the run stops there and goes on when they say so, with Continue on its card or with any message. Who
// clicked is told apart in ./person-input; this holds one run's pause, and the loop asks it before each call
// (src/agent/ports.ts, PausePort).
//
// The pause shows at once when the run has changed something on that page. When it only opened, read or scrolled it, or
// is writing its answer, a click there is kept in mind instead: reading and answering go on, and the pause comes before
// the next action on a page, if there is one. Someone who opens a page with Bash AI and starts using it gets no card.
import type { PausePort, PersonUse } from '@src/agent/ports';

/** The tools that use a page's controls: after one of them, the person using that page pauses the run at once. */
const CHANGES = new Set(['click', 'set', 'fill_form', 'type', 'press', 'upload', 'handle_dialog']);

export interface PauseHooks {
  /** The run is working: no card is open, and it has not ended. */
  working(): boolean;
  /** The run is writing its answer. */
  answering(): boolean;
  /** Opens the card; resolves when the person lets the run go on, or the run ended. */
  open(use: PersonUse): Promise<unknown>;
  /** Takes the card away because a message said to go on. */
  close(): void;
  /** The run acts in this tab now: its pages are listened to. Resolves when they are. */
  watch(tabId: number): Promise<void>;
  unwatch(tabId: number): void;
}

export class RunPause implements PausePort {
  /** `held`: the person used the page, and the pause waits for the next page action. `over`: the run may go on. */
  #state: 'none' | 'held' | 'paused' | 'over' = 'none';
  #use: PersonUse | null = null;
  /** The tab the run last acted in, and whether it changed something there. */
  #tab: number | null = null;
  #changed = false;
  #card: Promise<void> = Promise.resolve();
  #stop = new AbortController();

  constructor(private readonly hooks: PauseHooks) {}

  get signal(): AbortSignal {
    return this.#stop.signal;
  }

  /** The run is about to act in a tab. */
  async acts(tabId: number, tool: string): Promise<void> {
    if (this.#tab !== tabId) {
      this.#leave();
      this.#tab = tabId;
    }
    if (CHANGES.has(tool)) this.#changed = true;
    await this.hooks.watch(tabId);
  }

  /** The person clicked or typed in a tab that is listened to. */
  used(use: PersonUse): void {
    if (use.tabId !== this.#tab || this.#state === 'paused' || !this.hooks.working()) return;
    this.#use = use;
    if (this.#changed && !this.hooks.answering()) this.#pause();
    else this.#state = 'held';
  }

  /** A message from the person: whatever it says, the run goes on with it. */
  goOn(): void {
    if (this.#state === 'held') this.#state = 'over';
    else if (this.#state === 'paused') this.hooks.close();
  }

  async enter(pageAction: boolean): Promise<PersonUse | null> {
    if (this.#state === 'held' && pageAction) this.#pause();
    while (this.#state === 'paused') await this.#card;
    return this.take();
  }

  take(): PersonUse | null {
    if (this.#state !== 'over') return null;
    this.#state = 'none';
    return this.#use;
  }

  /** The run ended. */
  end(): void {
    this.#leave();
  }

  #leave(): void {
    if (this.#tab !== null) this.hooks.unwatch(this.#tab);
    this.#tab = null;
    this.#changed = false;
  }

  #pause(): void {
    this.#state = 'paused';
    this.#card = this.hooks.open(this.#use!).then(() => {
      this.#state = 'over';
      this.#stop = new AbortController();
    });
    this.#stop.abort();
  }
}
