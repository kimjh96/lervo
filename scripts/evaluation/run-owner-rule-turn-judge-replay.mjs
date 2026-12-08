// Replays recorded Claude Code turns through the turn judgment of ADR-0738: the adapter reads each
// turn's messages and tool calls, the CLI builds the evidence, and the judgment and its checks run
// with direct provider calls on the fast tier, as a `Stop` makes them. It never writes the
// knowledge store or the judgment record.
//
//   node scripts/evaluation/run-owner-rule-turn-judge-replay.mjs --since <ISO> --until <ISO> \
//     --output <directory> [--transcript <jsonl>]... [--agents Bora,Eren,...] [--concurrency 4] \
//     [--truth <lang-ex.json>] [--promise --store <checkout>]
//
// Without `--transcript` it reads every `~/.claude/projects/*/*.jsonl` changed since `--since`. A
// turn starts at an owner or agent prompt and is replayed when one of its messages falls in the
// window. The rules are the store's active owner rules, each in full. `--truth` names the audit's
// English messages (`{agent: [[timestamp, session prefix, text]...]}`), and the summary scores the
// language rule against them. Transcripts and quotes stay in `--output`, which should be private;
// the summary holds counts, timestamps, and session prefixes. Build the workspace first.
//
// `--promise` judges each turn against the promise requirement of ADR-0747 alone, with the open
// work records its agent had when the turn's last message was written: the work events of the
// project store at `--store`, opened read-only, up to that time. `--records-at <ISO>` reads the
// events up to that later time instead, as a judgment made after the turn ended reads them.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const { values } = parseArgs({
  options: {
    since: { type: "string" },
    until: { type: "string" },
    output: { type: "string" },
    transcript: { type: "string", multiple: true },
    agents: { type: "string" },
    concurrency: { type: "string" },
    truth: { type: "string" },
    "call-timeout": { type: "string" },
    promise: { type: "boolean" },
    store: { type: "string" },
    "records-at": { type: "string" },
  },
});
if (!values.since || !values.until || !values.output)
  throw new Error("--since, --until, and --output are required.");
if (values.promise && !values.store) throw new Error("--promise needs --store.");

const dist = (path) => import(resolve(repositoryRoot, path));
const runtime = await dist("packages/repository-knowledge-runtime/dist/index.js");
const knowledge = await dist("packages/repository-knowledge/dist/index.js");
const { claudeKnowledge } = await dist("packages/adapter-claude/dist/knowledge-reading.js");
const { createNoCapabilityProviderJsonRunner } = await dist(
  "packages/repository-knowledge-compiler/dist/index.js",
);

const team = new Set(
  (values.agents ?? "Bora,Eren,Haru,Juno,Mira,Noel,Orin,Sena,Yuna").split(",").filter(Boolean),
);
const concurrency = Number(values.concurrency ?? 4);
const callTimeoutMs = Number(values["call-timeout"] ?? 120_000);
const strategy = runtime.noCapabilityJsonInvocationStrategy("claude");

const rules = values.promise
  ? [knowledge.TURN_PROMISE_REQUIREMENT]
  : await runtime.withKnowledgeStoreAt(repositoryRoot, async (storage) =>
      (await runtime.readDeliverableKnowledgeRules(storage, repositoryRoot)).rules
        .filter((rule) => rule.state === "active")
        .map((rule) => ({
          ruleId: rule.ruleId,
          contentHash: rule.contentHash,
          text: knowledge.knowledgeRuleBlock(rule),
        })),
    );

