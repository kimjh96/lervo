import { writeFile } from "node:fs/promises";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { agentMemoryHandedTo, agentMemoryItemId } from "@lervo/repository-knowledge";
import { recordAgentMemory } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath } from "../src/hosted-launch-records.js";

import {
  CONVERSATION,
  caller,
  captureCommitment,
  commitmentStateDirectory,
  launchSession,
  memory,
  repository,
  run,
  sessionOf,
  useCommitmentFixture,
} from "./agent-commitment-fixture.js";

useCommitmentFixture();

describe("lervo agent commitment (ADR-0696 part 1)", () => {
  it("takes the caller from the session's agent, refusing --agent and an unidentified session", async () => {
    const { root, juno, orin } = await repository();
    const add = ["add", "--subject", "release/0.78", "--closes-on", "tag:v0.5.0"];
    const flagged = await run(root, [...add, "--agent", orin], caller(juno));
    expect(flagged).toMatchObject({ code: 1, output: { error: { code: "agent_not_caller" } } });
    const same = await run(root, [...add, "--agent", juno], caller(juno));
    expect(same).toMatchObject({ code: 1, output: { error: { code: "agent_not_caller" } } });
    const owner = await run(root, add, {
      LERVO_CONVERSATION_ID: caller(juno).LERVO_CONVERSATION_ID,
    });
    expect(owner).toMatchObject({ code: 1, output: { error: { code: "agent_not_caller" } } });
    // The environment cannot claim another agent: the session's launch record names Juno.
    const claimed = await run(root, add, { ...caller(juno), LERVO_AGENT_ID: orin });
    expect(claimed).toMatchObject({ code: 1, output: { error: { code: "agent_not_caller" } } });
    // A session Lervo did not launch for an agent holds nothing, whatever its environment says.
    const unlaunched = { ...caller(juno), CLAUDE_CODE_SESSION_ID: "owner-terminal-session" };
    for (const args of [
      add,
      ["done", "release/0.78", "--evidence", "pr:o/r#5"],
      ["wait", "release/0.78", "--on", "room_answered", "--from", orin],
      ["hand", "release/0.78", "--to", orin],
    ])
      expect(await run(root, args, unlaunched), args[0]).toMatchObject({
        code: 1,
        output: { error: { code: "agent_not_caller" } },
      });
    expect(await memory(root, orin)).toEqual([]);
    expect(await memory(root, juno)).toEqual([]);
    // With Orin's commitment recorded, Juno's session cannot close it by naming Orin.
    await run(root, add, caller(orin));
    const closing = await run(
      root,
      ["done", agentMemoryItemId(orin, "release/0.78"), "--evidence", "pr:o/r#5"],
      { ...caller(juno), LERVO_AGENT_ID: orin },
    );
    expect(closing).toMatchObject({ code: 1, output: { error: { code: "agent_not_caller" } } });
    expect(await memory(root, orin)).toMatchObject([{ kind: "commitment" }]);
  });

  it("finds a Codex agent started inside another provider's Claude session", async () => {
    const { root, juno, orin } = await repository();
    const thread = await launchSession(juno, "codex");
    const add = ["add", "--subject", "release/0.78", "--closes-on", "tag:v0.5.0"];
    // The Codex session inherits the outer Claude session's variable; both sessions are looked up.
    for (const outer of ["owner-terminal-session", sessionOf(orin)]) {
      const inside = { ...caller(juno), CLAUDE_CODE_SESSION_ID: outer, CODEX_THREAD_ID: thread };
      expect(await run(root, add, inside), outer).toMatchObject({ code: 0 });
    }
    expect(await memory(root, juno)).toMatchObject([{ kind: "commitment", text: "release/0.78" }]);
    expect(await memory(root, orin)).toEqual([]);
  });

  it("adds, waits, and finishes a commitment, each written at once", async () => {
    const { root, commit, juno, orin } = await repository();
    const added = await run(
      root,
      ["add", "--subject", "release/0.78", "--closes-on", "tag:v0.5.0"],
      caller(juno),
    );
    expect(added.code).toBe(0);
    const itemId = agentMemoryItemId(juno, "release/0.78");
    expect(added.output).toMatchObject({ entries: [{ itemId, kind: "commitment" }] });
    expect(await memory(root, juno)).toMatchObject([
      {
        kind: "commitment",
        text: "release/0.78",
        closesOn: [{ kind: "tag", name: "v0.5.0" }],
        waitsOn: null,
        workspaceId: `wsp_${"d".repeat(24)}`,
      },
    ]);
    const waited = await run(
      root,
      ["wait", itemId, "--on", "room_answered", "--from", orin],
      caller(juno),
    );
    expect(waited.code).toBe(0);
    const [waiting] = await memory(root, juno);
    expect(waiting).toMatchObject({
      kind: "commitment",
      waitsOn: { event: "room_answered", anchor: null, fromAgentId: orin },
    });
    // The subject names the item as well as its ID.
    const done = await run(
      root,
      ["done", "release/0.78", "--evidence", `commit:${commit}`],
      caller(juno),
    );
    expect(done).toMatchObject({ code: 0, output: { entries: [{ itemId, kind: "result" }] } });
    expect(await memory(root, juno)).toMatchObject([
      { kind: "result", closesOn: [], waitsOn: null, source: { evidence: [{ kind: "commit" }] } },
    ]);
  });

  it("takes no pull request as what closes or proves a commitment (ADR-0700)", async () => {
    const { root, juno } = await repository();
    const refused = { code: 1, output: { error: { code: "agent_memory_invalid" } } };
    const byPull = ["add", "--subject", "work/a", "--closes-on", "pr:o/r#5"];
    expect(await run(root, byPull, caller(juno))).toMatchObject(refused);
    expect(await memory(root, juno)).toEqual([]);
    await run(root, ["add", "--subject", "work/a", "--closes-on", "tag:v0.5.0"], caller(juno));
    const done = ["done", "work/a", "--evidence", "pr:o/r#5"];
    expect(await run(root, done, caller(juno))).toMatchObject(refused);
    expect(await memory(root, juno)).toMatchObject([{ kind: "commitment" }]);
  });

  it("hands a commitment over with its wait, since included, and ends the giver's", async () => {
    const { root, juno, orin } = await repository();
    await run(
      root,
      ["add", "--subject", "review/886", "--closes-on", "tag:v0.886.0"],
      caller(juno),
    );
    await run(root, ["wait", "review/886", "--on", "room_answered", "--from", orin], caller(juno));
    const [held] = await memory(root, juno);
    const handed = await run(root, ["hand", "review/886", "--to", orin], caller(juno));
    expect(handed.code).toBe(0);
    const [receiver] = await memory(root, orin);
    const [giver] = await memory(root, juno);
    expect(receiver).toMatchObject({
      agentId: orin,
      kind: "commitment",
      closesOn: held!.closesOn,
      waitsOn: held!.waitsOn,
    });
    expect(giver).toMatchObject({ kind: "decision", closesOn: [], waitsOn: null });
    expect(giver!.anchors).toEqual(held!.closesOn);
    expect(agentMemoryHandedTo(giver!)).toBe(orin);
    // Both versions carry one hand-off time, so the holders' periods meet exactly.
    expect(receiver!.recordedAt).toBe(giver!.recordedAt);
  });

  it("refuses an item the caller does not hold, a receiver outside the team, and a store below 21", async () => {
    const { root, juno } = await repository();
    const missing = await run(
      root,
      ["done", "nothing/here", "--evidence", "pr:o/r#1"],
      caller(juno),
    );
    // A refusal names the item's ID even when the argument was its subject.
    const missingId = agentMemoryItemId(juno, "nothing/here");
    expect(missing).toMatchObject({
      code: 1,
      output: { error: { code: "commitment_not_held", itemId: missingId } },
    });
    expect(JSON.stringify(missing.output)).toContain(`${missingId} is not an open commitment`);
    await run(root, ["add", "--subject", "work/a", "--closes-on", "tag:v0.1.0"], caller(juno));
    const stranger = await run(
      root,
      ["hand", "work/a", "--to", `agt_${"f".repeat(24)}`],
      caller(juno),
    );
    expect(stranger).toMatchObject({
      code: 1,
      output: { error: { code: "commitment_receiver_invalid" } },
    });
    const below = await repository(20);
    const unavailable = await run(
      below.root,
      ["add", "--subject", "work/a", "--closes-on", "tag:v0.1.0"],
      caller(below.juno),
    );
    expect(unavailable).toMatchObject({
      code: 1,
      output: { error: { code: "agent_memory_unavailable" } },
    });
  });

  it("waits on an answer with --from only, and refuses a wait on GitHub (ADR-0699)", async () => {
    const { root, juno, orin } = await repository();
    await run(root, ["add", "--subject", "work/a", "--closes-on", "tag:v0.1.0"], caller(juno));
    for (const args of [
      ["--on", "pr_merged", "--anchor", "pr:o/r#1"],
      ["--on", "ci_completed", "--anchor", "pr:o/r#1"],
      ["--on", "pr_merged", "--from", orin],
      ["--on", "pr_merged", "--anchor", "pr:o/r#1", "--from", orin],
      ["--on", "room_answered", "--anchor", orin],
      ["--on", "room_answered", "--from", orin, "--anchor", "pr:o/r#1"],
    ])
      expect(
        (await run(root, ["wait", "work/a", ...args], caller(juno))).code,
        args.join(" "),
      ).toBe(1);
    expect(await memory(root, juno)).toMatchObject([{ waitsOn: null }]);
    expect(
      (await run(root, ["wait", "work/a", "--on", "room_answered", "--from", orin], caller(juno)))
        .code,
    ).toBe(0);
    expect(await memory(root, juno)).toMatchObject([
      {
        waitsOn: {
          event: "room_answered",
          anchor: null,
          fromAgentId: orin,
          conversationId: CONVERSATION,
        },
      },
    ]);
  });

  it("reuses the receiver's hand-off time when hand runs again after its second write failed", async () => {
    const { root, juno, orin } = await repository();
    await run(root, ["add", "--subject", "work/a", "--closes-on", "tag:v0.1.0"], caller(juno));
    const [held] = await memory(root, juno);
    // The receiver's write landed an hour ago; the giver's decision did not.
    const handedAt = "2026-12-01T09:00:00.000Z";
    const storage = await openKnowledgeStoreStorage(root, { home: commitmentStateDirectory() });
    try {
      await recordAgentMemory(storage, {
        entry: { ...held!, agentId: orin, recordedAt: handedAt },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
    } finally {
      await storage.close();
    }
    expect((await run(root, ["hand", "work/a", "--to", orin], caller(juno))).code).toBe(0);
    const [giver] = await memory(root, juno);
    const [receiver] = await memory(root, orin);
    expect(giver).toMatchObject({
      kind: "decision",
      text: `Handed to ${orin}.`,
      recordedAt: handedAt,
    });
    expect(receiver).toMatchObject({ kind: "commitment", recordedAt: handedAt });
  });

  it("refuses, naming the launch records, when they do not read", async () => {
    const { root, juno } = await repository();
    await writeFile(hostedLaunchRecordsPath(caller(juno)), "{ not json", { mode: 0o600 });
    const add = ["add", "--subject", "work/a", "--closes-on", "tag:v0.1.0"];
    expect(await run(root, add, caller(juno))).toMatchObject({
      code: 1,
      output: { error: { code: "launch_records_unreadable" } },
    });
    expect(await memory(root, juno)).toEqual([]);
  });

  it("refuses a retry once the receiver changed its commitment, writing nothing", async () => {
    const { root, juno, orin } = await repository();
    await run(root, ["add", "--subject", "work/a", "--closes-on", "tag:v0.1.0"], caller(juno));
    const [held] = await memory(root, juno);
    // The giver's decision failed after the receiver's write; then the receiver changed it.
    const storage = await openKnowledgeStoreStorage(root, { home: commitmentStateDirectory() });
    try {
      await recordAgentMemory(storage, {
        entry: { ...held!, agentId: orin, text: "Orin's own plan for work/a." },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
    } finally {
      await storage.close();
    }
    expect(await run(root, ["hand", "work/a", "--to", orin], caller(juno))).toMatchObject({
      code: 1,
      output: { error: { code: "commitment_subject_taken" } },
    });
    expect(await memory(root, juno)).toMatchObject([{ kind: "commitment" }]);
    expect(await memory(root, orin)).toMatchObject([{ text: "Orin's own plan for work/a." }]);
  });

  it("withdraws only a commitment Lervo captured, as a decision, and refuses the agent's own", async () => {
    const { root, juno, orin } = await repository();
    await captureCommitment(root, juno, "parser/merge");
    await run(root, ["add", "--subject", "parser/own", "--closes-on", "tag:v0.1.0"], caller(juno));
    // The agent's own word is not withdrawn: it ends by done, wait, or hand.
    const own = await run(root, ["withdraw", "parser/own"], caller(juno));
    expect(own).toMatchObject({
      code: 1,
      output: {
        error: {
          code: "agent_memory_withdrawal_refused",
          itemId: agentMemoryItemId(juno, "parser/own"),
        },
      },
    });
    // Another agent's commitment is not the caller's to withdraw.
    await captureCommitment(root, orin, "parser/theirs");
    const theirs = await run(
      root,
      ["withdraw", agentMemoryItemId(orin, "parser/theirs")],
      caller(juno),
    );
    expect(theirs).toMatchObject({ code: 1, output: { error: { code: "commitment_not_held" } } });
    const withdrawn = await run(root, ["withdraw", "parser/merge"], caller(juno));
    expect(withdrawn).toMatchObject({
      code: 0,
      output: { action: "withdraw", entries: [{ kind: "decision", subject: "parser/merge" }] },
    });
    expect(await memory(root, juno)).toContainEqual(
      expect.objectContaining({
        subject: "parser/merge",
        kind: "decision",
        text: "Withdrawn: not a commitment.",
        source: expect.objectContaining({ origin: "agent_record" }),
        waitsOn: null,
      }),
    );
    // Once withdrawn, nothing is left to withdraw.
    const again = await run(root, ["withdraw", "parser/merge"], caller(juno));
    expect(again).toMatchObject({ code: 1, output: { error: { code: "commitment_not_held" } } });
    // The store refuses a withdrawal in any other form, such as a decision with other text.
    await captureCommitment(root, juno, "parser/form");
    const storage = await openKnowledgeStoreStorage(root, { home: commitmentStateDirectory() });
    try {
      const [held] = (await memory(root, juno)).filter((entry) => entry.subject === "parser/form");
      await expect(
        recordAgentMemory(storage, {
          entry: { ...held!, kind: "decision", text: "Not mine.", waitsOn: null },
          checkEvidence: async () => ({ verdict: "verified" }),
          withdrawal: true,
        }),
      ).rejects.toMatchObject({ code: "agent_memory_withdrawal_refused" });
    } finally {
      await storage.close();
    }
  });
});
