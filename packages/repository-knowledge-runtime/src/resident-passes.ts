// ADR-0973, ADR-1065: when the passes of work beside the resident's full cycles run. The work owns
// what a pass does and says when the next one is due; this owns that one runs at a time, that a held
// repository runs none, how a failure backs off, and what may bring an armed pass forward.
import { retentionFailureBackoff, retentionStartDelay } from "./resident-retention.js";

/** Work that arrives with a burst of writes is asked for once, and a deadline is never now. */
const SOONEST_MILLISECONDS = 1_000;

export interface NextPass {
  inMilliseconds: number;
  /** Whether a cycle's end or new work may bring it forward; a back-off may not be cut short. */
  orSooner: boolean;
}

export interface ResidentPasses {
  /** One pass at a time; a call while one runs joins it. */
  run(): Promise<void>;
  /** Arms a pass for what the last cycle left; one that waits for a far moment comes forward. */
  arm(): void;
  /** Something may have asked for work: arms a pass when it is new, `newWorkMilliseconds` later. */
  hurry(): void;
  settled(): Promise<void>;
}

export function residentPasses(input: {
  /** One pass; null when nothing is due until a cycle's end or new work. */
  pass: () => Promise<NextPass | null>;
  /** ADR-0561: a held repository takes no effect; its release runs a cycle, which arms again. */
  held: () => Promise<boolean>;
  setDeadline: (at: number) => void;
  onFailure: (error: unknown) => void;
  stopped: () => boolean;
  /** Whether what asked holds work no pass has seen; the work's own writes ask too. */
  newWork?: () => boolean;
  /** How long new work waits, so one pass takes in what else arrives; the soonest by default. */
  newWorkMilliseconds?: number;
  now?: () => number;
  startDelay?: () => number;
}): ResidentPasses {
  const now = input.now ?? Date.now;
  const startDelay = input.startDelay ?? (() => retentionStartDelay());
  let running: Promise<void> | null = null;
  let armed: { at: number; by: "arm" | "hurry" | "pass"; orSooner: boolean } | null = null;
  let hurried = false;
  let failures = 0;
  const armIn = (milliseconds: number, by: "arm" | "hurry" | "pass", orSooner = true) => {
    if (input.stopped()) return;
    const at = now() + Math.max(milliseconds, SOONEST_MILLISECONDS);
    if (armed !== null && (!armed.orSooner || armed.at <= at)) return;
    armed = { at, by, orSooner };
    input.setDeadline(at);
  };
  const isNew = () => {
    try {
      return input.newWork?.() ?? true;
    } catch (error) {
      // Unread is not unasked: the pass reads it again and reports what it finds.
      input.onFailure(error);
      return true;
    }
  };
  const pass = async () => {
    try {
      if (await input.held()) return;
      const next = await input.pass();
      failures = 0;
      if (next !== null) armIn(next.inMilliseconds, "pass", next.orSooner);
    } catch (error) {
      if (input.stopped()) return;
      failures = Math.min(failures + 1, 64);
      input.onFailure(error);
      armIn(retentionFailureBackoff(failures), "pass", false);
    }
  };
  const hurry = () => {
    if (input.stopped()) return;
    if (running !== null) {
      hurried = true;
      return;
    }
    if (armed !== null && !armed.orSooner) return;
    if (isNew()) armIn(input.newWorkMilliseconds ?? SOONEST_MILLISECONDS, "hurry");
  };
  return {
    run() {
      if (running !== null) return running;
      armed = null;
      hurried = false;
      running = pass().finally(() => {
        running = null;
        if (hurried) hurry();
      });
      return running;
    },
    arm() {
      // A pass armed for an earlier cycle's end stands: only a pass's own far moment is moved.
      if (running === null && (armed === null || armed.by === "pass")) armIn(startDelay(), "arm");
    },
    hurry,
    settled: () => running ?? Promise.resolve(),
  };
}
