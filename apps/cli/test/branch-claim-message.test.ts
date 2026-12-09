import { describe, expect, it } from "vitest";

import { branchHeldMessage, droppedCommitsMessage } from "../src/branch-claim-message.js";
import type { ClaimHolder } from "../src/claim-contract.js";

const noel: ClaimHolder = {
  agentId: "agt_noel",
  displayName: "Noel",
  roleName: "Core Engineer",
  origin: "team",
  workspaceId: "wsp_865",
  conversationTitle: "Agent memory design",
  kind: "branch",
  worktree: "/w/noel-agent-memory",
};

describe("branch refusal messages", () => {
  it("names a tracked branch's holder, its conversation, and how to reach it", () => {
    const message = branchHeldMessage({
      operation: "push",
      remote: "origin",
      branch: "lervo/agent-memory-design",
      holder: noel,
      localBranch: "noel/agent-memory-design",
      claimantAgentId: "agt_orin",
    });
    expect(message).toBe(
      "Lervo stopped this push. Branch `lervo/agent-memory-design` on `origin` belongs to the " +
        'conversation "Agent memory design" (`wsp_865`), where Noel (Core Engineer) has ' +
        "`noel/agent-memory-design` checked out, which tracks it, in `/w/noel-agent-memory`. Two " +
        "conversations writing one branch overwrite each other's commits. No conversation has " +
        "`lervo/agent-memory-design` checked out under its own name, so every one that tracks it " +
        "holds it; the one that checks it out under that name owns it. Do not push to it " +
        "another way. Mention @Noel in the room with the change you need, or wait until that " +
        "conversation is retired.",
    );
  });

  it("names the holder's session by its Lervo session label when Lervo knows it", () => {
    const message = branchHeldMessage({
      operation: "push",
      remote: "origin",
      branch: "lervo/agent-memory-design",
      holder: { ...noel, session: "0a1b2c3d4e5f60718293a4b5" },
      localBranch: "noel/agent-memory-design",
      claimantAgentId: "agt_noel",
    });
    expect(message).toContain(
      "where Noel (Core Engineer) in session `0a1b2c3d4e5f60718293a4b5` has " +
        "`noel/agent-memory-design` checked out",
    );
    const dropped = droppedCommitsMessage({
      remote: "origin",
      branch: "lervo/agent-memory-design",
      commits: ["2b077161b0000000000000000000000000000000"],
      madeBy: { ...noel, session: "0a1b2c3d4e5f60718293a4b5" },
      claimantAgentId: "agt_noel",
    });
    expect(dropped).toContain("by Noel (Core Engineer) in session `0a1b2c3d4e5f60718293a4b5`.");
  });

  it("counts the same agent in another conversation as a holder it cannot mention", () => {
    // As on 2026-12-01: Noel's session in another conversation detached onto Noel's own branch.
    const message = branchHeldMessage({
      operation: "detach",
      remote: "origin",
      branch: "lervo/agent-memory-design",
      holder: noel,
      localBranch: "noel/agent-memory-design",
      claimantAgentId: "agt_noel",
    });
    expect(message).toContain("Lervo stopped this switch.");
    expect(message).toContain("That conversation is yours, in another session.");
    expect(message).not.toContain("@Noel");
  });

  it("names one dropped commit in the singular and offers its maker instead of dropping it", () => {
    const message = droppedCommitsMessage({
      remote: "origin",
      branch: "lervo/agent-memory-design",
      commits: ["2b077161b0000000000000000000000000000000"],
      madeBy: noel,
      claimantAgentId: "agt_orin",
    });
    expect(message).toContain("It would drop a commit on `origin/lervo/agent-memory-design`");
    expect(message).toContain("`2b077161b`. It was made in the conversation");
    expect(message).toContain("Bring it in first");
    expect(message).toContain(
      "If it does not belong on the branch, mention @Noel in the room instead of dropping it",
    );
  });
});
