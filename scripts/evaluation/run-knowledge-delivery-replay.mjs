// Replays recorded Claude Code sessions through knowledge delivery (rule lifecycle, "Deriving
// scope"; delivery, "Before an action") and counts, per rule, how often it came in full, as a title
// line, or only as an ID. It never writes the knowledge store.
//
//   node scripts/evaluation/run-knowledge-delivery-replay.mjs --transcript <jsonl>... \
//     [--dist-root <checkout>] [--scopes <decisions.json>] [--focus <rule-id>]... [--path-prefix <dir/>]
//     [--max-repeats <n>]
//   node scripts/evaluation/run-knowledge-delivery-replay.mjs --derive --provider <claude|codex> \
//     --output <decisions.json>
//
// The rules are the store's current rules and profiles. `--dist-root` loads delivery from another
// built checkout, such as one at the base branch, for the baseline. `--derive` runs the resident's
// scope derivation on each rule in force, with direct provider calls, and writes the decisions;
// `--scopes` replays with them. Transcripts stay on this host: the output holds counts and IDs
// only. Build the workspace first (`pnpm build`).
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const { values } = parseArgs({
  options: {
    transcript: { type: "string", multiple: true },
    "dist-root": { type: "string" },
    scopes: { type: "string" },
    focus: { type: "string", multiple: true },
    "path-prefix": { type: "string" },
    "max-repeats": { type: "string" },
    derive: { type: "boolean" },
    provider: { type: "string" },
    output: { type: "string" },
  },
});

const distRoot = resolve(values["dist-root"] ?? repositoryRoot);
const runtime = await import(
  resolve(repositoryRoot, "packages/repository-knowledge-runtime/dist/index.js")
);
const knowledge = await import(resolve(distRoot, "packages/repository-knowledge/dist/index.js"));
const claude = await import(resolve(distRoot, "packages/adapter-claude/dist/knowledge-reading.js"));

const rules = await runtime.withKnowledgeStoreAt(repositoryRoot, async (storage) =>
  (await runtime.readDeliverableKnowledgeRules(storage, repositoryRoot)).rules.filter(
    (rule) => rule.state === "active",
  ),
);

if (values.derive) {
  const provider = values.provider;
  if (provider !== "claude" && provider !== "codex")
    throw new Error("--derive needs --provider claude or codex.");
  if (values.output === undefined) throw new Error("--derive needs --output <decisions.json>.");
  const { createNoCapabilityProviderJsonRunner } = await import(
    resolve(repositoryRoot, "packages/repository-knowledge-compiler/dist/index.js")
  );
  const { noCapabilityJsonInvocationStrategy } = await import(
    resolve(
      repositoryRoot,
      "packages/repository-knowledge-runtime/dist/no-capability-json-strategy.js",
    )
  );
  const repository = await runtime.readKnowledgeRuleScopeRepository(repositoryRoot);
  const ask = async ({ systemPrompt, request }) => {
    try {
      const runner = await createNoCapabilityProviderJsonRunner({
        strategy: noCapabilityJsonInvocationStrategy(provider),
        systemPrompt,
        timeoutMs: 180_000,
      });
      return { status: "answered", value: await runner.resolve(request) };
    } catch (error) {
      process.stderr.write(`call failed: ${error instanceof Error ? error.message : error}\n`);
      return { status: "failed" };
    }
  };
  const decisions = {};
  for (const rule of rules) {
    if (rule.scopeStated === true) continue;
    const step = await runtime.deriveKnowledgeRuleScope({ rule, repository, ask });
    decisions[rule.ruleId] =
      step.status === "decided" ? step.outcome.decision : { outcome: step.status };
    process.stderr.write(`${rule.ruleId} ${decisions[rule.ruleId].outcome}\n`);
  }
  writeFileSync(
    values.output,
    `${JSON.stringify({ head: repository.head, decisions }, null, 2)}\n`,
  );
  process.exit(0);
}

