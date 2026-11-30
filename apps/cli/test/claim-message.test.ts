import { describe, expect, it } from "vitest";

import type { ClaimHolder } from "../src/claim-contract.js";
import { claimRefusalMessage } from "../src/claim-message.js";

const arin: ClaimHolder = {
  agentId: `agt_${"a".repeat(24)}`,
  displayName: "Arin",
  roleName: "Developer",
  origin: "team",
  workspaceId: `wsp_${"b".repeat(24)}`,
  conversationTitle: "Log format",
  kind: "changed",
};

describe("the refusal's message", () => {
  it("names a changed or sealed holder and its conversation after the guidance", () => {
    expect(
      claimRefusalMessage({ code: "path_changed_unsealed", paths: ["src/a.ts"], holder: arin }),
    ).toBe(
      "Lervo stopped this write. `src/a.ts` was changed by Arin (Developer), and that change was not committed as of Arin's last turn end. Two agents changing one path in parallel conflict when their work integrates. Do not write this path another way. Mention @Arin with the change you need, continue with other paths, or try again after Arin commits that change and Arin's current turn ends. Arin works in the conversation \"Log format\".",
    );
    expect(
      claimRefusalMessage({
        code: "path_awaiting_integration",
        paths: ["src/a.ts", "src/b.ts"],
        holder: { ...arin, kind: "sealed_change" },
      }),
    ).toContain(
      "`src/a.ts` and `src/b.ts` are part of a sealed change by Arin (Developer) that has not integrated yet.",
    );
  });

  it("names the holder's worktree, and the change Lervo saw there or that it could not look", () => {
    const worktree = "/w/arin";
    expect(
      claimRefusalMessage({
        code: "path_changed_unsealed",
        paths: ["src"],
        heldPaths: ["src/a.ts"],
        holder: { ...arin, worktree, seen: { file: "src/a.ts", change: "deleted" } },
      }),
    ).toContain(
      "`src/a.ts` (inside `src`) has an uncommitted change by Arin (Developer): Lervo sees `src/a.ts` deleted in Arin's worktree `/w/arin`.",
    );
    expect(
      claimRefusalMessage({
        code: "path_changed_unsealed",
        paths: ["src/a.ts"],
        holder: { ...arin, worktree, seen: null },
      }),
    ).toContain(
      "`src/a.ts` was changed by Arin (Developer), and that change was not committed as of Arin's last turn end. Lervo could not look at Arin's worktree `/w/arin` just now.",
    );
  });

  it("names what the holder holds when it differs from the requested path", () => {
    const lease = { ...arin, kind: "lease" as const };
    expect(
      claimRefusalMessage({
        code: "path_leased",
        paths: ["docs/scratch"],
        heldPaths: ["docs/scratch/canary-a.md"],
        holder: lease,
      }),
    ).toBe(
      'Lervo stopped this write. `docs/scratch/canary-a.md` (inside `docs/scratch`) is claimed by Arin (Developer). Two agents changing one path in parallel conflict when their work integrates. Do not write this path another way. Mention @Arin with the change you need, continue with other paths, or try again after Arin\'s current turn ends. Arin works in the conversation "Log format".',
    );
    expect(
      claimRefusalMessage({
        code: "path_leased",
        paths: ["docs/scratch/new.md"],
        heldPaths: ["docs/scratch"],
        holder: lease,
      }),
    ).toContain(
      "`docs/scratch` (which contains `docs/scratch/new.md`) is claimed by Arin (Developer).",
    );
    expect(
      claimRefusalMessage({
        code: "path_changed_unsealed",
        paths: ["docs"],
        heldPaths: ["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md"],
        holder: arin,
      }),
    ).toContain(
      "`docs/a.md`, `docs/b.md`, `docs/c.md`, and 1 more path (inside `docs`) were changed by Arin",
    );
    expect(
      claimRefusalMessage({
        code: "path_leased",
        paths: ["docs", "src/a/b.ts"],
        heldPaths: ["docs/a.md", "src/a"],
        holder: lease,
      }),
    ).toContain("`docs/a.md` and `src/a` (overlapping `docs` and `src/a/b.ts`) are claimed");
  });

  it("mentions nobody when the holder's origin is unknown", () => {
    const message = claimRefusalMessage({
      code: "path_leased",
      paths: ["src/a.ts"],
      holder: {
        ...arin,
        displayName: arin.agentId,
        roleName: "",
        origin: "unknown",
        kind: "lease",
      },
    });
    expect(message).toContain(
      "Continue with other paths, or try again after that conversation's current turn ends.",
    );
    expect(message).not.toContain("@");
  });

  it("waits for the holder's sealed change when its lease belongs to no conversation", () => {
    expect(
      claimRefusalMessage({
        code: "path_leased",
        paths: ["src/a.ts"],
        holder: { ...arin, workspaceId: null, conversationTitle: null, kind: "lease" },
      }),
    ).toBe(
      "Lervo stopped this write. `src/a.ts` is claimed by Arin (Developer). Two agents changing one path in parallel conflict when their work integrates. Do not write this path another way. Mention @Arin with the change you need, continue with other paths, or try again after Arin's change is sealed.",
    );
  });

  it("keeps the guidance when long paths fill the message", () => {
    const message = claimRefusalMessage({
      code: "path_leased",
      paths: ["a".repeat(3000), "b".repeat(3000), "c".repeat(3000)],
      holder: { ...arin, conversationTitle: "t".repeat(80), kind: "lease" },
    });
    expect(message.length).toBeLessThanOrEqual(2048);
    expect(message).toContain("Do not write these paths another way. Mention @Arin");
  });

  it("never offers a mention of Lervo's own agents", () => {
    const message = claimRefusalMessage({
      code: "path_leased",
      paths: ["docs/a.md"],
      holder: { ...arin, origin: "lervo", conversationTitle: null, kind: "lease" },
    });
    // A live lease renews while its holder works, so the message names no time.
    expect(message).toBe(
      "Lervo stopped this write. `docs/a.md` is claimed by Lervo's knowledge maintenance. Two agents changing one path in parallel conflict when their work integrates. Do not write this path another way. Continue with other paths, or try again once that maintenance finishes.",
    );
    expect(message).not.toContain("@");
  });

  it("says what to do for refusals without a holder, and stays within 2,048 characters", () => {
    expect(
      claimRefusalMessage({
        code: "outside_responsibility",
        paths: ["a", "b", "c", "d"],
        holder: null,
      }),
    ).toBe(
      "Lervo stopped this write. `a`, `b`, `c`, and 1 more path are outside your responsibility paths. Do not write these paths another way. Mention an agent whose responsibility covers them with the change you need, or continue with other paths.",
    );
    expect(
      claimRefusalMessage({ code: "lease_path_limit", paths: ["src/x.ts"], holder: null }),
    ).toContain("Seal the committed part of the change first");
    expect(
      claimRefusalMessage({
        code: "path_outside_workspace",
        paths: ["x".repeat(4000)],
        holder: null,
      }).length,
    ).toBeLessThan(500);
  });
});