/** The open records an agent had at `time`, read from the work events written up to then. */
const openWorkAt = await (async () => {
  if (!values.promise) return () => [];
  const { openReadOnlyProjectStorage } = await dist("packages/project-storage/dist/index.js");
  const { agentOpenWorkRecords } = await dist(
    "packages/repository-knowledge-runtime/dist/turn-promise-open-work.js",
  );
  const storage = await openReadOnlyProjectStorage(resolve(values.store));
  const agents = new Map(
    JSON.parse(execFileSync("lervo", ["agent", "list", "--json"], { encoding: "utf8" })).agents.map(
      (agent) => [agent.displayName, agent.agentId],
    ),
  );
  return (agent, time) => {
    const agentId = agents.get(agent);
    if (agentId === undefined) throw new Error(`No agent is named ${agent}.`);
    const events = {
      latest: () => storage.events.latest(),
      get: (eventId) => storage.events.get(eventId),
      list: (query) =>
        storage.events
          .list(query)
          .filter((event) => event.occurredAt <= (values["records-at"] ?? time)),
    };
    return (
      agentOpenWorkRecords(
        { events, writableEventSchemaVersion: storage.writableEventSchemaVersion },
        agentId,
        time,
      ) ?? []
    );
  };
})();

function transcripts() {
  if (values.transcript?.length) return values.transcript.map((path) => resolve(path));
  const root = resolve(homedir(), ".claude/projects");
  const since = Date.parse(values.since);
  return readdirSync(root).flatMap((project) => {
    const directory = resolve(root, project);
    if (!statSync(directory).isDirectory()) return [];
    return readdirSync(directory)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => resolve(directory, name))
      .filter((path) => statSync(path).mtimeMs >= since);
  });
}

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/** Whether a line is a prompt that starts a turn: an owner's or another agent's words, not a tool result. */
function startsTurn(record) {
  if (record?.type !== "user" || record.isSidechain || record.isMeta || record.isCompactSummary)
    return false;
  const content = record.message?.content;
  if (typeof content === "string") return true;
  return Array.isArray(content) && !content.some((block) => block?.type === "tool_result");
}

/** The time each text message of a turn was written, in the order the adapter returns them. */
function messageTimes(lines) {
  const order = [];
  const seen = new Set();
  for (const line of lines) {
    const record = parse(line);
    if (record?.type !== "assistant" || record.isSidechain || record.isApiErrorMessage) continue;
    if (record.message?.model === "<synthetic>") continue;
    const blocks = Array.isArray(record.message?.content) ? record.message.content : [];
    if (!blocks.some((block) => block?.type === "text" && block.text?.trim())) continue;
    const id = record.message?.id ?? `${order.length}`;
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(record.timestamp ?? "");
  }
  return order;
}

function turnsOf(path) {
  const lines = readFileSync(path, "utf8").split("\n");
  const agent = /you are (\w+), the [A-Z]/u.exec(lines.join("\n"))?.[1] ?? null;
  if (agent === null || !team.has(agent)) return [];
  const turns = [];
  let current = null;
  for (const line of lines) {
    const record = parse(line);
    if (startsTurn(record)) {
      if (current !== null) turns.push(current);
      current = { lines: [] };
      continue;
    }
    current?.lines.push(line);
  }
  if (current !== null) turns.push(current);
  return turns
    .map((turn, index) => ({ ...turn, index, times: messageTimes(turn.lines) }))
    .filter((turn) => turn.times.some((time) => time >= values.since && time < values.until))
    .map((turn) => ({ ...turn, agent, session: basename(path, ".jsonl"), path }));
}

async function judgeTurn(turn) {
  const calls = [];
  const runners = new Map();
  const ask = async ({ stage, systemPrompt, request }) => {
    let runner = runners.get(systemPrompt);
    if (runner === undefined) {
      runner = createNoCapabilityProviderJsonRunner({
        strategy,
        model: strategy.fastModel,
        systemPrompt,
        timeoutMs: callTimeoutMs,
      });
      runners.set(systemPrompt, runner);
    }
    const started = performance.now();
    try {
      const value = await (await runner).resolve(request);
      calls.push({ stage, ms: Math.round(performance.now() - started), value });
      return { status: "answered", value };
    } catch (error) {
      calls.push({ stage, ms: Math.round(performance.now() - started), error: String(error) });
      return { status: "failed", reason: "call_failed" };
    }
  };
  const evidence = runtime.turnJudgmentEvidence({
    reading: claudeKnowledge,
    transcript: { lines: turn.lines, end: 0, earlierNotRead: false },
    lastMessage: null,
    executionRoot: repositoryRoot,
    openWork: openWorkAt(turn.agent, turn.times.at(-1) ?? values.until),
  });
  const started = performance.now();
  const judgment = await runtime.judgeOwnerRuleTurn({ rules, evidence, ask });
  return {
    session: turn.session,
    agent: turn.agent,
    turn: turn.index,
    times: turn.times,
    messages: evidence.messages,
    openWork: evidence.openWork,
    actions: evidence.actions.length,
    actionsNotShown: evidence.actionsNotShown,
    ms: Math.round(performance.now() - started),
    calls,
    judgment,
  };
}

