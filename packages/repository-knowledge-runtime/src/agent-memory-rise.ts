import { resolve } from "node:path";

import { listAgents } from "@lervo/agent-workforce";
import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_RISE_LESSONS,
  agentMemoryRiseCheckInstruction,
  agentMemoryRiseCheckRequest,
  agentMemoryRiseInstruction,
  agentMemoryRiseRequest,
  parseAgentMemoryRiseCheckResponse,
  parseAgentMemoryRiseResponse,
  agentMemoryEntryItemId,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryLesson,
  type ProposedAgentMemoryRise,
} from "@lervo/repository-knowledge";

import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { agentMemoryCanonUnchecked } from "./agent-memory-canon-state.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";

/**
 * ADR-0693 decision 8 in the knowledge resident: learn as a team. A decision or feedback entry
 * with no anchors rises to its role when lessons of two agents of the role state it, from
 * different turns, and the independent check agrees; a role lesson rises to the repository when
 * two roles hold it. Each rise is a versioned write named in the after-the-fact notice with its
 * undo, and a risen entry stays non-canonical. A repository lesson that keeps holding for 14 days
 * is offered as a rule or a skill in the notice; it becomes a rule only when the owner says so.
 */
export const AGENT_MEMORY_RISE_STAGE = "agent_memory_rise";
export const AGENT_MEMORY_RISE_CHECK_STAGE = "agent_memory_rise_check";
const RISE_PERIOD_MS = 6 * 3_600_000;
const OFFER_AFTER_MS = 14 * 86_400_000;
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";

export interface AgentMemoryRiseResult {
  rose: number;
  offered: number;
  deferred: boolean;
}

function awakeLesson(stored: StoredAgentMemory): boolean {
  const { entry } = stored;
  return (
    (entry.kind === "decision" || entry.kind === "feedback") &&
    entry.anchors.length === 0 &&
    (entry.dormant ?? null) === null &&
    (entry.heldAgainstCanon ?? null) === null
  );
}

/** Whether a rise is due; marks this run when it is. */
async function due(root: string, now: Date): Promise<boolean> {
  const state = (await readPrivate(resolve(root, STATE_ROOT, "rise.json"))) as {
    checkedAt?: unknown;
  } | null;
  const last = typeof state?.checkedAt === "string" ? Date.parse(state.checkedAt) : NaN;
  if (now.getTime() - last < RISE_PERIOD_MS) return false;
  await writePrivate(root, STATE_ROOT, "rise.json", { checkedAt: now.toISOString() });
  return true;
}

/** Proposals the check agreed with, or null when a call deferred. */
async function agreedGroups(
  context: InstructionCaptureContext,
  key: string,
  lessons: readonly AgentMemoryLesson[],
): Promise<ProposedAgentMemoryRise[] | null> {
  const identity = (stage: string, prefix: string) => ({
    captureId: `kcap_${sha256(`${stage}\0${key}`).slice(7, 31)}`,
    runPrefix: prefix,
    turnEventPrefix: "kmem",
    stage,
  });
  const proposed = await runGovernedCaptureCall({
    context,
    call: identity(AGENT_MEMORY_RISE_STAGE, "memrise"),
    systemPrompt: agentMemoryRiseInstruction,
    catalogEntries: [],
    sourceRevision: key,
    request: async () => agentMemoryRiseRequest(lessons),
  });
  if (proposed.status === "deferred") return null;
  if (proposed.status !== "assessed") return [];
  let groups: ProposedAgentMemoryRise[];
  try {
    groups = parseAgentMemoryRiseResponse(proposed.value, lessons);
  } catch {
    return [];
  }
  if (groups.length === 0) return [];
  const checked = await runGovernedCaptureCall({
    context,
    call: identity(AGENT_MEMORY_RISE_CHECK_STAGE, "memrisecheck"),
    systemPrompt: agentMemoryRiseCheckInstruction,
    catalogEntries: [],
    sourceRevision: key,
    request: async () => agentMemoryRiseCheckRequest(lessons, groups),
  });
  if (checked.status === "deferred") return null;
  if (checked.status !== "assessed") return [];
  try {
    const agreed = parseAgentMemoryRiseCheckResponse(checked.value, groups.length);
    return groups.filter((_, index) => agreed.has(index));
  } catch {
    return [];
  }
}

/**
 * Members from different turns and different evidence (ADR-0693 decision 8): no two share a
 * captured turn or, when recorded, a session, and no two cite the same evidence, so one event
 * never rises as a lesson.
 */
