import {
  EMPTY_WORK_LEDGER,
  assignWork,
  finishWork,
  foldWorkLedger,
  sha256,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  defaultMergeResultPorts,
  mergeResultAtStop,
  mergeResultMessage,
  mergeTurnOf,
  uncheckedMergeResultMessage,
  type MergeTurn,
} from "../src/merge-result-stop.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";
import { openTerminalTurn } from "../src/terminal-open-turns.js";

const sessionId = "6c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const digest = sha256(`claude\0${sessionId}`);
const conversation = `wsp_${"b".repeat(24)}`;
const juno = {
  kind: "agent" as const,
  agentId: `agt_${"a".repeat(24)}`,
  workspaceId: conversation,
};
const yuna = {
  kind: "agent" as const,
  agentId: `agt_${"c".repeat(24)}`,
  workspaceId: conversation,
};
const at = "2026-12-07T05:00:00.000Z";
const record = "pli_f04ac257c1a2b3c4d5e6f7a8";

const applied = (ledger: WorkLedger, move: WorkMove): WorkLedger => {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
};

/** Yuna gave Juno the record, and Juno's session took its call: the turn is for it. */
function given(itemId = record): WorkLedger {
  const assigned = applied(
    EMPTY_WORK_LEDGER,
    assignWork(EMPTY_WORK_LEDGER, {
      itemId,
      by: yuna,
      to: juno,
      parentId: null,
      title: "Merged work stays open",
      doneWhen: "merged",
      after: [],
      now: at,
    }),
  );
  return foldWorkLedger(
    [
      {
        type: "plan.work.called",
        payload: {
          itemId,
          revision: assigned.records.get(itemId)!.revision,
          providerSessionDigest: digest,
        },
      },
    ],
    assigned,
  );
}

const merged: MergeTurn = {
  merges: [{ kind: "action", action: "merge", pullRequest: 1353 }],
  texts: ["Merged #1353."],
};
const input = () => ({
  root: "/repo",
  provider: "claude" as const,
  providerSessionId: sessionId,
  workingDirectory: "/repo",
  deadline: performance.now() + 3_000,
});
const ports = (
  ledger: WorkLedger | null,
  turn: MergeTurn | null = merged,
  found: "agent" | "none" | "unreadable" = "agent",
) => ({
  sessionAgent: async () =>
    found === "agent"
      ? { status: "agent" as const, agent: { agentId: juno.agentId, conversationId: conversation } }
      : { status: found },
  ledger: async () => ledger,
  turn: async () => turn,
});

