// One runner per enabled source (docs/architecture.md, "Sources side by
// side"). Each has its own schedule, throttle and in-flight sync, so a slow or
// failing source never delays another. Pure: no server imports, so it can be
// unit-tested.

export type RunnerReport = {
  errors: string[];
  /** The source wants to run again soon (a book file is still settling). */
  again?: boolean;
};

export type RunnerSpec = {
  id: string;
  /** When a device opens the library: run if the last run is older than this. */
  intervalMs: number;
  /** When a device asks to refresh: never more often than this. */
  floorMs: number;
  /** With no device open: the background cadence. */
  backgroundMs: number;
  /** Background cadence while the last run asked to run again soon. */
  soonMs?: number;
  run: () => Promise<RunnerReport>;
};

type Runner = RunnerSpec & { lastStarted: number; inFlight: Promise<RunnerReport> | null; soon: boolean };

export type Trigger = "open" | "refresh" | "background";

export class SourceRunners {
  private readonly runners: Runner[];
  private readonly now: () => number;

  constructor(specs: RunnerSpec[], now: () => number = Date.now) {
    this.runners = specs.map((spec) => ({ ...spec, lastStarted: -Infinity, inFlight: null, soon: false }));
    this.now = now;
  }

  ids(): string[] {
    return this.runners.map((runner) => runner.id);
  }

  /**
   * Starts every source that is due and resolves when all the runs in flight
   * have finished. Never rejects: a run's failure becomes its report's error.
   */
  refresh(trigger: Trigger = "open"): Promise<void> {
    const waiting: Array<Promise<RunnerReport>> = [];
    for (const runner of this.runners) {
      if (runner.inFlight) {
        waiting.push(runner.inFlight);
        continue;
      }
      const wait =
        trigger === "refresh"
          ? runner.floorMs
          : trigger === "background"
            ? runner.soon && runner.soonMs !== undefined
              ? runner.soonMs
              : runner.backgroundMs
            : runner.soon && runner.soonMs !== undefined
              ? Math.min(runner.soonMs, runner.intervalMs)
              : runner.intervalMs;
      if (this.now() - runner.lastStarted < wait) continue;
      runner.lastStarted = this.now();
      const run = (async (): Promise<RunnerReport> => {
        try {
          return await runner.run();
        } catch (error) {
          return { errors: [error instanceof Error ? error.message.slice(0, 300) : "Unknown error"] };
        }
      })();
      runner.inFlight = run
        .then((report) => {
          runner.soon = Boolean(report.again);
          return report;
        })
        .finally(() => {
          runner.inFlight = null;
        });
      waiting.push(runner.inFlight);
    }
    return Promise.allSettled(waiting).then(() => undefined);
  }

  /**
   * Runs `work` for a source while none of its runs is in flight, and keeps
   * new runs from starting until it ends (a book file being deleted is never
   * half-seen by a scan). Calls for the same source wait for one another.
   * With `waitMs`, gives up (throwing `busy()`) if the source is still busy then.
   */
  async exclusive<T>(id: string, work: () => Promise<T>, options: { waitMs?: number; busy?: () => Error } = {}): Promise<T> {
    const runner = this.runners.find((item) => item.id === id);
    if (!runner) return work();
    const deadline = options.waitMs === undefined ? Infinity : this.now() + options.waitMs;
    while (runner.inFlight) {
      const left = deadline - this.now();
      if (left <= 0) throw options.busy?.() ?? new Error("busy");
      await waitAtMost(runner.inFlight, left);
    }
    const result = work();
    runner.inFlight = result.then(
      (): RunnerReport => ({ errors: [] }),
      (): RunnerReport => ({ errors: [] }),
    ).finally(() => {
      runner.inFlight = null;
    });
    return result;
  }
}

/** Resolves when the promise settles or after `ms`, whichever is first. */
export function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      (timer as { unref?: () => void }).unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}