const decisions =
  values.scopes === undefined ? {} : JSON.parse(readFileSync(values.scopes, "utf8")).decisions;
const replayed = rules.map((rule) => {
  const decision = decisions[rule.ruleId];
  return decision?.outcome === "derived"
    ? { ...rule, scope: decision.scope, documents: decision.documents }
    : rule;
});
const focus = new Set(values.focus ?? []);
const prefix = values["path-prefix"] ?? null;
const header = `Lervo knowledge v0 (sha256:${"0".repeat(64)}).`;

function emptyCounts() {
  return { full: 0, title: 0, id: 0 };
}
const total = {
  sessions: 0,
  toolCalls: 0,
  prefixWrites: 0,
  perRule: {},
  atPrefixWrites: {},
  /** Writes under the prefix made while the rule's full text was in context, per rule. */
  coveredWrites: {},
  /** Calls the agent repeats because the hook denied them, and those that write under the prefix. */
  repeatedCalls: 0,
  repeatedPrefixWrites: 0,
  /** Calls still denied after the last repeat: they never ran, so no write of them is covered. */
  neverRun: 0,
  neverRunPrefixWrites: 0,
};
/**
 * A call denied this many times in a row is counted in `neverRun`; the selection ends sooner, since
 * each denial brings at least one more whole rule.
 */
const MAXIMUM_REPEATS = Number(values["max-repeats"] ?? 10);
if (!(Number.isInteger(MAXIMUM_REPEATS) && MAXIMUM_REPEATS >= 1))
  throw new Error("--max-repeats needs a whole number of at least 1.");
const count = (table, ruleId, kind) => {
  table[ruleId] ??= emptyCounts();
  table[ruleId][kind] += 1;
};
/** Calls from the first call that touched the prefix to the focus rule's full text, per session. */
const latency = [];

