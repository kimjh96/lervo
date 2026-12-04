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

const failedPublication = {
  schemaVersion: 1 as const,
  status: "failed" as const,
  pullRequestNumber: 7,
  pullRequestUrl: "https://example.invalid/pull/7",
  publishedHead: "a".repeat(40),
  commitCount: 2,
  updatedAt: "2026-10-05T00:10:00.000Z",
  failure: {
    code: "knowledge_publication_checks_failed" as const,
    detail: "1 of 3 checks failed",
    firstObservedAt: "2026-10-05T00:05:00.000Z",
    lastObservedAt: "2026-10-05T00:10:00.000Z",
    occurrences: 2,
  },
};

it("projects one ownership item and one publication item, and nothing for a healthy owner", () => {
  expect(
    knowledgeConvergenceAttentionItems({
      owner: { schemaVersion: 1, recordedHolderKey: null, verdict: verdict("owner") },
      publication: { ...failedPublication, status: "merged", failure: null },
    }),
  ).toEqual([]);
  const items = knowledgeConvergenceAttentionItems({
    owner: { schemaVersion: 1, recordedHolderKey: null, verdict: verdict("contended") },
    publication: failedPublication,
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
    {
      kind: "knowledge_publication",
      itemId: "knowledge_publication_knowledge_publication_checks_failed",
      failureCode: "knowledge_publication_checks_failed",
      occurrences: 2,
      pullRequestUrl: "https://example.invalid/pull/7",
      // ADR-0561: Lervo retries a failed check itself; it is never owner work.
      actionOwner: "agent",
      requiresUserAction: false,
    },
  ]);
  const report = createOperatingAttentionReport({
    projectId: "prj_attention_fixture",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    knowledgeConvergence: { owner: null, publication: failedPublication },
    observedAt: new Date("2026-10-05T00:11:00.000Z"),
  });
  expect(report.items).toHaveLength(1);
  expect(formatOperatingAttention(report)).toContain(
    "knowledge_publication_checks_failed · 1 of 3 checks failed · occurrences 2",
  );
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
    publication: null,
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
      publication: null,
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
      publication: null,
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
    publication: null,
  });
  expect(legacy).toMatchObject({ failureCode: null, httpStatus: null });
  expect(legacy!.recordedInstruction).toBe(instructions.get("hub_request_failed"));
  expect(legacy!.instruction).toMatch(/^Lervo debt: convergence_owner_unverifiable\./u);
});

it("projects a superseded publication as one attention item with its conflict count", () => {
  const items = knowledgeConvergenceAttentionItems({
    owner: null,
    publication: {
      ...failedPublication,
      status: "superseded",
      pullRequestNumber: null,
      pullRequestUrl: null,
      failure: {
        code: "knowledge_publication_superseded",
        detail:
          "3 conflicting path(s) in 8 commit(s); local base reset to the remote base and convergence requeued; backup refs/lervo/knowledge-superseded/9f01e8e8aaaa",
        firstObservedAt: "2026-10-05T00:05:00.000Z",
        lastObservedAt: "2026-10-05T00:05:00.000Z",
        occurrences: 1,
      },
    },
  });
  expect(items).toMatchObject([
    {
      kind: "knowledge_publication",
      failureCode: "knowledge_publication_superseded",
      detail: expect.stringContaining("3 conflicting path(s)"),
      pullRequestUrl: null,
    },
  ]);
  expect(items[0]!.instruction).toContain("convergence regenerates the outputs");
});

