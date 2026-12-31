import { readFile } from "node:fs/promises";
import { expect } from "vitest";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import type { fixture } from "./fixture.js";

/** Runs turns of one provider call each until convergence is current, keeping each turn's calls. */
export async function turnsToCurrency(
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
