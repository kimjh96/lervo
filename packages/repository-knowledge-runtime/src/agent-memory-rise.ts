import { listAgents } from "@lervo/agent-workforce";
import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_RISE_EXISTING,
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
  type ExistingAgentMemoryLesson,
  type ProposedAgentMemoryRise,
} from "@lervo/repository-knowledge";

import {
  AGENT_MEMORY_TURN_EVENT_PREFIX,
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { awakeAgentMemoryLesson, offerAgentMemoryGrowth } from "./agent-memory-offers.js";
import { independent } from "./agent-memory-rise-evidence.js";
import { AGENT_MEMORY_STATE_BYTES } from "./agent-memory-git.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";
import { readKnowledgeStore } from "./knowledge-store.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";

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
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";

export interface AgentMemoryRiseResult {
  rose: number;
  offered: number;
  deferred: boolean;
}

const awakeLesson = awakeAgentMemoryLesson;

/** Whether a rise is due; marks this run when it is. */
async function due(root: string, now: Date): Promise<boolean> {
  const state = (await readPrivate(root, STATE_ROOT, "rise.json")) as {
    checkedAt?: unknown;
  } | null;
  const last = typeof state?.checkedAt === "string" ? Date.parse(state.checkedAt) : NaN;
  if (now.getTime() - last < RISE_PERIOD_MS) return false;
  await writePrivate(root, STATE_ROOT, "rise.json", { checkedAt: now.toISOString() });
  return true;
}

/**
 * Lessons a refused rise was proposed from, by item and content hash: not proposed again until
 * one of them changes, so a refusal does not cost two governed calls every six hours.
 */
type Refused = Record<string, string>;

async function readRefused(root: string): Promise<Refused> {
  const state = (await readPrivate(
    root,
    STATE_ROOT,
    "rise-refused.json",
    AGENT_MEMORY_STATE_BYTES,
  )) as {
    refused?: unknown;
  } | null;
  return state?.refused !== null && typeof state?.refused === "object"
    ? (state.refused as Refused)
    : {};
}

interface Proposals {
  agreed: ProposedAgentMemoryRise[];
  duplicates: { group: ProposedAgentMemoryRise; existing: number }[];
  /** Groups the check disagreed with. */
  declined: ProposedAgentMemoryRise[];
}

/** Proposals the check agreed with, and those restating an existing lesson; null on a deferral. */
async function agreedGroups(
  context: InstructionCaptureContext,
  key: string,
  lessons: readonly AgentMemoryLesson[],
  existing: readonly ExistingAgentMemoryLesson[],
): Promise<Proposals | null> {
  const none: Proposals = { agreed: [], duplicates: [], declined: [] };
  const identity = (stage: string, prefix: string) => ({
    captureId: `kcap_${sha256(`${stage}\0${key}`).slice(7, 31)}`,
    runPrefix: prefix,
    turnEventPrefix: AGENT_MEMORY_TURN_EVENT_PREFIX,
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
  if (proposed.status !== "assessed") return none;
  let groups: ProposedAgentMemoryRise[];
  try {
    groups = parseAgentMemoryRiseResponse(proposed.value, lessons);
  } catch {
    return none;
  }
  if (groups.length === 0) return none;
  const checked = await runGovernedCaptureCall({
    context,
    call: identity(AGENT_MEMORY_RISE_CHECK_STAGE, "memrisecheck"),
    systemPrompt: agentMemoryRiseCheckInstruction,
    catalogEntries: [],
    sourceRevision: key,
    request: async () => agentMemoryRiseCheckRequest(lessons, groups, existing),
  });
  if (checked.status === "deferred") return null;
  if (checked.status !== "assessed") return none;
  try {
    const verdicts = parseAgentMemoryRiseCheckResponse(
      checked.value,
      groups.length,
      existing.length,
    );
    return {
      agreed: groups.filter((_, index) => verdicts.agreed.has(index)),
      declined: groups.filter(
        (_, index) => !verdicts.agreed.has(index) && !verdicts.duplicates.has(index),
      ),
      duplicates: [...verdicts.duplicates].map(([index, of]) => ({
        group: groups[index]!,
        existing: of,
      })),
    };
  } catch {
    return none;
  }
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
  const pathsFrom = members.find((member) => member.entry.pathsFrom !== undefined)?.entry.pathsFrom;
  return {
    schemaVersion: 1,
    agentId: members[0]!.entry.agentId,
    workspaceId: null,
    subject: group.subject,
    kind: members.every((member) => member.entry.kind === "feedback") ? "feedback" : "decision",
    text: group.text,
    scope: { paths, actions },
    ...(pathsFrom === undefined ? {} : { pathsFrom }),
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
  existing: Set<string>,
): Promise<boolean> {
  // A lesson already on the item stands as it is: a rise never rewrites it, revives one the owner
  // retired, or releases one canon holds back.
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
  existing.add(recorded.itemId);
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

interface RiseTarget {
  level: "role" | "repository";
  role: string | null;
  reach: string;
}

/**
 * The lessons the target level already holds for the check to compare against: every retired and
 * held one first, so the owner's declines are always in view, then the newest awake ones.
 */
function lessonsAt(entries: readonly StoredAgentMemory[], target: RiseTarget) {
  const rank = (stored: StoredAgentMemory) => (existingView(stored).state === "awake" ? 1 : 0);
  return entries
    .filter(
      (stored) =>
        stored.entry.level === target.level &&
        (target.level === "repository" || stored.entry.rise?.role === target.role),
    )
    .sort((left, right) => rank(left) - rank(right) || right.version - left.version)
    .slice(0, AGENT_MEMORY_RISE_EXISTING);
}

function existingView(stored: StoredAgentMemory): ExistingAgentMemoryLesson {
  const state =
    (stored.entry.dormant ?? null) !== null
      ? "retired"
      : (stored.entry.heldAgainstCanon ?? null) !== null
        ? "held"
        : "awake";
  return { subject: stored.entry.subject, text: stored.entry.text, state };
}

/** Proposes, checks, and writes the rises of one group of lessons; null when a call deferred. */
async function riseFrom(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
  candidates: readonly { stored: StoredAgentMemory; holder: string }[],
  target: RiseTarget,
  levels: { entries: readonly StoredAgentMemory[]; existing: Set<string>; refused: Refused },
): Promise<number | null> {
  const root = context.storage.paths.repositoryRoot;
  const chosen = [...candidates]
    .filter(({ stored }) => levels.refused[stored.itemId] !== stored.contentHash)
    .sort((left, right) => right.stored.version - left.stored.version)
    .slice(0, AGENT_MEMORY_RISE_LESSONS);
  if (new Set(chosen.map((candidate) => candidate.holder)).size < 2) return 0;
  const lessons = chosen.map(({ stored, holder }) => ({
    agentId: holder,
    kind: stored.entry.kind,
    subject: stored.entry.subject,
    text: stored.entry.text,
  }));
  const held = lessonsAt(levels.entries, target);
  const key = sha256(chosen.map((candidate) => candidate.stored.contentHash).join("\n"));
  const proposals = await agreedGroups(context, key, lessons, held.map(existingView));
  if (proposals === null) return null;
  const refuse = (members: readonly StoredAgentMemory[]) => {
    for (const member of members) levels.refused[member.itemId] = member.contentHash;
  };
  for (const { group, existing } of proposals.duplicates) {
    const members = group.indexes.map((index) => chosen[index]!.stored);
    const lesson = held[existing]!;
    refuse(members);
    // The owner's decline holds: a lesson they retired does not come back under another name.
    await recordEffectNotice(root, {
      noticeId: `agent_memory_rise_refused:${lesson.itemId}:${key}`,
      occurredAt: context.now().toISOString(),
      effect: "agent_memory_rise_refused",
      targets: [lesson.itemId, ...members.map((member) => member.itemId)].slice(0, 16),
      reason: `A new rise "${group.subject}" restates the lesson "${lesson.entry.subject}" (${existingView(lesson).state}), so it was not written`,
      crossCheck: { reviewers: ["independent cross-check"], verdict: "duplicate" },
      undo: "none: the earlier lesson stands as it is, and no command restores the refused rise",
    });
  }
  // A group the check declined is not proposed again until one of its lessons changes.
  for (const group of proposals.declined)
    refuse(group.indexes.map((index) => chosen[index]!.stored));
  // A text the level already declined or holds back is refused without the model's word for it.
  const declinedTexts = new Set(
    held
      .filter((stored) => existingView(stored).state !== "awake")
      .map((stored) => stored.entry.text.trim().toLowerCase()),
  );
  let rose = 0;
  for (const group of proposals.agreed) {
    const members = group.indexes.map((index) => chosen[index]!.stored);
    if (!(await independent(root, members)) || declinedTexts.has(group.text.trim().toLowerCase())) {
      refuse(members);
      continue;
    }
    const entry = risenEntry(target.level, target.role, group, members, context.now());
    if (await writeRise(context, store, entry, target.reach, levels.existing)) rose += 1;
    else refuse(members);
  }
  return rose;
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
  const levels = {
    entries,
    existing: new Set(entries.map((stored) => stored.itemId)),
    refused: await readRefused(root),
  };
  const risen = new Set(entries.flatMap((stored) => stored.entry.rise?.sources ?? []));
  const byRole = new Map<string, { stored: StoredAgentMemory; holder: string }[]>();
  for (const stored of entries) {
    const role = roles.get(stored.entry.agentId);
    if (stored.entry.level !== "agent" || role === undefined || risen.has(stored.itemId)) continue;
    if (!awakeLesson(stored)) continue;
    byRole.set(role, [...(byRole.get(role) ?? []), { stored, holder: stored.entry.agentId }]);
  }
  const run = async () => {
    for (const [role, candidates] of byRole) {
      const target = { level: "role" as const, role, reach: `every ${role} agent` };
      const rose = await riseFrom(context, store, candidates, target, levels);
      if (rose === null) return false;
      result.rose += rose;
    }
    const roleLessons = entries
      .filter(
        (stored) =>
          stored.entry.level === "role" && !risen.has(stored.itemId) && awakeLesson(stored),
      )
      .map((stored) => ({ stored, holder: `role:${stored.entry.rise?.role ?? ""}` }));
    const target = {
      level: "repository" as const,
      role: null,
      reach: "every agent of the repository",
    };
    const rose = await riseFrom(context, store, roleLessons, target, levels);
    if (rose === null) return false;
    result.rose += rose;
    return true;
  };
  result.deferred = !(await run());
  // Pruned against the store's items, not the entries read: an item whose content did not read
  // this once keeps its records.
  const stored = new Set(readKnowledgeStore(store).items.keys());
  await writePrivate(
    root,
    STATE_ROOT,
    "rise-refused.json",
    {
      schemaVersion: 1,
      refused: Object.fromEntries(
        Object.entries(levels.refused).filter(([itemId]) => stored.has(itemId)),
      ),
    },
    AGENT_MEMORY_STATE_BYTES,
  );
  // Offers need no provider call, so a deferred rise still makes them.
  result.offered = await offerAgentMemoryGrowth(root, store, entries, context.now(), stored);
  return result;
}
