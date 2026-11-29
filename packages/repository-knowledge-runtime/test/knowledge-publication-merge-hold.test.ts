import { expect, it, vi } from "vitest";

import {
  KnowledgePublicationForgeError,
  type KnowledgePublicationForge,
  type KnowledgePublicationMergeGate,
} from "../src/knowledge-publication-forge.js";
import { PublicationFailure } from "../src/knowledge-publication-failure.js";
import { mergeKnowledgePublication } from "../src/knowledge-publication-merge.js";
import type { KnowledgePublicationReleaseHold } from "../src/knowledge-publication-release-hold.js";

function forge(gate: KnowledgePublicationMergeGate) {
  const merge = vi.fn(async () => undefined);
  const value = {
    gate: vi.fn(async () => gate),
    merge,
    viewPullRequest: vi.fn(async () => ({ state: "merged", mergeCommit: "a".repeat(40) })),
  } as unknown as KnowledgePublicationForge;
  return { value, merge };
}

const input = { number: 7, headSha: "b".repeat(40), method: "merge" as const };
const hold = (value: KnowledgePublicationReleaseHold) => vi.fn(async () => value);

it("waits at a release train's gate without asking the forge to merge", async () => {
  const { value, merge } = forge("release_train");
  const releaseHold = hold("clear");
  expect(await mergeKnowledgePublication({ ...input, forge: value, releaseHold })).toEqual({
    status: "waiting",
    kind: "gate",
    reason: "release_train",
  });
  expect(merge).not.toHaveBeenCalled();
  // The forge's own gate answers first, so a closed gate costs no release reads.
  expect(releaseHold).not.toHaveBeenCalled();
});

it.each(["release_in_flight", "release_unreadable"] as const)(
  "holds a merge the forge allows while the release signal reads %s",
  async (reason) => {
    for (const gate of ["ready", "queue"] as const) {
      const { value, merge } = forge(gate);
      expect(
        await mergeKnowledgePublication({ ...input, forge: value, releaseHold: hold(reason) }),
      ).toEqual({ status: "waiting", kind: "gate", reason });
      expect(merge).not.toHaveBeenCalled();
    }
  },
);

it("merges once the gate is ready and no release is in flight", async () => {
  const { value, merge } = forge("ready");
  expect(
    await mergeKnowledgePublication({ ...input, forge: value, releaseHold: hold("clear") }),
  ).toEqual({
    status: "merged",
    mergeCommit: "a".repeat(40),
  });
  expect(merge).toHaveBeenCalledTimes(1);
});

it("fails the merge on an unexpected release read error, without merging", async () => {
  const { value, merge } = forge("ready");
  const releaseHold = vi.fn(async (): Promise<KnowledgePublicationReleaseHold> => {
    throw new TypeError("a defect");
  });
  await expect(
    mergeKnowledgePublication({ ...input, forge: value, releaseHold }),
  ).rejects.toMatchObject({ code: "knowledge_publication_merge_failed", transient: false });
  expect(merge).not.toHaveBeenCalled();
});

it.each([
  ["rate_limited", true],
  ["auth", false],
] as const)(
  "keeps a %s release read as the merge failure's cause with its class",
  async (failureClass, transient) => {
    const { value, merge } = forge("ready");
    const cause = new KnowledgePublicationForgeError("find", 1, failureClass);
    const failure = await mergeKnowledgePublication({
      ...input,
      forge: value,
      releaseHold: async () => {
        throw cause;
      },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PublicationFailure);
    expect(failure).toMatchObject({
      code: "knowledge_publication_merge_failed",
      detail: `gh find exit 1 ${failureClass}`,
      transient,
    });
    expect((failure as PublicationFailure).cause).toBe(cause);
    expect(merge).not.toHaveBeenCalled();
  },
);
