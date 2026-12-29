import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  MAXIMUM_ALONE_REASON_LENGTH,
  UNLINKED_BACKLOG_PATH,
  updateUnlinkedBacklog,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { runKnowledgeUnlinked } from "../src/knowledge-unlinked-command.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const FIRST = "docs/specifications/first.md";
const SECOND = "docs/specifications/second.md";
const ITEM = `pli_${"a".repeat(24)}`;

async function repository() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lervo-unlinked-command-")));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q", "-b", "main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unlinkedcommand" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write(FIRST, "# First\n");
  await write(SECOND, "# Second\n");
  const command = async (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runKnowledgeUnlinked(args, {
      cwd: root,
      stdout: (text: string) => out.push(text),
      stderr: (text: string) => err.push(text),
    } as Parameters<typeof runKnowledgeUnlinked>[1]);
    return { code, out: out.join(""), err: err.join("") };
  };
  return { root, write, command };
}

describe("lervo knowledge unlinked (ADR-1108)", () => {
  it("lists what the open record asks about, what waits, and what stands alone", async () => {
    const { root, command, write } = await repository();
    await updateUnlinkedBacklog(root, (backlog) => ({
      ...backlog,
      batch: { itemId: ITEM, paths: [FIRST] },
    }));
    expect(JSON.parse((await command("--json")).out)).toEqual({
      schemaVersion: 1,
      itemId: ITEM,
      batch: [FIRST],
      waiting: [SECOND],
      alone: [],
    });
    expect((await command("alone", SECOND, "--reason", "Opened by\n its address")).code).toBe(0);
    const { out } = await command();
    expect(out).toContain(`Asked by ${ITEM}: 1 still open.\n  ${FIRST}\n`);
    expect(out).toContain(`Alone for a stated reason: 1.\n  ${SECOND}: Opened by its address\n`);
    // A link the agent just wrote counts before anything is committed.
    await write("docs/specifications/README.md", "# Docs\n\n[First](first.md)\n");
    expect(JSON.parse((await command("--json")).out)).toMatchObject({ batch: [], waiting: [] });
  });

  it("keeps no reason for a document that is linked or not there", async () => {
    const { command } = await repository();
    const { code, err } = await command("alone", "docs/none.md", "--reason", "Why");
    expect(code).toBe(1);
    expect(err).toContain("document_not_unlinked");
  });

  it.each([
    [["alone", FIRST]],
    [["alone", "--reason", "Why"]],
    [["alone", FIRST, SECOND, "--reason", "Why"]],
    [["alone", FIRST, "--reason", "x".repeat(MAXIMUM_ALONE_REASON_LENGTH + 1)]],
    [["other"]],
    [["--reason", "Why"]],
  ])("refuses %j as a wrong command line", async (args) => {
    const { command } = await repository();
    const { code, err } = await command(...args);
    expect(code).toBe(1);
    expect(err).toContain("lervo knowledge unlinked alone <path> --reason <text>");
  });

  it("says that it could not read the state, and lists nothing by it", async () => {
    const { command, write } = await repository();
    await write(UNLINKED_BACKLOG_PATH, "{");
    const { code, out, err } = await command();
    expect([code, out]).toEqual([1, ""]);
    expect(err).toContain("unlinked_backlog_content_invalid");
  });
});
