// What the proposal gate keeps between calls in a checkout's private state (never repository
// bytes): the check it could not finish, which attention shows until a later check finishes, the
// merges `lervo knowledge proposal apply` wrote, so the commit that lands one settles it, and which
// agent each proposal is handed to (ADR-1154).
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { withPrivateFileLock } from "./private-file-lock.js";

/** A proposal check that could not finish, and how often since the last one that did. */
export interface UncheckedProposalGate {
  since: string;
  lastAt: string;
  reason: string;
  count: number;
}

/** A merge `apply` wrote: the commit holding `appliedHash` at `path` applies the proposal. */
export interface ProposalApplication {
  itemId: string;
  itemContentHash: string;
  path: string;
  appliedHash: string | null;
  at: string;
}

/** The agent session a proposal was last handed to, and until when no other is handed it. */
export interface ProposalHanding {
  itemId: string;
  itemContentHash: string;
  agentId: string;
  sessionDigest: string;
  /** Handed because it aged, not because the session's change touches its document. */
  batch: boolean;
  /** When an answer last showed it; null while none has. */
  shownAt: string | null;
  until: string;
}

export interface ProposalGateState {
  schemaVersion: 1;
  unchecked: UncheckedProposalGate | null;
  applications: ProposalApplication[];
  /** Additive: a state written before ADR-1154 has none. */
  handings: ProposalHanding[];
}

/**
 * The newest applications kept; an older one settles as hand-applied or ages instead. Each must
 * outlast its pull request's week: 29 agents that apply a batch of 5 every day make 1,015 in one.
 */
const MAXIMUM_APPLICATIONS = 1_024;

const EMPTY: ProposalGateState = {
  schemaVersion: 1,
  unchecked: null,
  applications: [],
  handings: [],
};

export function proposalGateStatePath(evidenceRoot: string): string {
  return resolve(evidenceRoot, ".lervo/state/knowledge/proposal-gate.json");
}

/** The state; an absent file is empty, and one that does not read throws. */
export async function readProposalGateState(evidenceRoot: string): Promise<ProposalGateState> {
  let text: string;
  try {
    text = await readFile(proposalGateStatePath(evidenceRoot), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY;
    throw error;
  }
  const value = JSON.parse(text) as Partial<ProposalGateState>;
  return {
    schemaVersion: 1,
    unchecked: value.unchecked ?? null,
    applications: Array.isArray(value.applications) ? value.applications : [],
    handings: Array.isArray(value.handings) ? value.handings : [],
  };
}

async function writeProposalGateState(
  evidenceRoot: string,
  state: ProposalGateState,
): Promise<void> {
  const path = proposalGateStatePath(evidenceRoot);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

/**
 * Changes the state with `change`, one writer at a time, starting from empty when the file does not
 * read.
 */
export async function updateProposalGateState(
  evidenceRoot: string,
  change: (state: ProposalGateState) => ProposalGateState,
): Promise<void> {
  await withPrivateFileLock(proposalGateStatePath(evidenceRoot), async () => {
    const current = await readProposalGateState(evidenceRoot).catch(() => EMPTY);
    const next = change(current);
    await writeProposalGateState(evidenceRoot, {
      ...next,
      applications: next.applications.slice(-MAXIMUM_APPLICATIONS),
    });
  });
}

/** Marks a check that could not finish; the first one since a finished check sets `since`. */
export function withUncheckedGate(
  state: ProposalGateState,
  reason: string,
  now: Date,
): ProposalGateState {
  const at = now.toISOString();
  return {
    ...state,
    unchecked: {
      since: state.unchecked?.since ?? at,
      lastAt: at,
      reason,
      count: (state.unchecked?.count ?? 0) + 1,
    },
  };
}
