import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { fixture } from "./fixture.js";
import { turnsToCurrency } from "./maintenance-quantum-turns.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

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