function independent(members: readonly StoredAgentMemory[]): boolean {
  const turns = members.map(
    (member) =>
      member.entry.source.workDigest ?? member.entry.source.sessionDigest ?? member.itemId,
  );
  const evidence = members.flatMap((member) =>
    member.entry.source.evidence.map((item) => JSON.stringify(item).toLowerCase()),
  );
  return new Set(turns).size === turns.length && new Set(evidence).size === evidence.length;
}

function risenEntry(
  level: "role" | "repository",
  role: string | null,
  group: ProposedAgentMemoryRise,
  members: readonly StoredAgentMemory[],
  now: Date,
): AgentMemoryEntry {
  const paths = [...new Set(members.flatMap((member) => member.entry.scope.paths))].slice(0, 16);
  const actions = [...new Set(members.flatMap((member) => member.entry.scope.actions))];
  return {
    schemaVersion: 1,
    agentId: members[0]!.entry.agentId,
    workspaceId: null,
    subject: group.subject,
    kind: members.every((member) => member.entry.kind === "feedback") ? "feedback" : "decision",
    text: group.text,
    scope: { paths, actions },
    source: { origin: "rise", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level,
    rise: {
      role,
      sources: members.map((member) => member.itemId),
      shape: group.shape,
      at: now.toISOString(),
    },
    recordedAt: now.toISOString(),
  };
}

async function writeRise(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
  entry: AgentMemoryEntry,
  reach: string,
  existing: ReadonlySet<string>,
): Promise<boolean> {
  // A lesson already on the subject stands as it is: a rise never rewrites it, revives one the
  // owner retired, or releases one canon holds back.
  if (existing.has(agentMemoryEntryItemId(entry))) return false;
  let recorded;
  try {
    recorded = await recordAgentMemory(store, {
      entry,
      // A lesson rests on the entries it rose from, whose evidence was checked when written.
      checkEvidence: async () => ({ verdict: "verified" }),
    });
  } catch (error) {
    if (error instanceof AgentMemoryError) return false;
    throw error;
  }
  if (recorded.outcome !== "recorded") return false;
  await recordEffectNotice(context.storage.paths.repositoryRoot, {
    noticeId: `agent_memory_rose:${recorded.itemId}:${recorded.version}`,
    occurredAt: entry.recordedAt,
    effect: "agent_memory_rose",
    targets: [recorded.itemId, ...entry.rise!.sources].slice(0, 16),
    reason: `The lesson "${entry.subject}" now reaches ${reach}, from ${entry.rise!.sources.length} entries`,
    crossCheck: { reviewers: ["independent cross-check"], verdict: "agreed" },
    undo: `lervo agent memory retire ${recorded.itemId}`,
  });
  return true;
}

/** Proposes, checks, and writes the rises of one group of lessons; null when a call deferred. */
async function riseFrom(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
  candidates: readonly { stored: StoredAgentMemory; holder: string }[],
  target: { level: "role" | "repository"; role: string | null; reach: string },
  existing: ReadonlySet<string>,
): Promise<number | null> {
  const chosen = [...candidates]
    .sort((left, right) => right.stored.version - left.stored.version)
    .slice(0, AGENT_MEMORY_RISE_LESSONS);
  if (new Set(chosen.map((candidate) => candidate.holder)).size < 2) return 0;
  const lessons = chosen.map(({ stored, holder }) => ({
    agentId: holder,
    kind: stored.entry.kind,
    subject: stored.entry.subject,
    text: stored.entry.text,
  }));
  const key = sha256(chosen.map((candidate) => candidate.stored.contentHash).join("\n"));
  const groups = await agreedGroups(context, key, lessons);
  if (groups === null) return null;
  let rose = 0;
  for (const group of groups) {
    const members = group.indexes.map((index) => chosen[index]!.stored);
    if (!independent(members)) continue;
    const entry = risenEntry(target.level, target.role, group, members, context.now());
    if (await writeRise(context, store, entry, target.reach, existing)) rose += 1;
  }
  return rose;
}

/**
 * Offers each repository lesson that held for 14 days as a rule or a skill, once per version: the
 * offers made are kept in a private state file, not left to the notice journal's window. Only a
 * lesson the check against canon settled as consistent is offered, and the notice names that
 * check, never one that did not run.
 */
async function offerGrowth(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
  entries: readonly StoredAgentMemory[],
): Promise<number> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const due = entries.filter((stored) => {
    const rise = stored.entry.rise ?? null;
    return (
      stored.entry.level === "repository" &&
      rise !== null &&
      awakeLesson(stored) &&
      rise.shape !== "fact" &&
      now.getTime() - Date.parse(rise.at) >= OFFER_AFTER_MS
    );
  });
  if (due.length === 0) return 0;
  const state = (await readPrivate(resolve(root, STATE_ROOT, "offers.json"))) as {
    offered?: unknown;
  } | null;
  const offered: Record<string, string> =
    state?.offered !== null && typeof state?.offered === "object"
      ? (state.offered as Record<string, string>)
      : {};
  const rules = await readDeliverableKnowledgeRules(store, root);
  const unsettled = await agentMemoryCanonUnchecked(root, due, rules.ruleSetDigest);
  let count = 0;
  for (const stored of due) {
    if (offered[stored.itemId] === stored.contentHash || unsettled.has(stored.itemId)) continue;
    const rule = stored.entry.rise!.shape === "instruction";
    await recordEffectNotice(root, {
      noticeId: `agent_memory_offer:${stored.itemId}:${stored.contentHash}`,
      occurredAt: now.toISOString(),
      effect: rule ? "agent_memory_rule_offer" : "agent_memory_skill_candidate",
      targets: [stored.itemId],
      reason: rule
        ? `The team's lesson "${stored.entry.subject}" held for 14 days; make it a rule with lervo agent memory promote ${stored.itemId}`
        : `The team's procedure "${stored.entry.subject}" held for 14 days and is a skill candidate`,
      crossCheck: { reviewers: ["check against owner rules"], verdict: "consistent" },
      undo: `lervo agent memory retire ${stored.itemId}`,
    });
    offered[stored.itemId] = stored.contentHash;
    count += 1;
  }
  await writePrivate(root, STATE_ROOT, "offers.json", { schemaVersion: 1, offered });
  return count;
}

