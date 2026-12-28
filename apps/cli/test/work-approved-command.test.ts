import { openProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  finishWork,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import { CONVERSATION, io, repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const item = (digit: string) => `pli_${digit.repeat(24)}`;
const NOW = "2026-12-28T00:00:00.000Z";
/** An environment without a session: the command asks for no caller. */
const NOBODY: NodeJS.ProcessEnv = {};

/** A repository where Orin judged `commit`, Juno's result. */
async function judged(verdict: "approve" | "problem") {
  const { root, commit, juno, orin, joined } = await repository(30);
  const yuna = await joined();
  const party = (agentId: string) => ({
    kind: "agent" as const,
    agentId,
    workspaceId: CONVERSATION,
  });
  const storage = await openProjectStorage(root);
  const move = (make: (ledger: WorkLedger) => WorkMove) =>
    expect(moveWork(storage, make, { now: NOW }).ok).toBe(true);
  const given = { parentId: null, doneWhen: "a verdict", after: [], now: NOW };
  try {
    move((ledger) =>
      assignWork(ledger, {
        ...given,
        itemId: item("1"),
        by: party(yuna),
        to: party(juno),
        title: "work",
      }),
    );
    move((ledger) =>
      assignWork(ledger, {
        ...given,
        itemId: item("2"),
        by: party(juno),
        to: party(orin),
        title: "review",
        reviews: item("1"),
      }),
    );
    move((ledger) =>
      finishWork(ledger, {
        itemId: item("2"),
        by: party(orin),
        turnItemId: item("2"),
        now: NOW,
        result: { commit, branch: null, verdict, messageDigest: null },
      }),
    );
  } finally {
    await storage.close();
  }
  return { root, commit, juno, orin };
}

async function ask(root: string, ...args: string[]) {
  const asked = io(root);
  const exitCode = await runWorkCommand(["approved", ...args], asked.value, NOBODY);
  return { exitCode, stdout: asked.stdout.join(""), stderr: asked.stderr.join("") };
}

describe("lervo work approved (pli_ecc4bea1)", () => {
  it("answers without a session, and names the record that approved the commit", async () => {
    const { root, commit, juno, orin } = await judged("approve");
    const answer = await ask(root, "--commit", commit, "--json");
    expect(answer).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(answer.stdout)).toEqual({
      schemaVersion: 1,
      commit,
      approved: true,
      makers: [juno],
      works: [item("1")],
      approvals: [
        {
          itemId: item("2"),
          by: { kind: "agent", agentId: orin, workspaceId: CONVERSATION },
          at: NOW,
          commit,
        },
      ],
      problems: [],
    });
    // A short name means the commit Git says it does.
    const text = await ask(root, "--commit", commit.slice(0, 12));
    expect(text.stdout).toBe(
      `${commit} is approved.\n  Approved by ${orin} in ${item("2")} at ${NOW} on ${commit}\n  Made by ${juno}\n`,
    );
  });

  it("says no with the reason, and exits with 0, since the question was answered", async () => {
    const { root, commit, juno, orin } = await judged("problem");
    const held = await ask(root, "--commit", commit);
    expect(held).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: `${commit} is not approved: a reviewer's problem stands.\n  Problem by ${orin} in ${item("2")} at ${NOW} on ${commit}\n  Made by ${juno}\n`,
    });
    // A full ID is asked of the records alone, also when this clone does not hold the commit.
    const unknown = "f".repeat(40);
    const { stdout } = await ask(root, "--commit", unknown);
    expect(stdout.split("\n").map((line) => line.slice(0, 18))).toEqual([
      unknown.slice(0, 18),
      "  Made by: unknown",
      "  Work: unknown. N",
      "",
    ]);
    expect(stdout).toContain("is not approved: no standing approval names it.");
  });

  it.each([
    ["a name Git does not know", ["--commit", "nothing-here"], "work_commit_unknown"],
    ["a line without a commit", [], "work_usage"],
    ["a record's ID", [item("1"), "--commit", "f".repeat(40)], "work_usage"],
  ])("refuses %s", async (_, args, code) => {
    const { root } = await repository(30);
    const refused = await ask(root, ...args, "--json");
    expect(refused.exitCode).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ status: "failed", error: { code } });
  });
});
