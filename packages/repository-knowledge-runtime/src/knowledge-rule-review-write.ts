// What the rule review stores (rule lifecycle, "The rule review"). Each decision is one version: the
// older rule's profile, the newer rule's profile that names what it replaced, and the event with the
// check's evidence. It is stored only while every rule in it still has the text the check read, and
// never on a rule the owner took back since that text was stated.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  decideKnowledgeRuleChange,
  knowledgeRuleInForce,
  sha256,
  withEndedPart,
  withEndedParts,
  type DurableInstructionCheckedReplacedPart,
  type KnowledgeRuleEndingDecision,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { partlyReplacedRules, withReplacedLinks } from "./knowledge-owner-replaced-parts.js";
import {
  currentRuleProfile,
  ruleProfileChange,
  ruleStateEvent,
  supersededRules,
  type PendingRuleChange,
} from "./knowledge-owner-replacements.js";
import type { CheckedRuleSupersede } from "./knowledge-rule-conflict-check.js";
import {
  KnowledgeStoreError,
  readKnowledgeStore,
  writeKnowledge,
  type KnowledgeVersionEvent,
} from "./knowledge-store.js";

const STATE_CHANGED = "knowledge.rule.state_changed";
const PAGE = 500;
/** How often a decision is planned again when another write changed a profile under it. */
const WRITE_ATTEMPTS = 3;

interface ReviewPlan {
  changes: PendingRuleChange[];
  events: ((version: number) => KnowledgeVersionEvent)[];
}

/** `stored`, or why the decision no longer applies: a rule in it changed, or the owner took it back. */
export type KnowledgeRuleReviewWritten =
  { outcome: "stored"; version: number } | { outcome: "not_applied" };

/** The rules the owner restored after their present text was stated: the owner's word stands. */
export function knowledgeRulesTakenBack(
  storage: KnowledgeStoreStorage,
  ledger: Pick<KnowledgeStoreLedger, "history">,
): Set<string> {
  const takenBack = new Set<string>();
  let afterSeq = 0;
  for (;;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: [STATE_CHANGED] });
    for (const { payload } of page) {
      const { ruleId, version, reason } = payload as Partial<Record<string, unknown>>;
      if (reason !== "restored" || typeof ruleId !== "string" || typeof version !== "number")
        continue;
      if (version > (ledger.history.get(ruleId)?.at(-1)?.version ?? 0)) takenBack.add(ruleId);
    }
    if (page.length < PAGE) return takenBack;
    afterSeq = page.at(-1)!.seq;
  }
}

async function publish(
  storage: KnowledgeStoreStorage,
  input: { decision: unknown; ruleId: string; now: Date },
  plan: (ledger: KnowledgeStoreLedger) => Promise<ReviewPlan | null>,
): Promise<KnowledgeRuleReviewWritten> {
  for (let attempt = 1; ; attempt += 1) {
    const ledger = readKnowledgeStore(storage);
    const planned = await plan(ledger);
    if (planned === null || planned.changes.length === 0) return { outcome: "not_applied" };
    const hashed = planned.changes.map((change) => ({
      ...change,
      contentHash: sha256(change.bytes),
    }));
    const written = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(canonicalJson({ ruleReview: input.decision, base: ledger.version })).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: ledger.version,
        afterRequestIds: [],
        changes: hashed.map(({ itemId, kind, contentHash }) => ({ itemId, kind, contentHash })),
      },
      contents: new Map(hashed.map((change) => [change.contentHash, change.bytes])),
      writer: "local",
      now: input.now,
      whileStoreAuthority: true,
      withVersion: (version) => planned.events.map((event) => event(version)),
    });
    if (written.outcome !== "rejected") return { outcome: "stored", version: written.version };
    if (written.failureCode !== "base_superseded")
      throw new KnowledgeStoreError(
        "knowledge_content_invalid",
        `The review of owner rule ${input.ruleId} was not stored (${written.failureCode}).`,
      );
    if (attempt >= WRITE_ATTEMPTS)
      throw new KnowledgeStoreError(
        "knowledge_write_raced",
        `Owner rule ${input.ruleId}'s profile changed under each of ${WRITE_ATTEMPTS} attempts; its review was not stored, and it is reviewed again.`,
      );
  }
}

