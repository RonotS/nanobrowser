// Chrome stops an extension's worker once nothing has happened in it for 30 seconds, and the run in it ends as
// interrupted. A model that thinks for a long time, or a slow server, sends nothing meanwhile (Dec 16 2026: a worker
// was stopped three times during one silent reply of five and a half minutes). Calling any extension API starts the 30
// seconds again, which is how Chrome says to keep a worker for a long operation:
// https://developer.chrome.com/docs/extensions/develop/migrate/to-service-workers#keep_a_service_worker_alive_until_a_long-running_operation_is_finished
//
// Only while something works: a run that waits for the person (a question, a pause, a step that is theirs) lets the
// worker stop as before, and its card opens again when the worker starts.

export const AWAKE_EVERY_MS = 20_000;

export class StayAwake {
  #jobs = new Set<() => boolean>();
  #timer: ReturnType<typeof setInterval> | undefined;

  /** Keeps the worker until `job` has settled, at the moments `working` says it is at work. */
  keep(job: Promise<unknown>, working: () => boolean = () => true): void {
    this.#jobs.add(working);
    this.#timer ??= setInterval(() => {
      if ([...this.#jobs].some(w => w())) void globalThis.chrome?.runtime?.getPlatformInfo?.();
    }, AWAKE_EVERY_MS);
    const over = () => {
      this.#jobs.delete(working);
      if (this.#jobs.size) return;
      clearInterval(this.#timer);
      this.#timer = undefined;
    };
    job.then(over, over);
  }
}
