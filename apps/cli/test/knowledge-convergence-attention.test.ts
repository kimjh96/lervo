import { expect, it } from "vitest";

import { knowledgeConvergenceAttentionItems } from "../src/knowledge-convergence-attention.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { attributeOperatingAttention } from "../src/operating-attention-ownership.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";

const verdict = (role: "owner" | "unverifiable" | "contended") => ({
  role,
  reason:
    role === "owner"
      ? ("lease_renewed" as const)
      : role === "contended"
        ? ("convergence_owner_contended" as const)
        : ("convergence_owner_unverifiable" as const),
  mode: "hub" as const,
  hostHash: `sha256:${"1".repeat(64)}`,
  hostLabel: "mac",
  holder: { hostHash: `sha256:${"2".repeat(64)}`, label: "wsl", generation: 3, expiresAt: null },
  validUntil: null,
  wakeAt: null,
  grantedAt: null,
  yieldUntil: null,
  observedAt: "2026-10-05T00:00:00.000Z",
});

it("projects one ownership item, and nothing for a healthy owner", () => {
  expect(
    knowledgeConvergenceAttentionItems({
      owner: { schemaVersion: 1, recordedHolderKey: null, verdict: verdict("owner") },
    }),
  ).toEqual([]);
  const items = knowledgeConvergenceAttentionItems({
    owner: { schemaVersion: 1, recordedHolderKey: null, verdict: verdict("contended") },
  });
  expect(items).toMatchObject([
    { kind: "knowledge_convergence_owner", role: "contended", state: "lervo_debt" },
  ]);
  // ADR-0708: knowledge publication is retired, so no item names it.
  expect(items).toHaveLength(1);
});

it("asks the owner to remove a hand-written owner file that names the retired Hub (ADR-0694)", () => {
  const retired = {
    ...verdict("unverifiable"),
    reason: "convergence_owner_hub_retired" as const,
    holder: null,
  };
  const [item] = knowledgeConvergenceAttentionItems({
    owner: { schemaVersion: 1, recordedHolderKey: null, verdict: retired },
  });
  expect(item).toMatchObject({
    kind: "knowledge_convergence_owner",
    reason: "convergence_owner_hub_retired",
    state: "lervo_debt",
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
  });
  expect(item!.instruction).toMatch(
    /^Notice: This host's owner configuration was written by hand/u,
  );
  expect(item!.instruction).toContain("remove .lervo/state/knowledge/convergence-owner-host.json");
  const report = createOperatingAttentionReport({
    projectId: "prj_attention_fixture",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    knowledgeConvergence: {
      owner: { schemaVersion: 1, recordedHolderKey: null, verdict: retired },
    },
    observedAt: new Date("2026-10-05T00:11:00.000Z"),
  });
  expect(formatOperatingAttention(report)).toContain(
    "unverifiable · convergence_owner_hub_retired",
  );
});

it("reads a Hub failure cause an earlier release recorded as Lervo's own debt (ADR-0694)", () => {
  const instructions = new Set<string>();
  for (const failureCode of [
    "hub_forbidden",
    "hub_unauthorized",
    "hub_unreachable",
    "token_file_unreadable",
    "hub_request_failed",
  ] as const) {
    const [projected] = knowledgeConvergenceAttentionItems({
      owner: {
        schemaVersion: 1,
        recordedHolderKey: null,
        verdict: { ...verdict("unverifiable"), holder: null, failureCode, httpStatus: 403 },
      },
    });
    // No Hub credential is the owner's to issue any more.
    expect(projected).toMatchObject({
      failureCode,
      httpStatus: 403,
      state: "lervo_debt",
      actionOwner: "host resident",
      requiresUserAction: false,
    });
    expect(projected!.recordedInstruction).not.toContain("Hub");
    instructions.add(projected!.recordedInstruction!);
  }
  expect(instructions.size).toBe(1);
  // A fence written before failure causes existed projects no cause and the same generic step.
  const [legacy] = knowledgeConvergenceAttentionItems({
    owner: { schemaVersion: 1, recordedHolderKey: null, verdict: verdict("unverifiable") },
  });
  expect(legacy).toMatchObject({ failureCode: null, httpStatus: null });
  expect(legacy!.recordedInstruction).toBe([...instructions][0]);
  expect(legacy!.instruction).toMatch(/^Lervo debt: convergence_owner_unverifiable\./u);
});

