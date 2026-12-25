import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";
import { settledCanonicalDispositions } from "../src/canonical-disposition-ledger.js";

const target = "runtime.md";
const other = "limits.md";
const original = "# Runtime\n";
const first = "# Runtime\n\nAt most two calls run.\n";
const second = "# Runtime\n\nAt most two calls run.\n\nEach call has a deadline.\n";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-draft-undo-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const stored = new Map<string, Uint8Array>();
const store = (value: unknown) => {
  const body = Buffer.from(canonicalJson(value));
  stored.set(`lervo-cas://sha256/${sha256(body).slice(7)}`, body);
  return sha256(body);
};
const artifacts = { get: async (uri: string) => stored.get(uri)! } as unknown as ArtifactStore;

interface Draft {
  path: string;
  before: string | null;
  content: string;
}

/**
 * An approved batch in which `source` is a candidate, `other.ts` needs nothing, and `drafts` are
 * written, or none of them when the batch is parked.
 */
function integrationOf(source: string, written: readonly Draft[], parked = false) {
  const sources = [source, "other.ts"].map((path) => ({ path, contentHash: sha256(path) }));
  const assessment = {
    decisions: sources.map((item, index) => ({
      ...item,
      disposition: index === 0 ? "candidate" : "no_change",
      canonicalReferences: [],
    })),
    drafts: written.map(({ path, before, content }) => ({
      path,
      beforeHash: before === null ? null : sha256(before),
      content,
    })),
  };
  const assessmentHash = sha256(canonicalJson(assessment));
  return {
    type: "repository.knowledge.stage.recorded",
    payload: {
      stage: "canonical_integration",
      state: "current",
      obligationId: "obligation",
      inputArtifactHash: store({
        obligationId: "obligation",
        baseline: { projectId: "project", policyHash: "policy" },
        stageData: {
          canonicalBatch: { sources, assessment, generatorAgentId: "generator" },
          canonicalApproval: {
            decision: "approve",
            assessmentHash,
            sourceHashes: sources.map((item) => item.contentHash),
            draftHashes: written.map((draft) => sha256(draft.content)),
            reviewerAgentId: "reviewer",
            policyHash: "policy",
          },
        },
      }),
      resultArtifactHash: store({
        stageData: parked ? { canonicalTargetParked: assessmentHash } : {},
      }),
    },
  };
}
const integration = (source: string, before: string | null, content: string) =>
  integrationOf(source, [{ path: target, before, content }]);
const settledBaseline = (terminalState: string) => ({
  type: "repository.knowledge.convergence.recorded",
  payload: { terminalState },
});
const verified = settledBaseline("current");

/** The settled paths of `sources` once `records` are in the history and `live` is on disk. */
async function settled(records: object[], live: string | null, sources: string[]) {
  if (live !== null) await writeFile(join(root, target), live);
  const history = records.map((record, index) => ({
    ...record,
    seq: index + 1,
    eventId: `event-${index + 1}`,
    projectId: "project",
  }));
  const events = {
    list: ({ afterSeq }: { afterSeq: number }) => history.filter((event) => event.seq > afterSeq),
  } as unknown as OutboxStore;
  const settlements = await settledCanonicalDispositions({
    repositoryRoot: root,
    events,
    artifacts,
    projectId: "project",
    policyHash: "policy",
    sources: sources.map((path) => ({ path, contentHash: sha256(path) })),
  });
  return settlements.map((item) => item.path);
}

it("returns a candidate to assessment once its document is back before the draft (ADR-0967)", async () => {
  const records = [integration("a.ts", original, first)];
  expect(await settled(records, first, ["a.ts", "other.ts"])).toEqual(["a.ts", "other.ts"]);
  expect(await settled(records, original, ["a.ts", "other.ts"])).toEqual(["other.ts"]);
});

it("returns the candidate of a created document that is gone", async () => {
  expect(await settled([integration("a.ts", null, first)], null, ["a.ts"])).toEqual([]);
});

it("keeps a candidate settled when its document moved on from the draft", async () => {
  const records = [integration("a.ts", original, first)];
  expect(await settled(records, "# Runtime rules\n\nAt most two.\n", ["a.ts"])).toEqual(["a.ts"]);
});

it("undoes exactly the drafts that the current bytes come before", async () => {
  const records = [integration("a.ts", original, first), integration("b.ts", first, second)];
  expect(await settled(records, second, ["a.ts", "b.ts"])).toEqual(["a.ts", "b.ts"]);
  expect(await settled(records, first, ["a.ts", "b.ts"])).toEqual(["a.ts"]);
  expect(await settled(records, original, ["a.ts", "b.ts"])).toEqual([]);
  // A later draft that wrote the older bytes again is reviewed output, not an undo.
  const returned = [integration("a.ts", original, first), integration("b.ts", first, original)];
  expect(await settled(returned, original, ["a.ts", "b.ts"])).toEqual(["a.ts", "b.ts"]);
});

it("leaves an owner's revert alone after a baseline settled current", async () => {
  const done = [integration("a.ts", original, first), verified];
  expect(await settled(done, original, ["a.ts"])).toEqual(["a.ts"]);
  const again = [...done, integration("b.ts", original, second)];
  expect(await settled(again, original, ["a.ts", "b.ts"])).toEqual(["a.ts"]);
});

it("still returns the candidate after a baseline that ended without settling current", async () => {
  const ended = [integration("a.ts", original, first), settledBaseline("superseded")];
  expect(await settled(ended, original, ["a.ts"])).toEqual([]);
});

it("returns a candidate when only one of its documents is back before the draft", async () => {
  const limits = { path: other, before: null, content: "# Limits\n" };
  const records = [
    integrationOf("a.ts", [{ path: target, before: original, content: first }, limits]),
  ];
  await writeFile(join(root, other), limits.content);
  expect(await settled(records, first, ["a.ts"])).toEqual(["a.ts"]);
  expect(await settled(records, original, ["a.ts"])).toEqual([]);
});

it("keeps a candidate settled when its created document cannot be read", async () => {
  // A folder stands at the document's path. That is not the absence the draft started from.
  await mkdir(join(root, target));
  expect(await settled([integration("a.ts", null, first)], null, ["a.ts"])).toEqual(["a.ts"]);
});

it("does not count the drafts of a parked batch, which were never written", async () => {
  const back = { path: target, before: first, content: original };
  const records = [integration("a.ts", original, first), integrationOf("b.ts", [back], true)];
  expect(await settled(records, original, ["a.ts", "b.ts"])).toEqual([]);
});
