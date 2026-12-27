// The acknowledgement gate's orchestration (ADR-0687, delivery, "Enforcement points"), shared by
// the provider pre-tool hook, Lervo's Git hooks, and the claim command: core decides, this module
// reads what the decision needs, tells the pending change, and records the check.
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  composeKnowledgeChange,
  decideKnowledgeGate,
  knowledgeGateBasis,
  knowledgeGateBasisDigest,
  isAgentMemoryItemId,
  knowledgeMemoryChanges,
  knowledgeRuleChanges,
  parseAgentMemoryEntry,
  receivedMemoryHash,
  sha256,
  type AgentMemoryEntry,
  type KnowledgeMemoryChange,
  type KnowledgeChangeOccasion,
  type KnowledgeGateActor,
  type KnowledgeGateDecision,
  type KnowledgeRuleChange,
} from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  readAgentMemory,
  readKnowledgeContent,
  recordKnowledgeActionCheck,
  type DeliverableKnowledgeRules,
  type KnowledgeActionCheck,
} from "@lervo/repository-knowledge-runtime";

import { knowledgeVersionLine } from "./knowledge-version-line.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";

const run = promisify(execFile);
const STAGED_PATHS_TIMEOUT_MS = 1_000;
const MAXIMUM_STAGED_PATHS = 256;

export type KnowledgeGateAction = KnowledgeActionCheck["action"];
const GATED_ACTIONS: readonly string[] = ["commit", "push", "merge", "claim"];

/**
 * Whether the acknowledgement gate holds `action` (delivery, "Enforcement points"): a commit, push,
 * merge, or claim. The actions ADR-0729 added only bring their rules; the gate never holds them.
 */
export function knowledgeGateAction(action: string): action is KnowledgeGateAction {
  return GATED_ACTIONS.includes(action);
}
export type KnowledgeVersionVerification = KnowledgeActionCheck["versionVerification"];

/**
 * Whether the version the gate compared against is the newest one. The gate reads only this host's
 * store. There is one host, and its local writer is the authority, so what the store holds is the
 * newest version and every check is `verified`. The schema keeps `unverified` for a future Hub
 * (ADR-0694); a caller that passes it is still compared against the local store.
 */
export const LOCAL_KNOWLEDGE_VERSION_VERIFICATION: KnowledgeVersionVerification = "verified";

/** A checkout as events name it: only its digest. */
export function knowledgeCheckoutDigest(executionRoot: string): string {
  return sha256(`checkout\0${executionRoot}`);
}

/** The digest a session is compared from, or null for one that never received rules. */
export function sessionGateDigest(
  rules: Pick<DeliverableKnowledgeRules, "acknowledgement">,
  session: Pick<TerminalKnowledgeSession, "baseline">,
): string | null {
  return knowledgeGateBasisDigest(
    knowledgeGateBasis({
      acknowledgement: rules.acknowledgement,
      baselineDeliverySetDigest: session.baseline?.deliverySetDigest ?? null,
    }),
  );
}