it("projects superseded knowledge commits a checkout could not drop as one attention item", () => {
  const supersession = {
    schemaVersion: 1 as const,
    entries: [],
    held: {
      reason: "under_other_work" as const,
      commitCount: 2,
      observedAt: "2026-10-05T00:20:00.000Z",
    },
    lastDrop: null,
  };
  const [item, ...rest] = knowledgeConvergenceAttentionItems({
    owner: null,
    supersession,
  });
  expect(rest).toEqual([]);
  expect(item).toMatchObject({
    kind: "knowledge_publication",
    itemId: "knowledge_publication_knowledge_supersession_held",
    failureCode: "knowledge_supersession_held",
    detail: "2 superseded commit(s) held: under_other_work",
    firstObservedAt: "2026-10-05T00:20:00.000Z",
    occurrences: 1,
    state: "lervo_debt",
    requiresUserAction: false,
  });
  expect((item as { instruction: string }).instruction).toContain(
    "refs/lervo/knowledge-superseded",
  );
  expect(
    knowledgeConvergenceAttentionItems({
      owner: null,
      supersession: { ...supersession, held: null },
    }),
  ).toEqual([]);
});

it("shows a local base that cannot follow its remote copy, with what to do (ADR-0704)", () => {
  const since = "2026-12-04T00:00:00.000Z";
  for (const reason of [
    "other_commits",
    "replay_conflict",
    "local_changes",
    "fetch_failed",
  ] as const) {
    const items = knowledgeConvergenceAttentionItems({
      owner: null,
      localBase: { localBase: { reason, head: "a".repeat(40), since } },
    });
    expect(items).toEqual([
      expect.objectContaining({
        failureCode: "knowledge_publication_local_base_held",
        detail: `${reason} at head aaaaaaaaaaaa`,
        firstObservedAt: since,
        state: "lervo_debt",
        instruction: expect.stringMatching(/\S/u),
      }),
    ]);
  }
});

it("names the waiting background knowledge work of a repository that has not moved (ADR-0708)", () => {
  const [item, ...rest] = knowledgeConvergenceAttentionItems({
    owner: null,
    storeMovePending: true,
  });
  expect(rest).toEqual([]);
  expect(item).toMatchObject({
    kind: "knowledge_convergence_continuity",
    findingCode: "knowledge_store_migration_pending",
    state: "lervo_debt",
    // When the wait began is not recorded, so it stays unknown.
    observedAt: null,
    requiresUserAction: false,
    blocking: false,
  });
  expect(item!.instruction).toContain("lervo upgrade --apply moves it");
  expect(item!.instruction).toContain("lervo upgrade --apply --knowledge-store");
  expect(knowledgeConvergenceAttentionItems({ owner: null, storeMovePending: false })).toEqual([]);
  // What a person reads names the move, not the resident's own renewal, which cannot end the wait.
  const read = attributeOperatingAttention(item!, new Date("2026-12-24T00:00:00.000Z"));
  expect(read).toMatchObject({ actionOwner: "agent", requiresUserAction: false });
  expect(read.instruction).toMatch(
    /^agent: Move this repository's knowledge .*lervo upgrade --apply, which changes no repository file;.* Inspect with lervo upgrade\.$/u,
  );
});

it("says what a replay conflict leaves and how to drop it", () => {
  const [item] = knowledgeConvergenceAttentionItems({
    owner: null,
    localBase: {
      localBase: {
        reason: "replay_conflict",
        head: "a".repeat(40),
        since: "2026-12-04T00:00:00.000Z",
      },
    },
  });
  expect((item as { instruction: string }).instruction).toBe(
    "One of Lervo's own commits on the base branch no longer applies on its remote copy, so Lervo left the branch where it is. git reset --keep to the remote copy drops Lervo's commits; git reflog keeps them.",
  );
});

it("shows the last rewrite of the local base with its undo until acknowledged (ADR-0704)", () => {
  const at = "2026-12-04T00:00:00.000Z";
  const localBaseMove = { from: "a".repeat(40), to: "b".repeat(40), replayed: 2, at };
  expect(knowledgeConvergenceAttentionItems({ owner: null, localBase: { localBaseMove } })).toEqual(
    [
      expect.objectContaining({
        failureCode: "knowledge_publication_local_base_moved",
        detail: "aaaaaaaaaaaa to bbbbbbbbbbbb, 2 Lervo commit(s) replayed",
        firstObservedAt: at,
        instruction: expect.stringContaining(`git reset --keep ${"a".repeat(40)}`),
      }),
    ],
  );
  expect(
    knowledgeConvergenceAttentionItems({
      owner: null,
      localBase: { localBaseMove, acknowledgedMove: "b".repeat(40) },
    }),
  ).toEqual([]);
  // An acknowledgement of an earlier move does not hide a new one.
  expect(
    knowledgeConvergenceAttentionItems({
      owner: null,
      localBase: { localBaseMove, acknowledgedMove: "c".repeat(40) },
    }),
  ).toHaveLength(1);
});
