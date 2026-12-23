import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

it(
  "yields after one provider call and resumes cached generation through independent review to currency",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const calls = async () =>
      (await readFile(f.log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
    let result;
    for (let turn = 0; turn < 32; turn++) {
      const before = (await calls()).length;
      result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: `quantum-${turn}`,
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        maximumProviderCallsPerTurn: 1,
      });
      expect((await calls()).length - before).toBeLessThanOrEqual(1);
      if (
        result.status === "processed" &&
        result.convergence.state === "idle" &&
        result.convergence.lastVerifiedCurrency !== null
      )
        break;
    }
    expect(result).toMatchObject({
      status: "processed",
      convergence: { state: "idle", outstanding: 0, lastVerifiedCurrency: expect.any(Object) },
    });
    const requests = (await calls()).map((line) => JSON.parse(line).request);
    const normalizations = requests.filter((request) => request.envelope);
    expect(new Set(normalizations.map((request) => JSON.stringify(request.envelope))).size).toBe(
      normalizations.length,
    );
    expect(requests.some((request) => request.task === "independent_normalization_review")).toBe(
      true,
    );
  },
);

it(
  "leaves convergence queued instead of waiting on capacity when earlier work spent the turn's call (ADR-0752)",
  { timeout: 60_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "spent",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      maximumProviderCallsPerTurn: 0,
    });
    expect(result).toMatchObject({ status: "processed", convergence: { state: "queued" } });
    const stages = (await f.storage.events.list({ limit: 1_000 })).filter(
      (event) => event.type === "repository.knowledge.stage.recorded",
    );
    expect(stages.map((event) => event.payload)).not.toContainEqual(
      expect.objectContaining({ failureCode: "knowledge_capacity_unavailable" }),
    );
  },
);

it.each([
  ["assessment", "canonical_baseline_assessment"],
  ["normalization review", "independent_normalization_review"],
] as const)(
  "retries a rejected %s answer in the same turn instead of waiting on capacity (ADR-0752)",
  { timeout: 180_000 },
  async (_stage, task) => {
    const f = await fixture(true, false, false, task === "canonical_baseline_assessment" ? 1 : 0);
    fixtures.push(f);
    if (task === "canonical_baseline_assessment") {
      // ADR-0871: a document only waiting for normalization is not assessed, so a changed one is.
      const specification = resolve(f.root, "docs/specs/runtime.md");
      await writeFile(
        specification,
        `${await readFile(specification, "utf8")}\nThe runtime keeps background work bounded.\n`,
      );
    }
    if (task === "independent_normalization_review") {
      // The first review names a document that is not in the candidate, so its contract rejects it.
      const reply = "console.log(JSON.stringify({is_error:false,result:";
      const source = await readFile(f.executable, "utf8");
      await writeFile(
        f.executable,
        source.replace(
          reply,
          `if(request.task==='${task}'&&readFileSync(${JSON.stringify(f.log)},'utf8').trim().split('\\n').filter(line=>JSON.parse(line).request.task==='${task}').length===1)response.decisions[0].sourcePath='docs/wrong-source.md';\n${reply}`,
        ),
      );
    }
    const tasks = async () =>
      (await readFile(f.log, "utf8").catch(() => ""))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).request.task as string | undefined);
    const turns: (string | undefined)[][] = [];
    let result;
    for (let turn = 0; turn < 32; turn++) {
      const before = (await tasks()).length;
      result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: `retry-${turn}`,
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        maximumProviderCallsPerTurn: 1,
      });
      turns.push((await tasks()).slice(before));
      if (
        result.status === "processed" &&
        result.convergence.state === "idle" &&
        result.convergence.lastVerifiedCurrency !== null
      )
        break;
    }
    expect(result).toMatchObject({ status: "processed", convergence: { state: "idle" } });
    // The rejected answer and its retry share one turn; the retry is outside the turn's call.
    expect(
      turns.filter((calls) => calls.filter((called) => called === task).length === 2),
    ).toHaveLength(1);
    expect(turns.flat().filter((called) => called === task)).toHaveLength(2);
    const failures = (await f.storage.events.list({ limit: 1_000 }))
      .filter((event) => event.type === "repository.knowledge.stage.recorded")
      .map((event) => (event.payload as { failureCode: string | null }).failureCode);
    expect(failures).not.toContain("knowledge_capacity_unavailable");
    expect(failures).not.toContain("knowledge_turn_quantum_spent");
  },
);

/** Runs turns of one provider call each until convergence is current, keeping each turn's calls. */
async function turnsToCurrency(
  f: Awaited<ReturnType<typeof fixture>>,
  workerId: string,
  beforeTurn: (turn: number) => Promise<void> = async () => {},
) {
  const requests = async () =>
    (await readFile(f.log, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line).request as { task?: string; envelope?: { documents: unknown[] } },
      );
  const turns: { normalizations: number[]; calls: number }[] = [];
  let result;
  for (let turn = 0; turn < 32; turn++) {
    await beforeTurn(turn);
    const before = (await requests()).length;
    result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: `${workerId}-${turn}`,
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      maximumProviderCallsPerTurn: 1,
    });
    const called = (await requests()).slice(before);
    turns.push({
      normalizations: called.flatMap((request) =>
        request.envelope === undefined ? [] : [request.envelope.documents.length],
      ),
      calls: called.length,
    });
    if (
      result.status === "processed" &&
      result.convergence.state === "idle" &&
      result.convergence.lastVerifiedCurrency !== null
    )
      break;
  }
  expect(result).toMatchObject({ status: "processed", convergence: { state: "idle" } });
  const failures = (await f.storage.events.list({ limit: 1_000 }))
    .filter((event) => event.type === "repository.knowledge.stage.recorded")
    .map((event) => event.payload as { stage: string; failureCode: string | null });
  return { turns, failures };
}

