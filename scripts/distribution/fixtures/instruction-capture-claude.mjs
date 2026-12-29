#!/usr/bin/env node

// Fixture Claude provider for ADR-0467 owner-turn capture and the checks that follow it: the
// cross-check (ADR-0561), the held-capture review (ADR-0710), the rule conflict check (ADR-0782),
// and the same-words check (ADR-0979). It answers the no-capability JSON contract from
// `instruction-capture-plan.json` beside this script, keyed by the sha256 digest of the owner turn,
// so a test decides the semantic classification instead of a model and never relies on words in the
// turn. It logs only digests and whether context arrived.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.includes("--version")) {
  console.log("claude-instruction-capture-fixture 1.0.0");
  process.exit(0);
}

const directory = dirname(fileURLToPath(import.meta.url));
const planPath = resolve(directory, "instruction-capture-plan.json");
const logPath = resolve(directory, "instruction-capture-calls.jsonl");
let text = "";
for await (const chunk of process.stdin) text += chunk;
const request = JSON.parse(text);
if (request.task === "provider_cli_admission_probe") {
  console.log(
    JSON.stringify({
      is_error: false,
      result: '{"ok":true}',
      stop_reason: "end_turn",
      num_turns: 1,
      usage: { server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } },
      modelUsage: {
        fixture: {
          inputTokens: 10,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 5,
          contextWindow: 200000,
        },
      },
      permission_denials: [],
    }),
  );
  process.exit(0);
}
/** One response in the shape the no-capability runner reads. */
function answer(response) {
  console.log(
    JSON.stringify({
      is_error: false,
      result: JSON.stringify(response),
      structured_output: response,
      permission_denials: [],
      stop_reason: "tool_use",
      num_turns: 2,
      usage: { server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } },
      modelUsage: {
        fixture: {
          inputTokens: 900,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 150,
          contextWindow: 200_000,
        },
      },
    }),
  );
}
// ADR-0710: `held-capture-review-plan.json` maps a held item's title to `{ verdict, coveredBy }`,
// `coveredBy` naming a rule by its path; an item the plan does not name stays open.
if (request.task === "held_capture_review") {
  const reviewPlanPath = resolve(directory, "held-capture-review-plan.json");
  const reviewPlan = existsSync(reviewPlanPath)
    ? JSON.parse(readFileSync(reviewPlanPath, "utf8"))
    : {};
  appendFileSync(
    logPath,
    `${JSON.stringify({ task: request.task, heldCount: request.held.length, ruleCount: request.rules.length })}\n`,
  );
  if (reviewPlan.fail === true) process.exit(3);
  answer({
    schemaVersion: 1,
    items: request.held.map((item) => {
      const planned = reviewPlan[item.untrustedTitle];
      const rule = request.rules.find((candidate) => candidate.path === planned?.coveredBy);
      return {
        held: item.reference,
        verdict: planned?.verdict ?? "open",
        coveredBy: planned?.verdict === "covered" ? (rule?.reference ?? "r0") : null,
      };
    }),
  });
  process.exit(0);
}
// ADR-0782: `rule-conflict-plan.json` is the answer to every conflict check, `unrelated` without
// it, and `{ "quota": true }` makes the check fail at the usage limit; the log keeps only that a
// check ran and whether either rule ID reached the request.
if (request.task === "owner_rule_conflict_check") {
  const conflictPlanPath = resolve(directory, "rule-conflict-plan.json");
  appendFileSync(
    logPath,
    `${JSON.stringify({ task: request.task, ruleIdSent: /rule_[0-9a-f]{24}/u.test(text) })}\n`,
  );
  const plan = existsSync(conflictPlanPath)
    ? JSON.parse(readFileSync(conflictPlanPath, "utf8"))
    : null;
  if (plan?.quota === true) {
    console.error("You've hit your usage limit for this period.");
    process.exit(1);
  }
  answer(
    plan ?? {
      schemaVersion: 2,
      sharedScope: false,
      olderRemains: [],
      relation: "unrelated",
      citations: [],
    },
  );
  process.exit(0);
}
// ADR-0979: `same-words-plan.json` maps a proposed rule's title to its answer, whose `nearest` names
// a stored rule by its title; a rule it does not name is stated by none. `{ "quota": true }` and
// `{ "fail": true }` make every check fail. The log keeps how many rules were compared.
if (request.task === "owner_rule_same_words_check") {
  const sameWordsPlanPath = resolve(directory, "same-words-plan.json");
  appendFileSync(
    logPath,
    `${JSON.stringify({ task: request.task, storedRuleCount: request.storedRules.length, ruleIdSent: /rule_[0-9a-f]{24}/u.test(text) })}\n`,
  );
  const plan = existsSync(sameWordsPlanPath)
    ? JSON.parse(readFileSync(sameWordsPlanPath, "utf8"))
    : {};
  if (plan.quota === true) {
    console.error("You've hit your usage limit for this period.");
    process.exit(1);
  }
  if (plan.fail === true) process.exit(3);
  const planned = plan[request.proposedRule.title];
  const stored = request.storedRules.find((rule) => rule.title === planned?.nearest);
  const nearest = stored?.reference ?? null;
  const missing = nearest === null ? [] : (planned.missing ?? []);
  answer({
    schemaVersion: 1,
    nearest,
    missing,
    alreadyStated: planned?.alreadyStated ?? (nearest !== null && missing.length === 0),
  });
  process.exit(0);
}
if (
  request.task !== "instruction_capture_assessment" &&
  request.task !== "durable_instruction_cross_check"
)
  throw new Error(`Unexpected fixture task ${request.task}`);