for (const path of values.transcript ?? []) {
  total.sessions += 1;
  let session = knowledge.EMPTY_KNOWLEDGE_DELIVERY_SESSION;
  let calls = 0;
  let firstTouch = null;
  let firstWrite = null;
  const firstFull = new Map();
  // Rules whose full text the model holds: delivered since the session's context last reset.
  let held = new Set();
  // A denied call is repeated by the agent, as the hook asks, until it runs: since ADR-0729 a
  // write or action is denied again while a rule it selects is undelivered. A deny's reason
  // reaches the model before the repeat; context reaches it only after the call that ran.
  const deliver = (trigger, atPrefixWrite) => {
    for (let attempt = 0; ; attempt += 1) {
      const selection = knowledge.selectKnowledgeDelivery({
        header,
        rules: replayed,
        trigger,
        actor: { role: null, phase: null },
        session,
        characterLimit:
          trigger.kind === "session_start"
            ? knowledge.KNOWLEDGE_SESSION_START_CHARACTERS
            : knowledge.KNOWLEDGE_ACTION_CHARACTERS,
      });
      session = selection.session;
      const runs = selection.decision !== "deny";
      if (atPrefixWrite && runs)
        for (const ruleId of focus)
          if (held.has(ruleId))
            total.coveredWrites[ruleId] = (total.coveredWrites[ruleId] ?? 0) + 1;
      for (const ruleId of selection.loadedRuleIds) held.add(ruleId);
      const kinds = [
        ["full", selection.loadedRuleIds],
        ["title", selection.titleRuleIds],
        ["id", selection.omittedRules.map((rule) => rule.itemId)],
      ];
      for (const [kind, ruleIds] of kinds)
        for (const ruleId of ruleIds) {
          count(total.perRule, ruleId, kind);
          if (atPrefixWrite) count(total.atPrefixWrites, ruleId, kind);
          if (kind === "full" && !firstFull.has(ruleId)) firstFull.set(ruleId, calls);
        }
      if (runs) return;
      if (attempt + 1 >= MAXIMUM_REPEATS) {
        total.neverRun += 1;
        if (atPrefixWrite) total.neverRunPrefixWrites += 1;
        return;
      }
      total.repeatedCalls += 1;
      if (atPrefixWrite) total.repeatedPrefixWrites += 1;
    }
  };
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line === "") continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    // Claude Code's start, clear, and compaction empty what the model holds.
    if (/^SessionStart:(startup|clear|compact)$/u.test(record.attachment?.hookName ?? "")) {
      session = knowledge.EMPTY_KNOWLEDGE_DELIVERY_SESSION;
      held = new Set();
      deliver({ kind: "session_start" }, false);
    }
    if (
      record.type !== "assistant" ||
      record.isSidechain ||
      !Array.isArray(record.message?.content)
    )
      continue;
    for (const part of record.message.content) {
      if (part.type !== "tool_use") continue;
      calls += 1;
      total.toolCalls += 1;
      for (const call of claude.claudeKnowledgeToolCalls(part.name, part.input, record.cwd)) {
        if (call.kind !== "read" && call.kind !== "write") {
          deliver(call, false);
          continue;
        }
        const directory = part.name === "Grep" || part.name === "Glob";
        const paths = call.paths.flatMap((absolute) => {
          const within = relative(record.cwd, absolute);
          if (within.startsWith("..") || isAbsolute(within)) return [];
          return [within === "" ? "./" : directory ? `${within}/` : within];
        });
        const touches = prefix !== null && paths.some((within) => within.startsWith(prefix));
        if (touches && firstTouch === null) firstTouch = calls;
        const atPrefixWrite = touches && call.kind === "write";
        if (atPrefixWrite) total.prefixWrites += 1;
        if (atPrefixWrite && firstWrite === null) firstWrite = calls;
        deliver({ kind: call.kind, paths }, atPrefixWrite);
      }
    }
  }
  for (const ruleId of focus)
    latency.push({
      ruleId,
      firstPrefixCall: firstTouch,
      firstPrefixWrite: firstWrite,
      firstFullCall: firstFull.get(ruleId) ?? null,
    });
}

const sum = (table) =>
  Object.values(table).reduce(
    (all, counts) => ({
      full: all.full + counts.full,
      title: all.title + counts.title,
      id: all.id + counts.id,
    }),
    emptyCounts(),
  );
process.stdout.write(
  `${JSON.stringify(
    {
      distRoot: relative(repositoryRoot, distRoot) || ".",
      scopes: values.scopes === undefined ? "store" : "derived",
      sessions: total.sessions,
      toolCalls: total.toolCalls,
      prefixWrites: total.prefixWrites,
      repeatedCalls: total.repeatedCalls,
      repeatedPrefixWrites: total.repeatedPrefixWrites,
      neverRun: total.neverRun,
      neverRunPrefixWrites: total.neverRunPrefixWrites,
      allRules: sum(total.perRule),
      focus: [...focus].map((ruleId) => ({
        ruleId,
        all: total.perRule[ruleId] ?? emptyCounts(),
        atPrefixWrites: total.atPrefixWrites[ruleId] ?? emptyCounts(),
        coveredWrites: total.coveredWrites[ruleId] ?? 0,
        latency: latency.filter((entry) => entry.ruleId === ruleId),
        // Sessions that wrote under the prefix, and those whose first such write came after, or
        // with, the rule's full text: what an agent needed before its first edit there.
        sessionsWriting: latency.filter(
          (entry) => entry.ruleId === ruleId && entry.firstPrefixWrite !== null,
        ).length,
        fullByFirstWrite: latency.filter(
          (entry) =>
            entry.ruleId === ruleId &&
            entry.firstPrefixWrite !== null &&
            entry.firstFullCall !== null &&
            entry.firstFullCall <= entry.firstPrefixWrite,
        ).length,
      })),
    },
    null,
    2,
  )}\n`,
);