it("shows the gh step, exit code, and failure class with a class-specific remediation", () => {
  const publication = {
    ...failedPublication,
    failure: {
      ...failedPublication.failure,
      code: "knowledge_publication_pull_request_failed" as const,
      detail: "gh update exit 1 auth",
    },
  };
  const [item] = knowledgeConvergenceAttentionItems({ owner: null, publication });
  expect(item).toMatchObject({
    kind: "knowledge_publication",
    failureCode: "knowledge_publication_pull_request_failed",
    detail: "gh update exit 1 auth",
    // Only credentials Lervo cannot create stay with the owner.
    requiresUserAction: true,
  });
  expect(item!.instruction).toContain("gh auth status");
  const report = createOperatingAttentionReport({
    projectId: "prj_attention_fixture",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    knowledgeConvergence: { owner: null, publication },
    observedAt: new Date("2026-10-05T00:11:00.000Z"),
  });
  expect(formatOperatingAttention(report)).toContain(
    "knowledge_publication_pull_request_failed · gh update exit 1 auth · occurrences 2",
  );
  const [unclassified] = knowledgeConvergenceAttentionItems({
    owner: null,
    publication: {
      ...publication,
      failure: { ...publication.failure, detail: "gh update exit 1 unknown" },
    },
  });
  expect(unclassified!.instruction).toContain("Check that gh is installed and authenticated");
  expect(unclassified!.requiresUserAction).toBe(false);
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
    publication: null,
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
      publication: null,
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
    "publication_open",
  ] as const) {
    const items = knowledgeConvergenceAttentionItems({
      owner: null,
      publication: {
        ...failedPublication,
        status: "idle",
        failure: null,
        localBase: { reason, head: "a".repeat(40), since },
      },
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

it("shows the last rewrite of the local base with its undo until acknowledged (ADR-0704)", () => {
  const at = "2026-12-04T00:00:00.000Z";
  const publication = {
    ...failedPublication,
    status: "idle" as const,
    failure: null,
    localBaseMove: { from: "a".repeat(40), to: "b".repeat(40), replayed: 2, at },
  };
  const items = knowledgeConvergenceAttentionItems({ owner: null, publication });
  expect(items).toEqual([
    expect.objectContaining({
      failureCode: "knowledge_publication_local_base_moved",
      detail: "aaaaaaaaaaaa to bbbbbbbbbbbb, 2 Lervo commit(s) replayed",
      firstObservedAt: at,
      instruction: expect.stringContaining(`git reset --keep ${"a".repeat(40)}`),
    }),
  ]);
  const acknowledged = { schemaVersion: 1 as const, baseChange: null, declined: [] };
  expect(
    knowledgeConvergenceAttentionItems({
      owner: null,
      publication,
      publicationAcknowledged: { ...acknowledged, localBaseMove: "b".repeat(40) },
    }),
  ).toEqual([]);
  // An acknowledgement of an earlier move does not hide a new one.
  expect(
    knowledgeConvergenceAttentionItems({
      owner: null,
      publication,
      publicationAcknowledged: { ...acknowledged, localBaseMove: "c".repeat(40) },
    }),
  ).toHaveLength(1);
});

it("shows a review, a spent wait, a closed pull request and a base change until acknowledged (ADR-0603)", () => {
  const head = "a".repeat(40);
  const since = "2026-11-21T00:00:00.000Z";
  const publication = {
    ...failedPublication,
    status: "open" as const,
    failure: null,
    wait: {
      pullRequestNumber: 6,
      carried: `sha256:${"d".repeat(64)}`,
      head,
      kind: "review" as const,
      reason: "review_required",
      attempts: 2,
      since,
    },
    declined: [{ pullRequestNumber: 7, commitCount: 2 }],
    baseChanged: {
      pullRequestNumber: 6,
      mergeCommit: "b".repeat(40),
      paths: 3,
      key: `sha256:${"c".repeat(64)}`,
    },
  };
  const items = knowledgeConvergenceAttentionItems({ owner: null, publication });
  expect(items.map((item) => (item as { failureCode?: string }).failureCode)).toEqual([
    "knowledge_publication_awaiting_review",
    "knowledge_publication_declined",
    "knowledge_publication_base_changed",
  ]);
  expect(items[0]).toMatchObject({
    detail: "2 look(s) at head aaaaaaaaaaaa",
    firstObservedAt: since,
    blocking: false,
  });
  expect(items[1]).toMatchObject({ detail: "#7 (2 commit(s))" });
  expect(items[2]).toMatchObject({
    detail: "3 path(s) of pull request #6 differ on the base from its merge commit bbbbbbbbbbbb",
  });
  // ADR-0602: a GitHub-side wait is attention only once its schedule is spent.
  const waiting = (attempts: number) =>
    knowledgeConvergenceAttentionItems({
      owner: null,
      publication: {
        ...failedPublication,
        status: "awaiting_checks",
        failure: null,
        wait: {
          pullRequestNumber: 6,
          carried: `sha256:${"d".repeat(64)}`,
          head,
          kind: "checks",
          reason: "none",
          attempts,
          since,
        },
      },
    }).map((item) => (item as { failureCode?: string }).failureCode);
  expect(waiting(6)).toEqual([]);
  expect(waiting(7)).toEqual(["knowledge_publication_waiting"]);
  // The owner's acknowledgement ends the decisions' attention, not the review's.
  const acknowledged = knowledgeConvergenceAttentionItems({
    owner: null,
    publication,
    publicationAcknowledged: {
      schemaVersion: 1,
      baseChange: publication.baseChanged.key,
      declined: [7],
    },
  });
  expect(acknowledged.map((item) => (item as { failureCode?: string }).failureCode)).toEqual([
    "knowledge_publication_awaiting_review",
  ]);
});

it("still reads missing gh credentials when GitHub's reason follows the class", () => {
  const [item] = knowledgeConvergenceAttentionItems({
    owner: null,
    publication: {
      ...failedPublication,
      failure: {
        ...failedPublication.failure!,
        code: "knowledge_publication_pull_request_failed",
        detail: "gh find exit 4 auth: HTTP 401: Bad credentials",
      },
    },
  });
  expect(item).toMatchObject({ state: "credentials_missing", requiresUserAction: true });
});

it("names a release hold's own remedy once its wait is spent (ADR-0686)", () => {
  const held = (reason: string) =>
    knowledgeConvergenceAttentionItems({
      owner: null,
      publication: {
        ...failedPublication,
        status: "awaiting_checks",
        failure: null,
        wait: {
          pullRequestNumber: 6,
          carried: `sha256:${"d".repeat(64)}`,
          head: "a".repeat(40),
          kind: "gate",
          reason,
          attempts: 7,
          since: new Date(0).toISOString(),
        },
      },
    })[0] as { failureCode?: string; instruction?: string };
  expect(held("release_in_flight")).toMatchObject({
    failureCode: "knowledge_publication_waiting",
    instruction: expect.stringContaining("closing a pull request does not end that hold"),
  });
  expect(held("release_unreadable").instruction).toContain("holds the merge");
  expect(held("release_unreadable").instruction).not.toContain("gh auth status");
  expect(held("release_unreadable").instruction).toContain(
    "for example because the remote's tags were unreachable or gh failed without a class.",
  );
  expect(held("release_unreadable").instruction).not.toContain("GitHub or the remote");
  expect(held("release_unreadable").instruction).toContain(
    "it appears as its own merge failure. Check access to the remote and what the gh CLI printed.",
  );
  expect(held("release_train").instruction).toContain("release follower is paused");
});

it("names a release read's auth failure as credentials and its rate limit as a retry (ADR-0686)", () => {
  const failed = (detail: string) =>
    knowledgeConvergenceAttentionItems({
      owner: null,
      publication: {
        ...failedPublication,
        failure: {
          ...failedPublication.failure!,
          code: "knowledge_publication_merge_failed",
          detail,
        },
      },
    })[0] as { state?: string; requiresUserAction?: boolean; instruction?: string };
  expect(failed("gh find exit 4 auth")).toMatchObject({
    state: "credentials_missing",
    requiresUserAction: true,
  });
  const limited = failed("gh find exit 1 rate_limited");
  expect(limited.state).not.toBe("credentials_missing");
  expect(limited.instruction).toContain("GitHub rate-limited the gh CLI");
});
