// ADR-0743, "New rules get a profile at intake": derives where a rule text the owner is about to
// state is enforced, for the owner write to publish with the text in one version, as ADR-0732
// places its scope. The caller supplies the provider call, which runs outside the foreground share
// (ADR-0733).
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  canonicalJson,
  decideKnowledgeRuleEnforcement,
  knowledgeAuthority,
  knowledgeRuleCiChecks,
  knowledgeRuleDeliveredText,
  knowledgeRulePartsNote,
  knowledgeRuleEnforcementCheckInstruction,
  knowledgeRuleEnforcementCheckRequest,
  knowledgeRuleEnforcementInstruction,
  knowledgeRuleEnforcementProblem,
  knowledgeRuleEnforcementRequest,
  knowledgeRuleProfile,
  knowledgeRuleUncoveredActions,
  ownerStatedKnowledgeRuleProfile,
  parseKnowledgeRuleEnforcementCheckResponse,
  parseKnowledgeRuleEnforcementResponse,
  sha256,
  type KnowledgeRuleAction,
  type KnowledgeRuleCiCheck,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleEnforcementCheck,
  type KnowledgeRuleEnforcementProposal,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";
import { KnowledgeStoreError, readKnowledgeStore } from "./knowledge-store.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

const run = promisify(execFile);
const WORKFLOWS = ".github/workflows/";

/**
 * The jobs of the workflows Git tracks. Git failing, or a workflow it lists that cannot be read
 * (deleted from the checkout, or not readable), is an error, never an empty list: a workflow read
 * as empty would drop its jobs, and with them every `ci` point a profile could name.
 */
export async function readKnowledgeRuleCiChecks(root: string): Promise<KnowledgeRuleCiCheck[]> {
  const listed = await run("git", ["-C", root, "ls-files", "-z", "--", WORKFLOWS], {
    encoding: "utf8",
  });
  const paths = listed.stdout
    .split("\0")
    .filter((path) => /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(path));
  const workflows = await Promise.all(
    paths.map(async (path) => ({ path, text: await readFile(resolve(root, path), "utf8") })),
  );
  return knowledgeRuleCiChecks(workflows);
}

/**
 * Where a rule's enforcement stands after intake. `placed`: a profile both answers support is
 * ready to store with the text. `kept`: the stored profile was decided on this same text.
 * `not_placed`: no profile is stored, so the rule shows as `no_profile` in `owner_rule_unenforced`;
 * `no_answer` when a call gave none, `response_invalid` when an answer broke its contract,
 * `checks_unreadable` when Git could not list the workflows or one it lists could not be read,
 * `scope_uncovered` when the decided profile leaves an action of the rule's scope with no point
 * (ADR-0852), `rule_changed` when the text has no title or the version did not store the profile
 * with it, and `not_applied` when intake could not store the rule with its profile.
 */
export type KnowledgeRuleEnforcementPlacement =
  | { status: "placed"; enforcement: KnowledgeRuleEnforcement }
  | { status: "kept" }
  | {
      status: "not_placed";
      reason:
        | "no_answer"
        | "response_invalid"
        | "checks_unreadable"
        | "scope_uncovered"
        | "rule_changed"
        | "not_applied";
    };

/**
 * Where one derivation stands in the knowledge resident, which gives a cycle few provider calls.
 * `held`: the proposal is in, and its check was held back before it ran or cut; the caller keeps
 * the proposal's answer and passes it back, so a later cycle runs only the check. `waiting`: the
 * proposal's call was held back before it ran or cut. Otherwise the derivation's placement.
 */
export type KnowledgeRuleEnforcementStep =
  | KnowledgeRuleEnforcementPlacement
  | { status: "held"; proposalValue: unknown }
  | { status: "waiting" };

/**
 * One derivation: the proposal, then the independent check of each point. No profile is decided
 * without its check, so a check with no answer leaves the rule without one.
 */
export async function deriveKnowledgeRuleEnforcement(input: {
  rule: KnowledgeRuleProfile;
  ciChecks: readonly KnowledgeRuleCiCheck[];
  /** The actions of the scope the rule is stored with, which the profile must cover. */
  actions: readonly KnowledgeRuleAction[];
  ask: KnowledgeRuleScopeAsk;
  now: Date;
}): Promise<KnowledgeRuleEnforcementPlacement> {
  const step = await deriveKnowledgeRuleEnforcementStep(input);
  return step.status === "held" || step.status === "waiting"
    ? { status: "not_placed", reason: "no_answer" }
    : step;
}

/**
 * The derivation as the resident runs it. A call held back before it ran, or cut by the resident's
 * stop, is no answer: it leaves the step `waiting` or `held`, never `not_placed`, so neither a full
 * host nor a stop spends an attempt of the rule.
 * With `heldProposal`, the proposal is not asked again.
 */