/** Stores what the checks of one standing rule against older ones decided. */
export async function writeKnowledgeRuleOverlap(
  storage: KnowledgeStoreStorage,
  input: {
    newer: { ruleId: string; contentHash: string };
    /** The older rule the survey named; the others are ones it had replaced in part. */
    olderRuleId: string;
    supersedes: readonly CheckedRuleSupersede[];
    replacedParts: readonly DurableInstructionCheckedReplacedPart[];
    now: Date;
  },
): Promise<KnowledgeRuleReviewWritten> {
  const { newer, supersedes, replacedParts } = input;
  return publish(
    storage,
    { decision: { newer, supersedes, replacedParts }, ruleId: input.olderRuleId, now: input.now },
    async (ledger) => {
      const takenBack = knowledgeRulesTakenBack(storage, ledger);
      const older = [...supersedes, ...replacedParts].find(
        (entry) => entry.ruleId === input.olderRuleId,
      );
      const profile = await currentRuleProfile(storage, ledger, newer.ruleId);
      if (
        older === undefined ||
        takenBack.has(older.ruleId) ||
        ledger.items.get(older.ruleId)?.contentHash !== older.olderContentHash ||
        ledger.items.get(newer.ruleId)?.contentHash !== newer.contentHash ||
        profile === null ||
        !knowledgeRuleInForce(profile.state)
      )
        return null;
      const checked = {
        ruleId: newer.ruleId,
        supersedes: [],
        checkedSupersedes: supersedes.filter((entry) => !takenBack.has(entry.ruleId)),
        checkedReplacedParts: replacedParts.filter((entry) => !takenBack.has(entry.ruleId)),
      };
      const ended = await supersededRules(storage, ledger, checked);
      const partly = await partlyReplacedRules(storage, ledger, checked, {
        ruleIds: new Set(ended.supersededRuleIds),
        mergedRuleIds: ended.mergedRuleIds,
        statedAgain: false,
      });
      if (![...ended.supersededRuleIds, ...partly.partlyReplacedRuleIds].includes(older.ruleId))
        return null;
      return {
        changes: [
          ruleProfileChange(
            withReplacedLinks(profile, { mergedRuleIds: ended.mergedRuleIds, ...partly }),
          ),
          ...ended.changes,
          ...partly.changes,
        ],
        events: ended.events,
      };
    },
  );
}

/** Stores what an ending check decided about one rule: that it ended, or that some sentences did. */
export async function writeKnowledgeRuleEnding(
  storage: KnowledgeStoreStorage,
  input: {
    ruleId: string;
    contentHash: string;
    decision: Extract<KnowledgeRuleEndingDecision, { outcome: "ended" }>["decision"];
    now: Date;
  },
): Promise<KnowledgeRuleReviewWritten> {
  const { ruleId, contentHash, decision } = input;
  return publish(storage, { decision: input.decision, ruleId, now: input.now }, async (ledger) => {
    const profile = await currentRuleProfile(storage, ledger, ruleId);
    if (
      profile === null ||
      !knowledgeRuleInForce(profile.state) ||
      ledger.items.get(ruleId)?.contentHash !== contentHash ||
      knowledgeRulesTakenBack(storage, ledger).has(ruleId)
    )
      return null;
    if (decision.kind === "ended_part") {
      const parts = withEndedPart(profile.endedParts, decision.part);
      return { changes: [ruleProfileChange(withEndedParts(profile, parts))], events: [] };
    }
    const changed = decideKnowledgeRuleChange(profile, decision);
    if (changed.outcome === "refused") return null;
    return {
      changes: [ruleProfileChange({ ...profile, ...changed.next })],
      events: [
        (version) =>
          ruleStateEvent(storage, {
            ruleId,
            version,
            fromState: profile.state,
            toState: decision.toState,
            reason: "ended",
            supersededBy: null,
            checked: { evidenceRefs: decision.evidenceRefs },
          }),
      ],
    };
  });
}