const crossCheck = request.task === "durable_instruction_cross_check";
const ownerText = crossCheck ? request.untrustedOwnerText : request.untrustedOwnerTurn;
const digest = `sha256:${createHash("sha256").update(ownerText).digest("hex")}`;
appendFileSync(
  logPath,
  `${JSON.stringify({
    task: request.task,
    surface: request.surface,
    ownerTurnDigest: digest,
    precedingAgentTurnPresent: request.untrustedPrecedingAgentTurn !== null,
    catalogEntryCount: request.semanticCatalog?.canonicalInstructions?.entries?.length ?? null,
    pendingOwnerRuleCount: request.semanticCatalog?.pendingOwnerRules?.length ?? null,
    priorCrossCheckDisagreementPresent: request.priorCrossCheckDisagreement !== undefined,
    laterRuleCount: request.laterRules?.length ?? 0,
    replacedRuleCount: request.replaces?.length ?? 0,
    citedSectionCount: request.untrustedCitedSections?.length ?? 0,
    restates: request.restates?.path ?? null,
    restatedRuleTitle: request.restatedRule?.title ?? null,
    proposedRuleTitle: request.proposedRule?.title ?? null,
    addressedAgent: request.addressedAgent ?? null,
    earlierOwnerTurnDigests: (request.untrustedEarlierExchange ?? []).map(
      (message) =>
        `sha256:${createHash("sha256").update(message.untrustedOwnerTurn).digest("hex")}`,
    ),
    earlierTurnDigests: (request.untrustedEarlierTurns ?? []).map(
      (message) => `sha256:${createHash("sha256").update(message.ownerTurn).digest("hex")}`,
    ),
  })}\n`,
);
const plan = existsSync(planPath) ? JSON.parse(readFileSync(planPath, "utf8")) : {};
const entry = plan[digest];
if (entry?.fail === true || (crossCheck && entry?.crossCheck === "fail")) process.exit(3);
// A cross-check that reached the provider and then reported its usage limit, which pauses it.
if (crossCheck && entry?.crossCheck === "quota") {
  console.error("You've hit your usage limit for this period.");
  process.exit(1);
}
const none = {
  disposition: "none",
  speechAct: "other",
  authority: "inferred",
  durability: "unspecified",
  operation: "none",
  scope: { kind: "unspecified", paths: [] },
  title: null,
  statement: null,
  exceptions: [],
  risk: "unknown",
  conflict: "unknown",
  confidence: "low",
  reasonIds: [],
};
// ADR-0561 cross-check: the plan's `crossCheck` verdict, agreeing by default. `later_conflict`
// disagrees only when the request shows a rule the owner stated later. The plan's `comparisons`
// (ADR-0959) are answered as given; without them the answer carries none.
const laterConflict =
  entry?.crossCheck === "later_conflict" && (request.laterRules?.length ?? 0) > 0;
const response = crossCheck
  ? {
      schemaVersion: 1,
      ...(entry?.comparisons === undefined ? {} : { comparisons: entry.comparisons }),
      verdict: entry?.crossCheck === "disagree" || laterConflict ? "disagree" : "agree",
      reasonIds: [laterConflict ? "later_owner_words_conflict" : "fixture_cross_check"],
      laterConflicts: laterConflict
        ? [{ path: request.laterRules[0].path, laterText: "", ruleText: "" }]
        : [],
      statesNoRule: false,
    }
  : (entry?.response ?? {
      schemaVersion: 1,
      captureClass: "none",
      durableInstruction: none,
      decision: null,
      reasonIds: ["fixture_plan_missing"],
    });
answer(response);