const outputDirectory = resolve(values.output);
mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
const turns = transcripts().flatMap(turnsOf);
process.stderr.write(
  `${turns.length} turns in ${new Set(turns.map((t) => t.session)).size} sessions\n`,
);
const results = [];
let next = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < turns.length) {
      const turn = turns[next++];
      const result = await judgeTurn(turn);
      results.push(result);
      process.stderr.write(
        `${results.length}/${turns.length} ${turn.agent} ${turn.session.slice(0, 8)} ${result.judgment.status} ${result.ms}ms\n`,
      );
    }
  }),
);
writeFileSync(resolve(outputDirectory, "turns.json"), JSON.stringify(results, null, 1), {
  mode: 0o600,
});

// The summary: per rule, its results, and for the language rule, scored against the audit.
const perRule = new Map(
  rules.map((rule) => [
    rule.ruleId,
    { kept: 0, violated: 0, cleared: 0, not_judgeable: 0, unchecked: 0, confirmed: 0 },
  ]),
);
const confirmed = [];
for (const result of results) {
  if (result.judgment.status !== "judged") continue;
  for (const { ruleId, result: outcome } of result.judgment.rules)
    perRule.get(ruleId)[outcome] += 1;
  for (const violation of result.judgment.violations) {
    perRule.get(violation.ruleId).confirmed += 1;
    confirmed.push({
      ruleId: violation.ruleId,
      agent: result.agent,
      session: result.session.slice(0, 8),
      at: violation.kind === "message" ? (result.times[violation.index] ?? null) : null,
      kind: violation.kind,
      quote: violation.quote,
    });
  }
}
const truth = values.truth
  ? Object.entries(JSON.parse(readFileSync(values.truth, "utf8"))).flatMap(([agent, rows]) =>
      rows
        .filter(([at]) => at >= values.since && at < values.until)
        .map(([at, session, text]) => ({ agent, at, session, text })),
    )
  : [];
const named = new Set(
  confirmed.filter((item) => item.kind === "message").map((item) => `${item.session}@${item.at}`),
);
const caught = truth.filter((item) => named.has(`${item.session}@${item.at}`));
const summary = {
  window: { since: values.since, until: values.until },
  turns: results.length,
  sessions: new Set(results.map((result) => result.session)).size,
  judged: results.filter((result) => result.judgment.status === "judged").length,
  unchecked: results.filter((result) => result.judgment.status !== "judged").length,
  turnMs: (() => {
    const sorted = results.map((result) => result.ms).sort((left, right) => left - right);
    const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
    return { median: at(0.5), p90: at(0.9), max: sorted.at(-1) ?? 0 };
  })(),
  perRule: Object.fromEntries(perRule),
  language:
    truth.length === 0
      ? null
      : {
          audit: truth.length,
          caught: caught.length,
          missed: truth
            .filter((item) => !named.has(`${item.session}@${item.at}`))
            .map(({ agent, at, session }) => ({ agent, at, session })),
          confirmedOutsideAudit: confirmed
            .filter(
              (item) =>
                item.ruleId === "rule_c57d6e8be3fe72776cb83c26" &&
                !truth.some((row) => `${row.session}@${row.at}` === `${item.session}@${item.at}`),
            )
            .map(({ agent, at, session, kind }) => ({ agent, at, session, kind })),
        },
};
writeFileSync(resolve(outputDirectory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, {
  mode: 0o600,
});
writeFileSync(resolve(outputDirectory, "confirmed.json"), JSON.stringify(confirmed, null, 1), {
  mode: 0o600,
});
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
