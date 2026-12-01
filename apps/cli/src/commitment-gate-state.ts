// The `Stop` gate's per-session state (ADR-0696 part 1): how many times it refused the turn that
// runs now, and the unchecked waits its last allowed `Stop` named, which the session's next
// prompt carries once. Host-local and owner-only, keyed by the session's digest, never its UUID.
// The count never depends on a provider's `stop_hook_active`: the next prompt resets it, and a
// `Stop` naming another provider turn than the one counted starts it again.
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

const GATE_ROOT = ".lervo/state/knowledge/agent-memory/gate";
const MAX_FILE_BYTES = 64 * 1024;

export interface CommitmentGateState {
  /** Refusals in the turn that runs now. */
  readonly refusals: number;
  /** The provider turn the refusals were counted in, when the provider names its turns. */
  readonly turnId: string | null;
  /** The lines the next prompt carries: each unchecked wait and its reason. */
  readonly carry: readonly string[];
}

const EMPTY: CommitmentGateState = { refusals: 0, turnId: null, carry: [] };

function statePath(root: string, providerSessionId: string): string {
  return resolve(root, GATE_ROOT, `${sha256(providerSessionId).slice("sha256:".length)}.json`);
}

/** The session's state, or the empty state when none was written; throws when it cannot read. */
export async function readCommitmentGateState(
  root: string,
  providerSessionId: string,
): Promise<CommitmentGateState> {
  const file = await readPrivateJsonFile(statePath(root, providerSessionId), MAX_FILE_BYTES);
  if (file.status === "absent") return EMPTY;
  if (file.status !== "read") throw new Error("The commitment gate state does not read.");
  const value = file.value as { refusals?: unknown; turnId?: unknown; carry?: unknown };
  return {
    refusals:
      typeof value.refusals === "number" && Number.isInteger(value.refusals) ? value.refusals : 0,
    turnId: typeof value.turnId === "string" ? value.turnId : null,
    carry: Array.isArray(value.carry)
      ? value.carry.filter((line): line is string => typeof line === "string")
      : [],
  };
}

export async function writeCommitmentGateState(
  root: string,
  providerSessionId: string,
  state: CommitmentGateState,
): Promise<void> {
  await writePrivateJsonFile(statePath(root, providerSessionId), { schemaVersion: 1, ...state });
}

/** The refusals already counted in the turn `turnId` names; another turn counts from zero. */
export function refusalsInTurn(state: CommitmentGateState, turnId: string | null): number {
  return turnId !== null && state.turnId !== null && state.turnId !== turnId ? 0 : state.refusals;
}

/**
 * A session's prompt begins a turn: the gate's count starts again, and the unchecked waits its
 * last allowed `Stop` named are returned once. Null when there are none; a session the gate never
 * saw has no file and costs one failed read.
 */
export async function beginCommitmentGateTurn(
  root: string,
  providerSessionId: string,
): Promise<string | null> {
  const state = await readCommitmentGateState(root, providerSessionId).catch(() => null);
  if (state === null || (state.refusals === 0 && state.carry.length === 0)) return null;
  await writeCommitmentGateState(root, providerSessionId, EMPTY);
  return state.carry.length === 0 ? null : state.carry.join("\n");
}
