import { expect, it } from "vitest";

import { knowledgeConvergenceAttentionItems } from "../src/knowledge-convergence-attention.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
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
    {
      kind: "knowledge_convergence_owner",
      role: "contended",
      holderLabel: "wsl",
      // ADR-0561: the contended host yields and retries coordination itself.
      state: "lervo_debt",
      actionOwner: "host resident",
      requiresUserAction: false,
    },
  ]);
  // ADR-0708: knowledge publication is retired, so no item names it.
  expect(
    items.some((item) => item.itemId.startsWith("knowledge_publication_knowledge_publication")),
  ).toBe(false);
});

it("names the recorded Hub failure cause and its exact remediation", () => {
  const forbidden = {
    ...verdict("unverifiable"),
    holder: null,
    failureCode: "hub_forbidden" as const,
    httpStatus: 403,
  };
  const [item] = knowledgeConvergenceAttentionItems({
    owner: { schemaVersion: 1, recordedHolderKey: null, verdict: forbidden },
    hubScope: { projectId: "prj_attention_fixture", destinationId: "hub:wsl" },
  });
  expect(item).toMatchObject({
    kind: "knowledge_convergence_owner",
    reason: "convergence_owner_unverifiable",
    failureCode: "hub_forbidden",
    httpStatus: 403,
  });
  // ADR-0561: a credential is the one notice-only exception; Lervo continues without it.
  expect(item).toMatchObject({ state: "credentials_missing", requiresUserAction: true });
  expect(item!.instruction).toBe(
    "Notice: The Hub refused this host's convergence owner token (HTTP 403). Grant workspace.read and workspace.coordinate for project prj_attention_fixture at Hub destination hub:wsl to the Hub principal that owns the token in this host's bearerTokenFile, then run lervo knowledge convergence owner status. Lervo continues every stage that does not need this credential.",
  );
  const report = createOperatingAttentionReport({
    projectId: "prj_attention_fixture",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    knowledgeConvergence: {
      owner: { schemaVersion: 1, recordedHolderKey: null, verdict: forbidden },
    },
    observedAt: new Date("2026-10-05T00:11:00.000Z"),
  });
  expect(formatOperatingAttention(report)).toContain(
    "unverifiable · convergence_owner_unverifiable · hub_forbidden HTTP 403",
  );

  const instructions = new Map<string, string>();
  for (const failureCode of [
    "hub_unauthorized",
    "hub_unreachable",
    "hub_identity_mismatch",
    "hub_response_invalid",
    "hub_configuration_invalid",
    "token_file_unreadable",
    "hub_request_failed",
  ] as const) {
    const [projected] = knowledgeConvergenceAttentionItems({
      owner: {
        schemaVersion: 1,
        recordedHolderKey: null,
        verdict: { ...forbidden, failureCode, httpStatus: null },
      },
    });
    const credentials =
      failureCode === "hub_unauthorized" || failureCode === "token_file_unreadable";
    expect(projected).toMatchObject({
      failureCode,
      httpStatus: null,
      state: credentials ? "credentials_missing" : "lervo_debt",
      requiresUserAction: credentials,
    });
    instructions.set(failureCode, projected!.recordedInstruction!);
  }
  expect(new Set(instructions.values()).size).toBe(instructions.size);
  expect(instructions.get("hub_unauthorized")).toContain("Replace the token");
  expect(instructions.get("token_file_unreadable")).toContain("mode 0600");

  // A fence written before failure causes existed projects no cause and the generic step.
  const [legacy] = knowledgeConvergenceAttentionItems({
    owner: { schemaVersion: 1, recordedHolderKey: null, verdict: verdict("unverifiable") },
  });
  expect(legacy).toMatchObject({ failureCode: null, httpStatus: null });
  expect(legacy!.recordedInstruction).toBe(instructions.get("hub_request_failed"));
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

it("says what a replay conflict does today: Lervo still commits there (ADR-0708 step 2 pending)", () => {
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
    "One of Lervo's own commits on the base branch no longer applies on its remote copy, so Lervo left the branch where it is, and its later commits land there too. git reset --keep to the remote copy drops Lervo's commits; git reflog keeps them.",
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