it(
  "splits a rejected normalization shard in the same turn instead of spending the next turns on it (ADR-0752)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    // One shard holds both documents; its answer omits the second, so the contract rejects it.
    await writeFile(resolve(f.root, "docs/specs/a.md"), "# A\n\nKeep this local contract.\n");
    const reply = "console.log(JSON.stringify({is_error:false,result:";
    const source = await readFile(f.executable, "utf8");
    await writeFile(
      f.executable,
      source.replace(
        reply,
        `if(request.envelope&&request.envelope.documents.length===2)response.documents.pop();\n${reply}`,
      ),
    );
    const { turns, failures } = await turnsToCurrency(f, "split");
    // The rejected shard and both single-document retries share one turn.
    expect(turns.filter((turn) => turn.normalizations.length > 0)).toEqual([
      { normalizations: [2, 1, 1], calls: 3 },
    ]);
    const codes = failures.map((failure) => failure.failureCode);
    expect(codes).not.toContain("knowledge_turn_quantum_spent");
    expect(codes).not.toContain("normalization_budget_exceeded");
    expect(codes).not.toContain("knowledge_capacity_unavailable");
  },
);

it(
  "splits a shard whose provider call failed through the generation wrapper (ADR-0752)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    // The provider fails a two-document call; the failure passes the wrapper after admission.
    await writeFile(resolve(f.root, "docs/specs/a.md"), "# A\n\nKeep this local contract.\n");
    const reply = "console.log(JSON.stringify({is_error:false,result:";
    const source = await readFile(f.executable, "utf8");
    await writeFile(
      f.executable,
      source.replace(
        reply,
        `if(request.envelope&&request.envelope.documents.length===2){console.log(JSON.stringify({is_error:true,result:'fixture provider failure'}));process.exit(1);}\n${reply}`,
      ),
    );
    const { turns } = await turnsToCurrency(f, "failed");
    // The failed call reached the provider, so its one-document retries share its turn.
    expect(turns.filter((turn) => turn.normalizations.length > 0)).toEqual([
      { normalizations: [2, 1, 1], calls: 3 },
    ]);
  },
);

it(
  "keeps a shard that starts with one document inside the turn's call (ADR-0752)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    // At most two documents share a shard, so the third document's shard starts with one.
    await writeFile(resolve(f.root, "docs/specs/a.md"), "# A\n\nKeep this local contract.\n");
    await writeFile(resolve(f.root, "docs/specs/b.md"), "# B\n\nKeep this local contract.\n");
    const { turns, failures } = await turnsToCurrency(f, "single");
    expect(turns.every((turn) => turn.calls <= 1)).toBe(true);
    expect(
      turns.flatMap((turn) => (turn.normalizations.length > 0 ? [turn.normalizations] : [])),
    ).toEqual([[2], [1]]);
    expect(failures).toContainEqual(
      expect.objectContaining({
        stage: "normalization_generation",
        failureCode: "knowledge_turn_quantum_spent",
      }),
    );
  },
);

it(
  "leaves a second shard for the next turn instead of splitting it past the turn's call (ADR-0752)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    // Four documents fill two shards; the turn's one call answers the first.
    for (const name of ["a", "b", "c"])
      await writeFile(resolve(f.root, `docs/specs/${name}.md`), `# ${name}\n\nKeep this.\n`);
    const { turns, failures } = await turnsToCurrency(f, "refused");
    expect(turns.every((turn) => turn.calls <= 1)).toBe(true);
    expect(
      turns.flatMap((turn) => (turn.normalizations.length > 0 ? [turn.normalizations] : [])),
    ).toEqual([[2], [2]]);
    expect(failures).toContainEqual(
      expect.objectContaining({
        stage: "normalization_generation",
        failureCode: "knowledge_turn_quantum_spent",
      }),
    );
  },
);

it(
  "asks each document once while the login shell alternates between two PATHs (ADR-0918)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await writeFile(resolve(f.root, "docs/specs/a.md"), "# A\n\nKeep this local contract.\n");
    await writeFile(resolve(f.root, "docs/specs/b.md"), "# B\n\nKeep this local contract.\n");
    // The host detection cache holds what the last login shell lookup reported.
    const detected = resolve(f.admissionDirectory, "provider-clis/current.json");
    let login: string | undefined;
    const paths = new Set<string>();
    const { turns } = await turnsToCurrency(f, "paths", async (turn) => {
      const cache = JSON.parse(await readFile(detected, "utf8").catch(() => "null"));
      if (cache === null) return;
      login ??= cache.environment.PATH as string;
      cache.environment.PATH = turn % 2 === 0 ? login : `${login}:/usr/sbin`;
      paths.add(cache.environment.PATH);
      await writeFile(detected, JSON.stringify(cache), { mode: 0o600 });
    });
    expect(paths.size).toBe(2);
    expect(
      turns.flatMap((turn) => (turn.normalizations.length > 0 ? [turn.normalizations] : [])),
    ).toEqual([[2], [1]]);
  },
);