describe("a turn that merged while its record has no result commit is held once (ADR-0748)", () => {
  it("holds the turn that merged its own record's pull request without giving a result (pli_f04ac257 #1353)", async () => {
    const reason = await mergeResultAtStop(input(), ports(given()));
    expect(reason).toBe(mergeResultMessage(merged.merges, [given().records.get(record)!]));
    expect(reason).toContain("#1353");
    expect(reason).toContain(record);
    expect(reason).toContain("--commit <merge commit> --branch main");
  });

  it("lets the turn end once the result names the merge commit", async () => {
    const ledger = given();
    const done = applied(
      ledger,
      finishWork(ledger, {
        itemId: record,
        by: juno,
        turnItemId: record,
        result: { commit: "a".repeat(40), branch: "main", verdict: null, messageDigest: null },
        now: at,
      }),
    );
    expect(await mergeResultAtStop(input(), ports(done))).toBeNull();
  });

  it("asks nothing of a turn that merged nothing, or whose stretch it cannot read", async () => {
    expect(await mergeResultAtStop(input(), ports(given(), { merges: [], texts: [] }))).toBeNull();
    expect(await mergeResultAtStop(input(), ports(given(), null))).toBeNull();
    expect(await mergeResultAtStop(input(), ports(given(), merged, "none"))).toBeNull();
    expect(await mergeResultAtStop(input(), ports(null))).toBeNull();
  });

  it("says when it could not check, and never passes as checked (rule_71ba2fb3)", async () => {
    expect(await mergeResultAtStop(input(), ports(given(), merged, "unreadable"))).toBe(
      uncheckedMergeResultMessage("session_agent_unreadable"),
    );
    const failing = {
      ...ports(given()),
      ledger: async () => {
        throw new Error("locked");
      },
    };
    expect(await mergeResultAtStop(input(), failing)).toBe(
      uncheckedMergeResultMessage("merge_result_unreadable"),
    );
    const late = { ...input(), deadline: performance.now() - 1 };
    expect(await mergeResultAtStop(late, ports(given()))).toBe(
      uncheckedMergeResultMessage("merge_result_deadline"),
    );
  });

  it("reads Claude Code's merge and the record IDs the turn wrote, never the merge's output", () => {
    const line = (value: unknown) => JSON.stringify(value);
    const assistant = (id: string, block: unknown) =>
      line({ type: "assistant", isSidechain: false, message: { id, content: [block] } });
    const lines = [
      line({ type: "user", message: { content: "merge it" } }),
      assistant("msg_1", { type: "text", text: "pli_7e2254ad를 병합해요." }),
      assistant("msg_1", {
        type: "tool_use",
        id: "t1",
        name: "Bash",
        input: { command: "gh pr merge 1358 --merge" },
      }),
      line({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "t1", content: `merged ${record}` }],
        },
      }),
    ];
    const turn = mergeTurnOf(knowledgeReading("claude"), lines, "/repo");
    expect(turn?.merges).toEqual([{ kind: "action", action: "merge", pullRequest: 1358 }]);
    expect(turn?.texts.join("\n")).toContain("pli_7e2254ad");
    // The tool's output is not the turn's text.
    expect(turn?.texts.join("\n")).not.toContain(record);
    expect(mergeTurnOf(null, lines, "/repo")).toBeNull();
  });

  it("reads a session's first turn from the start of the transcript its prompt found absent", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-merge-turn-"));
    try {
      const transcriptPath = resolve(root, "session.jsonl");
      const merge = {
        type: "assistant",
        isSidechain: false,
        message: {
          id: "msg_1",
          content: [
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "gh pr merge 1358" } },
          ],
        },
      };
      await writeFile(transcriptPath, `${JSON.stringify(merge)}\n`);
      const input = { root, provider: "claude" as const, providerSessionId: sessionId };
      const turn = () =>
        defaultMergeResultPorts.turn({ ...input, transcriptPath, workingDirectory: "/repo" });
      expect(await turn()).toBeNull();
      // The session's first prompt found no transcript, so its marker names the path as absent.
      await openTerminalTurn(root, {
        provider: "claude",
        providerSessionDigest: digest,
        providerTurnDigest: null,
        contextEventId: `evt_${"d".repeat(24)}`,
        openedAt: new Date().toISOString(),
        transcript: null,
        transcriptAbsent: transcriptPath,
      });
      expect((await turn())?.merges).toEqual([
        { kind: "action", action: "merge", pullRequest: 1358 },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads a turn without a marker from the line of its prompt (pli_95cff379)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-merge-turn-"));
    try {
      const transcriptPath = resolve(root, "session.jsonl");
      const line = (value: unknown) => `${JSON.stringify(value)}\n`;
      const prompt = (id: string) =>
        line({
          type: "user",
          uuid: `u-${id}`,
          promptId: id,
          turnPromptId: id,
          message: { content: "go" },
        });
      const merge = (id: string, pullRequest: number) =>
        line({
          type: "assistant",
          isSidechain: false,
          message: {
            id,
            content: [
              {
                type: "tool_use",
                id: `t-${id}`,
                name: "Bash",
                input: { command: `gh pr merge ${pullRequest}` },
              },
            ],
          },
        });
      const input = { root, provider: "claude" as const, providerSessionId: sessionId };
      const turn = () =>
        defaultMergeResultPorts.turn({ ...input, transcriptPath, workingDirectory: "/repo" });
      // A prompt answered from the cached base, or degraded, opens no marker.
      await writeFile(
        transcriptPath,
        `${merge("msg_0", 1357)}${prompt("p1")}${merge("msg_1", 1358)}`,
      );
      expect((await turn())?.merges).toEqual([
        { kind: "action", action: "merge", pullRequest: 1358 },
      ]);
      // A transcript with no prompt line has no turn start to read from, so it is not asked.
      await writeFile(transcriptPath, merge("msg_1", 1358));
      expect(await turn()).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
