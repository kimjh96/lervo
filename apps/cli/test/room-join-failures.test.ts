import { describe, expect, it } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import { notingJoinFailures, RoomJoinFailures } from "../src/room-join-failures.js";

const startFailed = (stage: string, cause: string) =>
  new CommandFailure("workspace_start_failed", `The ${stage} stage failed.`, {
    stage,
    cause,
    rolledBack: true,
  });

describe("why the core refused an agent's session (pli_4754061d)", () => {
  it("keeps the stage and cause of the last refusal, and gives it once", () => {
    const failures = new RoomJoinFailures(() => 0);
    failures.note("wsp_a", "agt_b", startFailed("workspace", "git_failed"));
    failures.note("wsp_a", "agt_b", startFailed("workstream", "knowledge_reconciliation_conflict"));
    expect(failures.take("wsp_a", "agt_b", "workspace_start_failed")).toEqual({
      stage: "workstream",
      cause: "knowledge_reconciliation_conflict",
    });
    expect(failures.take("wsp_a", "agt_b", "workspace_start_failed")).toBeNull();
    expect(failures.take("wsp_a", "agt_other", "workspace_start_failed")).toBeNull();
  });

  it("says nothing of a refusal past five minutes", () => {
    let now = 0;
    const failures = new RoomJoinFailures(() => now);
    failures.note("wsp_a", "agt_b", startFailed("launch", "launch_preparation_failed"));
    now = 5 * 60 * 1000 + 1;
    expect(failures.take("wsp_a", "agt_b", "workspace_start_failed")).toBeNull();
  });

  it("claims no stage for a refusal that names none, or a code it cannot keep", () => {
    const failures = new RoomJoinFailures(() => 0);
    failures.note("wsp_a", "agt_b", new CommandFailure("mention_target_inactive", "Inactive."));
    expect(failures.take("wsp_a", "agt_b", "mention_target_inactive")).toEqual({
      stage: null,
      cause: null,
    });
    failures.note("wsp_a", "agt_b", startFailed("Workspace stage!", "Not A Code"));
    expect(failures.take("wsp_a", "agt_b", "workspace_start_failed")).toEqual({
      stage: null,
      cause: null,
    });
    failures.note("wsp_a", "agt_b", new Error("plain"));
    expect(failures.take("wsp_a", "agt_b", "command_failed")).toEqual({ stage: null, cause: null });
  });

  it("keeps at most 64 refusals, dropping the oldest", () => {
    const failures = new RoomJoinFailures(() => 0);
    for (let index = 0; index <= 64; index += 1)
      failures.note(`wsp_${index}`, "agt_b", startFailed("workspace", "git_failed"));
    expect(failures.take("wsp_0", "agt_b", "workspace_start_failed")).toBeNull();
    expect(failures.take("wsp_64", "agt_b", "workspace_start_failed")).not.toBeNull();
  });

  it("gives nothing for a delivery that failed with another code", () => {
    const failures = new RoomJoinFailures(() => 0);
    failures.note("wsp_a", "agt_b", startFailed("workstream", "knowledge_reconciliation_conflict"));
    expect(failures.take("wsp_a", "agt_b", "session_failed")).toBeNull();
  });

  it("forgets a refusal once the same agent joins the conversation", async () => {
    const failures = new RoomJoinFailures(() => 0);
    let refuse = true;
    const join = notingJoinFailures(async () => {
      if (refuse) throw startFailed("workstream", "knowledge_reconciliation_conflict");
      return "joined";
    }, failures);
    const arguments_ = { workspaceId: "wsp_a", agentId: "agt_b" };
    await expect(join(arguments_)).rejects.toThrow();
    refuse = false;
    expect(await join(arguments_)).toBe("joined");
    expect(failures.take("wsp_a", "agt_b", "workspace_start_failed")).toBeNull();
  });
});
