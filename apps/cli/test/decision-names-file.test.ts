import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { decisionNamesFile } from "../src/decision-names-file.js";
import { before, checkout, RECORD } from "./decision-status-fixture.js";

const NAMES = ".git/lervo/decision-names.json";

describe("where the numbered documents are kept (ADR-0995)", () => {
  it("shares one list between the worktrees of a repository, outside its content", async () => {
    const { root, git } = await checkout();
    expect(await before(root, "git push")).toContain(RECORD);
    const text = await readFile(resolve(root, NAMES), "utf8");
    expect(JSON.parse(text)).toEqual({ commit: git("rev-parse", "HEAD"), paths: [RECORD] });
    const linked = resolve(root, "../", `${root.split("/").at(-1)!}-linked`);
    git("worktree", "add", "-q", "--detach", linked);
    try {
      expect(await decisionNamesFile(linked).read()).toBe(text);
      await decisionNamesFile(linked).write("next");
      expect(await decisionNamesFile(root).read()).toBe("next");
    } finally {
      git("worktree", "remove", "--force", linked);
    }
    expect(git("status", "--porcelain")).toBe("");
  });

  it("reads null before the first check, and leaves no draft when it cannot replace the file", async () => {
    const { root } = await checkout();
    expect(await decisionNamesFile(root).read()).toBeNull();
    await mkdir(resolve(root, NAMES), { recursive: true });
    await expect(decisionNamesFile(root).write("next")).rejects.toThrow();
    expect(await readdir(resolve(root, ".git/lervo"))).toEqual(["decision-names.json"]);
  });

  it("names the record, and says that the list could not be kept", async () => {
    const { root } = await checkout();
    await mkdir(resolve(root, NAMES), { recursive: true });
    const text = await before(root, "git push");
    expect(text).toContain(`- ${RECORD}: src/wait.ts cites it.`);
    expect(text).toMatch(/^\[decision_names_unkept\] .*decision-names\.json/mu);
  });

  it("names the record though the kept list does not read", async () => {
    const { root } = await checkout();
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    await writeFile(resolve(root, NAMES), "{");
    const text = await before(root, "git push");
    expect(text).toContain(`- ${RECORD}: src/wait.ts cites it.`);
    expect(text).not.toContain("decision_names_unkept");
  });
});
