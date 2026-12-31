// What a check of committed text says when it could not go on, after a turn's end and after a
// served call. Its hook has answered by then, so nobody else would tell.
import { mkdtemp, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { readWrittenRecord } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { terminalContextLateErrorLine } from "../src/terminal-context-late-error.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { resolveTerminalRoots } from "../src/terminal-roots.js";
import { noteReachedCheckouts } from "../src/terminal-turn-reached-checkouts.js";
import { startWrittenCheck } from "../src/written-check.js";
import { writtenTextAtStop } from "../src/written-text-stop.js";
import { write } from "./knowledge-store-fixture.js";
import {
  broken,
  commit,
  now,
  openAsk,
  recordsOf,
  removedAfterTest,
  repository,
  session,
  useWrittenBreaksHome,
} from "./written-breaks-fixture.js";

useWrittenBreaksHome();

/** A checkout no check has looked at, where the kept notes of another session are damaged. */
async function damagedNotes() {
  const root = await realpath(await repository());
  await write(root, ".lervo/data/events.sqlite", "");
  await noteReachedCheckouts({
    provider: "claude",
    providerSessionId: "session-2",
    workingDirectory: root,
    calls: [{ kind: "action", action: "commit", directory: root }],
    now: new Date(),
  });
  await commit(root, "wait(500);");
  const notes = resolve(root, ".lervo/state/terminal-integration/turn-reached");
  for (const name of await readdir(notes)) await writeFile(resolve(notes, name), '{"at":"20');
  return root;
}
const errors = () => {
  const said: string[] = [];
  return { said, stderr: (line: string) => void said.push(line) };
};
const UNCHECKED = "written_commits_unchecked (reached_notes_damaged): ";

describe("a check of committed text that could not go on (ADR-1156)", () => {
  it("is said after a turn's end, by a code the host's log keeps", async () => {
    const root = await damagedNotes();
    const { said, stderr } = errors();
    const io = { cwd: root, answer: () => undefined, stderr };
    await writtenTextAtStop(io, session.provider, session.providerSessionId, openAsk, false);
    await expect.poll(() => said, { timeout: 5_000 }).toHaveLength(1);
    expect(said[0]).toContain(UNCHECKED);
    expect(terminalContextLateErrorLine("stop", said[0]!).contextServerLateError).toEqual({
      kind: "stop",
      code: "written_commits_unchecked",
      causes: ["reached_notes_damaged"],
    });
    expect(await readWrittenRecord(root, root)).toBeNull();
  });

  it("is said after a served call", async () => {
    const root = await damagedNotes();
    const { said, stderr } = errors();
    await answerKnowledgeHook(
      {
        event: "PreToolUse",
        providerSessionId: session.providerSessionId,
        toolName: "Bash",
        toolInput: { command: "ls" },
        toolUseId: "toolu_1",
        workingDirectory: root,
      },
      session.provider,
      { cwd: root, stdout: () => undefined, answer: () => undefined, stderr },
      now,
      process.env,
      undefined,
      openAsk,
    );
    const unchecked = () => said.filter((line) => line.startsWith(UNCHECKED));
    await expect.poll(unchecked, { timeout: 5_000 }).toHaveLength(1);
  });

  it("is said of the commits and of the answers apart", async () => {
    const { root, checkout } = await broken();
    for (const name of await readdir(recordsOf(root)))
      if (name.endsWith(".json")) await writeFile(resolve(recordsOf(root), name), "{");
    const { said, stderr } = errors();
    expect(await startWrittenCheck(Promise.resolve(checkout), session, openAsk, stderr)).toBe(
      "failed",
    );
    expect(said.map((line) => line.split(" ")[0]).toSorted()).toEqual([
      "written_answers_unreviewed",
      "written_commits_unchecked",
    ]);
  });

  it("says nothing of a folder that is in no Lervo project", async () => {
    const folder = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-no-project-")));
    removedAfterTest(folder);
    const { said, stderr } = errors();
    expect(await startWrittenCheck(resolveTerminalRoots(folder), session, openAsk, stderr)).toBe(
      "failed",
    );
    expect(said).toEqual([]);
  });
});