export async function deriveKnowledgeRuleEnforcementStep(input: {
  rule: KnowledgeRuleProfile;
  ciChecks: readonly KnowledgeRuleCiCheck[];
  actions: readonly KnowledgeRuleAction[];
  ask: KnowledgeRuleScopeAsk;
  now: Date;
  heldProposal?: unknown;
}): Promise<KnowledgeRuleEnforcementStep> {
  const subject = {
    ruleId: input.rule.ruleId,
    title: input.rule.title,
    text: `${knowledgeRuleDeliveredText(input.rule.text)}${knowledgeRulePartsNote(input.rule)}`,
  };
  const heldBack = (answer: Awaited<ReturnType<KnowledgeRuleScopeAsk>>) =>
    answer.status === "deferred" && (answer.attempted !== true || answer.cut === true);
  const proposed: Awaited<ReturnType<KnowledgeRuleScopeAsk>> =
    input.heldProposal === undefined
      ? await input.ask({
          stage: "derive",
          systemPrompt: knowledgeRuleEnforcementInstruction,
          request: knowledgeRuleEnforcementRequest({
            rule: subject,
            ciChecks: input.ciChecks,
            actions: input.actions,
          }),
        })
      : { status: "answered", value: input.heldProposal };
  if (heldBack(proposed)) return { status: "waiting" };
  if (proposed.status !== "answered") return { status: "not_placed", reason: "no_answer" };
  let proposal: KnowledgeRuleEnforcementProposal;
  try {
    proposal = parseKnowledgeRuleEnforcementResponse(proposed.value);
  } catch {
    return { status: "not_placed", reason: "response_invalid" };
  }
  const checked = await input.ask({
    stage: "check",
    systemPrompt: knowledgeRuleEnforcementCheckInstruction,
    request: knowledgeRuleEnforcementCheckRequest({
      rule: subject,
      ciChecks: input.ciChecks,
      actions: input.actions,
      proposal,
    }),
  });
  if (heldBack(checked)) return { status: "held", proposalValue: proposed.value };
  if (checked.status !== "answered") return { status: "not_placed", reason: "no_answer" };
  let check: KnowledgeRuleEnforcementCheck;
  try {
    check = parseKnowledgeRuleEnforcementCheckResponse(checked.value);
  } catch {
    return { status: "not_placed", reason: "response_invalid" };
  }
  const decision = decideKnowledgeRuleEnforcement({ proposal, check, ciChecks: input.ciChecks });
  const enforcement: KnowledgeRuleEnforcement = {
    basedOn: input.rule.contentHash,
    points: [...decision.points].sort((left, right) => (left.point < right.point ? -1 : 1)),
    none: decision.none,
    noMechanism: decision.noMechanism,
    by: "lervo",
    evidenceRefs: [sha256(canonicalJson(proposed.value)), sha256(canonicalJson(checked.value))],
    decidedAt: input.now.toISOString(),
  };
  if (knowledgeRuleEnforcementProblem(enforcement) !== null)
    return { status: "not_placed", reason: "response_invalid" };
  return knowledgeRuleUncoveredActions(input.actions, enforcement).length === 0
    ? { status: "placed", enforcement }
    : { status: "not_placed", reason: "scope_uncovered" };
}

/**
 * Derives the enforcement of a rule text the owner is about to state. The same text stated again
 * keeps the profile it has, the owner's own included. Null while the repository holds its owner
 * rules, which have no profile. `actions` is the scope intake derived for the text; without it,
 * the scope the rule is stored with when no scope is derived.
 */
export async function placeKnowledgeRuleEnforcementAtWrite(input: {
  repositoryRoot: string;
  ruleId: string;
  text: string;
  ask: KnowledgeRuleScopeAsk;
  now: Date;
  actions?: readonly KnowledgeRuleAction[];
  readCiChecks?: (root: string) => Promise<KnowledgeRuleCiCheck[]>;
}): Promise<KnowledgeRuleEnforcementPlacement | null> {
  const rule = knowledgeRuleProfile(
    input.ruleId,
    input.text,
    sha256(new TextEncoder().encode(input.text)),
  );
  if (rule === null) return { status: "not_placed", reason: "rule_changed" };
  // The store is read and closed before any provider call, so no call holds it open.
  const previous = await withKnowledgeStoreAt(input.repositoryRoot, async (storage) => {
    const ledger = readKnowledgeStore(storage);
    if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store") return null;
    if (ledger.items.get(input.ruleId)?.kind !== "owner_rule") return { profile: null };
    try {
      return { profile: await readKnowledgeRuleProfile(storage, ledger, input.ruleId) };
    } catch (error) {
      if (error instanceof KnowledgeStoreError && error.code === "knowledge_rule_missing")
        return { profile: null };
      throw error;
    }
  });
  if (previous === null) return null;
  const stated = ownerStatedKnowledgeRuleProfile(rule, previous.profile).profile;
  if (stated.enforcement !== undefined) return { status: "kept" };
  // Proposing without the jobs would drop every `ci` point as one the repository does not run.
  const ciChecks = await (input.readCiChecks ?? readKnowledgeRuleCiChecks)(
    input.repositoryRoot,
  ).catch(() => null);
  if (ciChecks === null) return { status: "not_placed", reason: "checks_unreadable" };
  return deriveKnowledgeRuleEnforcement({
    rule,
    ciChecks,
    actions: input.actions ?? stated.scope.actions,
    ask: input.ask,
    now: input.now,
  });
}
