import { execFile } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { ownerWrote, sha256, type WorkAgent, type WorkRecord } from "@lervo/repository-knowledge";
import { moveWork, recordWorkCalled } from "@lervo/repository-knowledge-runtime";
import { expect } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import { withLearned } from "./work-learned-fixture.js";
import { withOrigin } from "./work-origin-fixture.js";
import { caller, CONVERSATION, io, repository, sessionOf } from "./agent-session-fixture.js";

const execute = promisify(execFile);
export const party = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: CONVERSATION,
});
export const digest = (agentId: string) => sha256(`claude\0${sessionOf(agentId)}`);
/** The record of the owner's message, which the owner's turn is for. */
export const ROOT = `pli_${"1".repeat(24)}`;

export interface Answer {
  code: number;
  problems?: unknown[];
  record?: WorkRecord;
  changed?: boolean;
  error?: { code: string; message: string; involves?: string[] };
  text: string;
}

export async function setup() {
  const { root, juno, orin, commit } = await repository(22);
  const store = async <T>(read: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return read(storage);
    } finally {
      await storage.close();
    }
  };
  const run = async (agentId: string, ...args: string[]): Promise<Answer> => {
    const session = io(root);
    const code = await runWorkCommand(
      [...(await withOrigin(withLearned(args), root, caller(agentId))), "--json"],
      session.value,
      caller(agentId),
    );
    const text = session.stdout.join("") + session.stderr.join("");
    const output = session.stdout.join("");
    return { code, text, ...(output === "" ? {} : (JSON.parse(output) as object)) };
  };
  const git = async (...args: string[]) =>
    (
      await execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ])
    ).stdout.trim();
  return {
    root,
    juno,
    orin,
    commit,
    store,
    run,
    git,
    /** The owner writes to the agent, which starts its turn for that record. */
    owner: (agentId: string) =>
      store((storage) =>
        moveWork(
          storage,
          (ledger) =>
            ownerWrote(ledger, {
              agent: party(agentId),
              itemId: `pli_${"1".repeat(24)}`,
              title: "The owner's message",
              startsTurn: true,
              now: new Date().toISOString(),
            }),
          { now: new Date().toISOString(), providerSessionDigest: digest(agentId) },
        ),
      ),
    /** The agent's turn for a record begins. */
    turn: (agentId: string, record: WorkRecord) =>
      store((storage) =>
        recordWorkCalled(storage, record, {
          now: new Date().toISOString(),
          providerSessionDigest: digest(agentId),
        }),
      ),
    committed: async (text: string) => {
      await writeFile(resolve(root, "work.txt"), text);
      await git("add", ".");
      await git("commit", "-q", "-m", text);
      return git("rev-parse", "HEAD");
    },
  };
}

export type Setup = Awaited<ReturnType<typeof setup>>;

/** Work of Juno's, which the owner asked for, given to Orin; Orin's turn for it runs. */
export async function given(at: Setup, ...extra: string[]): Promise<WorkRecord> {
  await at.owner(at.juno);
  const assigned = await at.run(
    at.juno,
    "assign",
    "--to",
    at.orin,
    "--title",
    "Write the parser",
    "--done-when",
    "Its tests pass",
    "--parent",
    ROOT,
    ...extra,
  );
  expect(assigned.code, assigned.text).toBe(0);
  await at.turn(at.orin, assigned.record!);
  return assigned.record!;
}

export interface Own {
  git(...args: string[]): Promise<string>;
  /** A commit in the worker's own worktree. */
  commit(text: string): Promise<string>;
  /** A commit someone else made, in the main checkout. */
  others(text: string): Promise<string>;
}

/** A setup whose agents have a worktree to commit in, removed at the end. */
export async function inWorktree(use: (at: Setup, own: Own) => Promise<void>): Promise<void> {
  const at = await setup();
  const worktree = resolve(at.root, "..", `${basename(at.root)}-own`);
  await at.git("worktree", "add", "-q", "-b", "lervo/session-fixture", worktree);
  const git = async (...args: string[]) => {
    const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    return (await execute("git", ["-C", worktree, ...who, ...args])).stdout.trim();
  };
  try {
    await use(at, {
      git,
      others: at.committed,
      commit: async (text) => {
        await writeFile(resolve(worktree, "own.txt"), text);
        await git("add", ".");
        await git("commit", "-q", "-m", text);
        return git("rev-parse", "HEAD");
      },
    });
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
}
