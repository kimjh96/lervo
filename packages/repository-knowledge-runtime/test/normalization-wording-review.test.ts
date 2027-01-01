import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { fixture } from "./fixture.js";
import {
  allEvents,
  casJson,
  providerRequests,
  regenerationFeedback,
  reviewedBatches,
  settleParking,
} from "./convergence-parking-fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;

const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** Each test runs the real worker through several whole turns. */
const WORKER_RUNS = { timeout: 300_000 };

const PATH = "docs/specs/runtime.md";
const ORIGINAL = "Edits made by hand stay.";
const DIFFERENCE = "Who made the edits is left open.";

/**
 * A provider whose rewrites drop "made by hand" while `drops` holds, whose review approves everything,
 * and whose reading of dropped words finds a difference in every passage it is shown.
 */
async function droppingFixture(drops: string, reading = "") {
  const f = await fixture(true);
  fixtures.push(f);
  await writeFile(
    resolve(f.root, PATH),
    `# Runtime\n\nThe runtime works locally without a Hub.\n\n${ORIGINAL}\n`,
  );
  const script = await readFile(f.executable, "utf8");
  await writeFile(
    f.executable,
    script
      .replace(
        "else if(request.task==='canonical_baseline_assessment')",
        `else if(request.task==='normalization_dropped_words')response={passages:data.documents.flatMap(document=>document.passages).map(passage=>({passage:passage.passage,now:null,difference:${JSON.stringify(DIFFERENCE)}}))};
else if(request.task==='canonical_baseline_assessment')`,
      )
      .replace(
        "console.log(JSON.stringify({is_error:false",
        `if(request.envelope)for(const [index,document] of request.envelope.documents.entries())if(${drops})for(const output of response.documents[index].outputs)output.content=output.content.replace('Edits made by hand','Edits');
if(request.task==='normalization_dropped_words'){${reading}}
console.log(JSON.stringify({is_error:false`,
      ),
  );
  return f;
}

const wordingRequests = async (f: Fixture) =>
  (await providerRequests(f)).filter((request) => request.task === "normalization_dropped_words");

/** The reading's part of every review proof, in order. */
async function wordingProofs(f: Fixture) {
  const proofs = [];
  for (const event of allEvents(f.events)) {
    const { stage, state, resultArtifactHash } = event.payload as Record<string, unknown>;
    if (event.type !== "repository.knowledge.stage.recorded") continue;
    if (stage !== "normalization_review" || state !== "current") continue;
    const { receipts } = await casJson<KnowledgeConvergenceInput>(f.artifacts, resultArtifactHash);
    const receipt = receipts.find((item) => item.stage === stage);
    const { proof } = await casJson<{ proof: { wording?: unknown } }>(
      f.artifacts,
      receipt!.artifactHash,
    );
    if (proof.wording !== undefined) proofs.push(proof.wording);
  }
  return proofs;
}

it(
  "writes an approved rewrite again when the reading finds what a dropped word said",
  WORKER_RUNS,
  async () => {
    const f = await droppingFixture("document.independentReviewFeedback===undefined");
    expect(await settleParking(f)).toMatchObject({
      status: "processed",
      convergence: { state: "idle" },
    });
    expect((await wordingRequests(f)).map((request) => request.untrustedSourceData)).toEqual([
      {
        documents: [
          {
            edition: expect.stringContaining("Edits stay."),
            passages: [{ passage: "p1", text: "Edits ⟦made by hand⟧ stay." }],
          },
        ],
      },
    ]);
    expect(await regenerationFeedback(f)).toEqual([
      {
        path: PATH,
        independentReviewFeedback: {
          attempt: 2,
          reasons: [
            `${DIFFERENCE} The rewrite left out the words marked ⟦ ⟧ here: "Edits ⟦made by hand⟧ stay."`,
          ],
        },
      },
    ]);
    expect((await reviewedBatches(f)).filter((paths) => paths.includes(PATH))).toHaveLength(2);
    expect(await readFile(resolve(f.root, PATH), "utf8")).toContain(ORIGINAL);
    expect(await wordingProofs(f)).toEqual([
      { passages: 1, differences: 1, lastGenerations: [], usage: expect.any(Object) },
      { passages: 0, differences: 0, lastGenerations: [], usage: null },
    ]);
  },
);

it(
  "leaves the last rewrite to the review, so the reading alone parks no document",
  WORKER_RUNS,
  async () => {
    const f = await droppingFixture("true");
    expect(await settleParking(f)).toMatchObject({
      status: "processed",
      convergence: { state: "idle" },
    });
    expect(await wordingRequests(f)).toHaveLength(2);
    expect((await reviewedBatches(f)).filter((paths) => paths.includes(PATH))).toHaveLength(3);
    expect((await wordingProofs(f)).at(-1)).toEqual({
      passages: 0,
      differences: 0,
      lastGenerations: [PATH],
      usage: null,
    });
    expect(await readFile(resolve(f.root, PATH), "utf8")).toContain("Edits stay.");
  },
);

it(
  "asks once more when the answer leaves a passage out, and approves nothing without an answer",
  WORKER_RUNS,
  async () => {
    const f = await droppingFixture("true", "response.passages=[];");
    await settleParking(f, 6);
    expect((await wordingRequests(f)).length).toBeGreaterThanOrEqual(2);
    expect(await wordingProofs(f)).toEqual([]);
    expect(await readFile(resolve(f.root, PATH), "utf8")).toContain(ORIGINAL);
  },
);