/** One run of team learning: roles, then the repository, then growth offers; every 6 hours. */
export async function riseAgentMemory(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
  options: { roles?: () => Promise<ReadonlyMap<string, string>> } = {},
): Promise<AgentMemoryRiseResult> {
  const root = context.storage.paths.repositoryRoot;
  const result: AgentMemoryRiseResult = { rose: 0, offered: 0, deferred: false };
  if (!(await due(root, context.now()))) return result;
  // Only the team's active agents count: Lervo's own maintenance agents and retired agents do not
  // make a lesson the team's (owner rule on Lervo maintenance agents).
  const roles =
    (await options.roles?.()) ??
    new Map(
      (await listAgents(root, { readOnly: true }))
        .filter((agent) => agent.origin !== "lervo" && agent.status === "active")
        .map((agent) => [agent.agentId, agent.roleId]),
    );
  const entries = (await readAgentMemory(store, null)).entries;
  const existing = new Set(entries.map((stored) => stored.itemId));
  const risen = new Set(entries.flatMap((stored) => stored.entry.rise?.sources ?? []));
  const byRole = new Map<string, { stored: StoredAgentMemory; holder: string }[]>();
  for (const stored of entries) {
    const role = roles.get(stored.entry.agentId);
    if (stored.entry.level !== "agent" || role === undefined || risen.has(stored.itemId)) continue;
    if (!awakeLesson(stored)) continue;
    byRole.set(role, [...(byRole.get(role) ?? []), { stored, holder: stored.entry.agentId }]);
  }
  for (const [role, candidates] of byRole) {
    const rose = await riseFrom(
      context,
      store,
      candidates,
      {
        level: "role",
        role,
        reach: `every ${role} agent`,
      },
      existing,
    );
    if (rose === null) return { ...result, deferred: true };
    result.rose += rose;
  }
  const roleLessons = entries
    .filter(
      (stored) => stored.entry.level === "role" && !risen.has(stored.itemId) && awakeLesson(stored),
    )
    .map((stored) => ({ stored, holder: `role:${stored.entry.rise?.role ?? ""}` }));
  const rose = await riseFrom(
    context,
    store,
    roleLessons,
    {
      level: "repository",
      role: null,
      reach: "every agent of the repository",
    },
    existing,
  );
  if (rose === null) return { ...result, deferred: true };
  result.rose += rose;
  result.offered = await offerGrowth(context, store, entries);
  return result;
}
