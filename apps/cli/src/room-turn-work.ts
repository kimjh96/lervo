// What an agent's turn did, as loop detection credits it (Lervo ADE rooms, "Bounds"; ADR-0697,
// amendment of 2026-12-02): a change, a new look, or nothing new. It is kept in memory alone, as
// the streak is: a target or a digest, and a time, never a command's text.
import { createHash } from "node:crypto";

import type { HostedDecodedContent, HostedToolCall } from "@lervo/adapter-contract";
import { shellCommandReport } from "@lervo/repository-knowledge";

/** How long a target keeps its credit, and a look stays one the agent already made. */
export const CREDIT_MS = 30 * 60_000;
/** Targets and looks kept for one agent; the oldest go first. */
const KEPT = 512;

/** What a turn did, least first; a later call only raises it. */
export type TurnWork = "nothing" | "looked" | "changed";
const RANK: Record<TurnWork, number> = { nothing: 0, looked: 1, changed: 2 };

export const moreWork = (a: TurnWork, b: TurnWork): TurnWork => (RANK[a] >= RANK[b] ? a : b);

/** A finished call, read from a decoded item: what it may have changed, and what it looked at. */
export interface CallReport {
  readonly targets: readonly string[];
  /** Equal for a look the agent already made; null when the call looked at nothing. */
  readonly look: string | null;
  /** The call's command could not be followed, so its changes are not known. */
  readonly unread: boolean;
}

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

function shellReport(call: Extract<HostedToolCall, { kind: "shell" }>): CallReport {
  const report = shellCommandReport(call.command);
  const look = digest(call.command);
  // A call that ended before its command did shows nothing the command will do.
  if (call.background === true) return { targets: [], look, unread: report.unread };
  return { targets: report.targets, look: report.looked ? look : null, unread: report.unread };
}

/**
 * What a decoded tool call did, or null for an item that is no finished call. A failed call did
 * nothing. `unseen` stands for a call whose provider does not say what it acted on.
 */
export function callReport(content: HostedDecodedContent): CallReport | "unseen" | null {
  if (content.kind !== "tool_activity" || content.status === "running") return null;
  const { call } = content;
  if (call === undefined) return "unseen";
  if (content.status === "failed") return { targets: [], look: null, unread: false };
  if (call.kind === "shell") return shellReport(call);
  if (call.kind === "other") return { targets: [], look: call.key, unread: false };
  return call.inside
    ? { targets: [`edit ${call.path}`], look: null, unread: false }
    : { targets: [], look: digest(call.path), unread: false };
}

interface AgentWork {
  readonly credited: Map<string, number>;
  readonly looks: Map<string, number>;
}

export class TurnWorkLedger {
  private readonly agents = new Map<string, AgentWork>();

  private of(workspaceId: string, agentId: string): AgentWork {
    const key = `${workspaceId}\0${agentId}`;
    let work = this.agents.get(key);
    if (work === undefined) {
      work = { credited: new Map(), looks: new Map() };
      this.agents.set(key, work);
    }
    return work;
  }

  /** Whether `target` gives credit at `atMs`, and keeps it when it does. */
  credit(workspaceId: string, agentId: string, target: string, atMs: number): boolean {
    return fresh(this.of(workspaceId, agentId).credited, target, atMs, false);
  }

  /** What a call did, with the credit it takes. */
  judge(workspaceId: string, agentId: string, report: CallReport, atMs: number): TurnWork {
    const work = this.of(workspaceId, agentId);
    const credits = report.targets.map((target) => fresh(work.credited, target, atMs, false));
    if (credits.some(Boolean)) return "changed";
    return report.look !== null && fresh(work.looks, report.look, atMs, true)
      ? "looked"
      : "nothing";
  }

  /** A commit, push, or merge Lervo's records show: every target may give credit again. */
  renew(workspaceId: string, agentId: string): void {
    this.of(workspaceId, agentId).credited.clear();
  }

  /** Forgets a conversation: the owner's turn starts it again. */
  forget(workspaceId: string): void {
    for (const key of [...this.agents.keys()])
      if (key.startsWith(`${workspaceId}\0`)) this.agents.delete(key);
  }
}

/** Whether `key` was not seen within the credit time; `slides` when seeing it starts that again. */
function fresh(seen: Map<string, number>, key: string, atMs: number, slides: boolean): boolean {
  const last = seen.get(key);
  const isFresh = last === undefined || atMs - last >= CREDIT_MS;
  if (!isFresh && !slides) return false;
  seen.delete(key);
  seen.set(key, atMs);
  if (seen.size > KEPT) seen.delete(seen.keys().next().value as string);
  return isFresh;
}