/** The paths the checkout has staged, or none when Git cannot say so quickly. */
async function stagedPaths(executionRoot: string): Promise<string[]> {
  try {
    const { stdout } = await run("git", ["diff", "--cached", "--name-only", "-z"], {
      cwd: executionRoot,
      timeout: STAGED_PATHS_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    return stdout.split("\0").filter(Boolean).slice(0, MAXIMUM_STAGED_PATHS);
  } catch {
    return [];
  }
}

async function earlierTexts(
  storage: KnowledgeStoreStorage,
  changes: readonly KnowledgeRuleChange[],
): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (const { earlierHash } of changes) {
    if (texts.has(earlierHash)) continue;
    const bytes = await readKnowledgeContent(storage, earlierHash).catch(() => null);
    if (bytes !== null) texts.set(earlierHash, new TextDecoder().decode(bytes));
  }
  return texts;
}

/**
 * The memory items the session received that are no longer delivered. Read only when the session
 * holds memory, so a session without any reads nothing more.
 */
async function memoryChanges(
  storage: KnowledgeStoreStorage,
  delivered: Readonly<Record<string, string>>,
): Promise<KnowledgeMemoryChange[]> {
  const received = Object.entries(delivered).filter(([id]) => isAgentMemoryItemId(id));
  if (received.length === 0) return [];
  const current = new Map<string, AgentMemoryEntry>(
    (await readAgentMemory(storage, null)).entries.map((stored) => [stored.itemId, stored.entry]),
  );
  const earlier = new Map<string, AgentMemoryEntry | null>();
  for (const [itemId, value] of received) {
    if (current.has(itemId)) continue;
    const hash = receivedMemoryHash(value);
    const bytes = await readKnowledgeContent(storage, hash).catch(() => null);
    earlier.set(hash, bytes === null ? null : parseAgentMemoryEntry(bytes));
  }
  return knowledgeMemoryChanges({
    delivered,
    current,
    earlier: (hash) => earlier.get(hash) ?? null,
  });
}

/**
 * The change a session has not acknowledged, told once (delivery, "Next tool call after a change"):
 * the rules it received whose text changed or that no longer apply, with their earlier text, and
 * the paths this turn wrote or the checkout staged in their scope. The session's delivered set
 * takes each change it was told; it is marked told only when every change fit.
 */
export async function tellKnowledgeChange(input: {
  storage: KnowledgeStoreStorage;
  rules: DeliverableKnowledgeRules;
  session: TerminalKnowledgeSession;
  executionRoot: string;
  occasion: KnowledgeChangeOccasion;
  characterLimit: number;
}): Promise<{ text: string; shownRuleIds: string[]; session: TerminalKnowledgeSession }> {
  const changes = knowledgeRuleChanges(input.rules.rules, input.session, input.rules.unreadable);
  const composed = composeKnowledgeChange({
    header: knowledgeVersionLine(input.rules),
    version: input.rules.version,
    occasion: input.occasion,
    changes,
    earlierTexts: await earlierTexts(input.storage, changes),
    touchedPaths: [
      ...(input.session.writtenPaths ?? []),
      ...(await stagedPaths(input.executionRoot)),
    ],
    delivered: input.session.delivered,
    characterLimit: input.characterLimit,
    unreadableRuleIds: input.rules.unreadable,
    memoryChanges: await memoryChanges(input.storage, input.session.delivered).catch(() => []),
  });
  return {
    text: composed.text,
    shownRuleIds: composed.shownRuleIds,
    session: {
      ...input.session,
      delivered: composed.delivered,
      ...(composed.omittedRuleIds.length === 0
        ? { changeToldDigest: input.rules.deliverySetDigest }
        : {}),
    },
  };
}

/**
 * Whether `action` runs for this session; when held, the pending change as the reason. An
 * unmanaged actor is never held. The session's state changes only by what the reason told it.
 */
export async function gateKnowledgeAction(input: {
  storage: KnowledgeStoreStorage;
  rules: DeliverableKnowledgeRules;
  session: TerminalKnowledgeSession;
  actor: KnowledgeGateActor;
  action: KnowledgeGateAction;
  executionRoot: string;
  characterLimit: number;
}): Promise<{
  decision: KnowledgeGateDecision;
  reason: string | null;
  /** The changes whose text the reason carries. */
  shownRuleIds: string[];
  session: TerminalKnowledgeSession;
}> {
  const decision = decideKnowledgeGate({
    actor: input.actor,
    basis: knowledgeGateBasis({
      acknowledgement: input.rules.acknowledgement,
      baselineDeliverySetDigest: input.session.baseline?.deliverySetDigest ?? null,
    }),
    current: {
      deliverySetDigest: input.rules.deliverySetDigest,
      ruleSetDigest: input.rules.ruleSetDigest,
    },
  });
  if (decision.outcome === "allowed")
    return { decision, reason: null, shownRuleIds: [], session: input.session };
  const told = await tellKnowledgeChange({
    ...input,
    occasion: { kind: "held", action: input.action },
  });
  return { decision, reason: told.text, shownRuleIds: told.shownRuleIds, session: told.session };
}

/** What a gate decided and for whom, as `knowledgeGateCheckRecord` makes it a record. */
export interface KnowledgeGateCheckInput {
  decision: Pick<
    KnowledgeGateDecision,
    "outcome" | "acknowledgedRuleSetDigest" | "currentRuleSetDigest"
  >;
  actor: KnowledgeGateActor;
  providerSessionId: string | null;
  executionRoot: string;
  action: KnowledgeGateAction;
  enforcementPoint: KnowledgeActionCheck["enforcementPoint"];
  versionVerification: KnowledgeVersionVerification;
  /**
   * The ID the hook minted for this check, recorded in time or late so a reader counts one action
   * per check (ADR-0855); null where no hook minted one.
   */
  checkId: string | null;
  /**
   * Whether the hook stopped waiting before this check decided (ADR-0855): the action already ran,
   * so the check is `failed_open` for its deadline, with what it decided as its late outcome.
   */
  late: boolean;
}

/** Records a check where the store takes schema 20 events; elsewhere nothing records it. */
export function recordKnowledgeGateCheck(
  storage: KnowledgeStoreStorage,
  check: KnowledgeGateCheckInput,
  now: Date,
): boolean {
  if (!knowledgeStoreWritable(storage)) return false;
  recordKnowledgeActionCheck(storage, knowledgeGateCheckRecord(check), now);
  return true;
}

/** The `knowledge.action.checked` record of what a gate decided. */
export function knowledgeGateCheckRecord(check: KnowledgeGateCheckInput): KnowledgeActionCheck {
  const id = check.checkId === null ? {} : { checkId: check.checkId };
  const decided = !check.late
    ? { outcome: check.decision.outcome, ...id }
    : {
        outcome: "failed_open" as const,
        failure: { cause: "deadline" as const, ...id, lateOutcome: check.decision.outcome },
      };
  return {
    actor: check.actor,
    ...(check.actor === "agent" && check.providerSessionId !== null
      ? { sessionDigest: sha256(check.providerSessionId) }
      : {}),
    checkoutDigest: knowledgeCheckoutDigest(check.executionRoot),
    action: check.action,
    enforcementPoint: check.enforcementPoint,
    acknowledgedRuleSetDigest: check.decision.acknowledgedRuleSetDigest,
    currentRuleSetDigest: check.decision.currentRuleSetDigest,
    ...decided,
    versionVerification: check.versionVerification,
  };
}

/**
 * Why an action is refused when the launch records that name its AI session's agent do not read:
 * nobody knows which acknowledgement to compare, so the check cannot finish (owner rule
 * `rule_71ba2fb394f82b0827829cd2`). A next launch writes an unreadable file anew; a damaged record
 * of this session is replaced when this session is started again.
 */
export const sessionUnreadableReason = (action: KnowledgeGateAction): string =>
  `knowledge_gate_session_unreadable: Lervo could not read the launch records that name this session's agent, so it could not check the owner rules for this ${action}. The ${action} did not run. Run it again; if it is refused again, report this code. Starting this session again from Lervo writes its launch record anew.`;

/** An action whose session's launch records did not read, as `unidentifiedCheckRecord` takes it. */
export interface UnidentifiedCheckInput {
  executionRoot: string;
  action: KnowledgeGateAction;
  enforcementPoint: KnowledgeActionCheck["enforcementPoint"];
  /** The check's ID, so its record counts as one action with the hook's (ADR-0855). */
  checkId: string | null;
}

/**
 * The `knowledge.action.checked` record of an action whose session's agent is unknown:
 * `failed_open` and `unverified`, as for every check that did not finish, and never a person's
 * allowed action. The action was refused, unless the hook had stopped waiting before the check
 * got here: its own `deadline` record under the same check ID says so (ADR-0855).
 */
export function unidentifiedCheckRecord(check: UnidentifiedCheckInput): KnowledgeActionCheck {
  return {
    actor: "unmanaged",
    checkoutDigest: knowledgeCheckoutDigest(check.executionRoot),
    action: check.action,
    enforcementPoint: check.enforcementPoint,
    acknowledgedRuleSetDigest: null,
    currentRuleSetDigest: null,
    outcome: "failed_open",
    versionVerification: "unverified",
    failure: {
      cause: "session_unreadable",
      ...(check.checkId === null ? {} : { checkId: check.checkId }),
    },
  };
}
