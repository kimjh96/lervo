import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { fixture } from "./fixture.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
/** The crash worker's pass bound: a loaded runner may end one or two passes early. */
const CRASH_WORKER_PASSES = 4;
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it(
  "retains owned uncertainty after process death between canonical file apply and evidence append",
  { timeout: 240_000 },
  async () => {
    const f = await fixture(true, true);
    fixtures.push(f);
    await writeFile(
      resolve(f.root, "src/runtime.ts"),
      "export const maximumBackgroundCalls = 2; // observed runtime limit\n",
    );
    const sources = resolve(
      import.meta.dirname,
      "../../event-store-sqlite/test/support/register-workspace-source.mjs",
    );
    const child = resolve(f.directory, "crash-worker.mjs");
    await writeFile(
      child,
      `
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { FileSystemCas } from "@lervo/cas";
import { loadProjectManifest, resolveProjectPaths } from "@lervo/project";
import { knowledgeStoreViewOf } from "@lervo/repository-knowledge";
import { runAutonomousKnowledgeWorker } from "@lervo/repository-knowledge-runtime";
const root = ${JSON.stringify(f.root)};
const writableEventSchemaVersion = ${f.storage.writableEventSchemaVersion};
const manifest = await loadProjectManifest(root);
const paths = resolveProjectPaths(root);
// What runs in a view is recorded in its checkout, where the restarted worker reads it.
const history = resolveProjectPaths((await knowledgeStoreViewOf(root)).checkoutRoot);
const events = await SQLiteEventStore.open({path: history.eventDatabase, projectId: manifest.projectId, writableEventSchemaVersion});
const artifacts = await FileSystemCas.open(history.cas);
const append = events.append.bind(events);
const appended = [];
events.append = (event) => {
  appended.push(event.type + " " + JSON.stringify(event.payload).slice(0, 400));
  if (event.type === "knowledge.materialization.applied" && event.payload.operation === "canonicalize") process.kill(process.pid, "SIGKILL");
  return append(event);
};
const storage = {manifest, paths, events, artifacts, writableEventSchemaVersion, close: async () => events.close()};
// A pass may end before the boundary as the resident's passes do: it yields its spent time
// quantum, or a provider identity check that did not finish parks the stage until the next pass
// readmits the provider (pli_58ca2e61). The child runs the next pass, as the resident would.
const passes = [];
for (let pass = 0; pass < ${CRASH_WORKER_PASSES}; pass += 1) {
  const result = await runAutonomousKnowledgeWorker({storage, workerId: "crashed", provider: "claude", executable: ${JSON.stringify(f.executable)}, admissionDirectory: ${JSON.stringify(f.admissionDirectory)}});
  passes.push(result);
  const convergence = result.convergence ?? {};
  const resumable = convergence.state === "queued" || (convergence.state === "waiting_authority" && convergence.reason === "provider_not_admitted");
  if (!resumable) break;
}
// No pass reached the boundary: name what each returned and the stages they recorded.
throw new Error("The intended crash boundary was not reached: " + JSON.stringify({passes, appended: appended.slice(-8)}, null, 1));
`,
    );
    const before = f.events.list({ limit: 1000 }).length;
    const crashed = await promisify(execFile)(
      process.execPath,
      // The child loads workspace sources the way the vitest aliases do, so no build is needed.
      ["--import", sources, child],
      { timeout: 200_000 },
    ).then(
      () => ({ signal: null, stderr: "The crash worker exited without an error." }),
      (error: { signal?: NodeJS.Signals | null; stderr?: string }) => error,
    );
    // A child that misses the boundary exits on its own; its stderr says why.
    expect(crashed.signal, crashed.stderr).toBe("SIGKILL");
    expect(await readFile(resolve(f.root, "docs/specs/runtime.md"), "utf8")).toContain(
      "limited to two",
    );
    // The worker that takes over reads what the dead one recorded.
    expect(f.events.list({ limit: 1000 }).length).toBeGreaterThan(before);
    const calls = (await readFile(f.log, "utf8")).trim().split("\n").length;
    expect(calls).toBeGreaterThan(0);
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "restarted",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
    });
    expect(result).toMatchObject({
      status: "processed",
      convergence: {
        state: "recovery_required",
        reason: "knowledge_recovery_required",
        debtCounts: null,
        lastVerifiedCurrency: null,
      },
    });
    expect((await readFile(f.log, "utf8")).trim().split("\n")).toHaveLength(calls);
    expect(
      f.events
        .list({ limit: 1000 })
        .some(
          (event) =>
            event.type === "knowledge.materialization.applied" &&
            event.payload.operation === "canonicalize",
        ),
    ).toBe(false);
    expect(
      f.events
        .list({ limit: 1000 })
        .some(
          (event) =>
            event.type === "repository.knowledge.convergence.recorded" &&
            event.payload.terminalState === "current",
        ),
    ).toBe(false);
  },
);
