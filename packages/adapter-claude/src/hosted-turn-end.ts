// How each turn of a Claude Code session ended (ADR-0700). A turn that met the usage limit ends
// with an error after an assistant line of error `rate_limit`; a `rate_limit_event` before it may
// name the reset time. An event alone proves nothing: with paid overage the turn goes on.
import type { HostedTurnEnd } from "@lervo/adapter-contract";

import type { Line } from "./hosted-stream-lines.js";
import { asRecord } from "./normalization-utils.js";

/** No limit of the provider resets later than this; a later time is not one it can mean. */
const LONGEST_LIMIT_MS = 32 * 24 * 60 * 60 * 1000;
/** Turn ends kept until they are taken; one output chunk rarely carries more than one. */
const ENDS_KEPT = 16;

export class ClaudeTurnEnds {
  private ends: HostedTurnEnd[] = [];
  private limited = false;
  private resetsAtMs: number | null = null;

  constructor(private readonly now: () => number) {}

  observe(line: Line): void {
    if (line.type === "rate_limit_event") {
      const info = asRecord(line.rate_limit_info);
      const at = typeof info?.resetsAt === "number" ? info.resetsAt * 1000 : Number.NaN;
      if (info?.status === "rejected") this.resetsAtMs = this.possible(at) ? at : null;
    }
    if (line.type === "assistant" && line.error === "rate_limit") this.limited = true;
  }

  private possible(atMs: number): boolean {
    const wait = atMs - this.now();
    return wait > 0 && wait <= LONGEST_LIMIT_MS;
  }

  /** The turn ended: by the owner's stop, by a hook, with an error, or as it should. */
  ended(stopped: boolean, failed: boolean, byHook = false): void {
    const until = this.resetsAtMs === null ? null : new Date(this.resetsAtMs).toISOString();
    const end: HostedTurnEnd = stopped
      ? { kind: "stopped" }
      : this.limited
        ? { kind: "limited", until }
        : { kind: failed ? "failed" : byHook ? "hook_stopped" : "normal" };
    this.ends = [...this.ends, end].slice(-ENDS_KEPT);
    this.limited = false;
    this.resetsAtMs = null;
  }

  take(): readonly HostedTurnEnd[] {
    const ends = this.ends;
    this.ends = [];
    return ends;
  }
}
