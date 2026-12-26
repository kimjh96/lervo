import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { knowledgeRuleScopeTextSearchAt } from "../src/knowledge-rule-scope-text-search.js";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repositoryWith(files: Record<string, string>) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-scope-search-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  const git = async (...args: string[]) => (await run("git", ["-C", root, ...args])).stdout.trim();
  await git("init", "-q");
  await git("add", ".");
  await git(
    ...["-c", "user.name=Lervo", "-c", "user.email=lervo@example.invalid"],
    ...["commit", "-q", "-m", "files"],
  );
  return { root, head: await git("rev-parse", "HEAD") };
}

describe("finding a proposal's texts in a commit (ADR-1010)", () => {
  it("counts matching lines by file, literally and with letter case, whatever the file is called", async () => {
    const odd = "src/line\nbreak:1.ts";
    const { root, head } = await repositoryWith({
      "src/a.ts": "Lervo could not a.b\nLervo could not\nlervo could not\n",
      [odd]: "Lervo could not\n",
      "src/b.ts": "aXb\n",
    });
    const find = knowledgeRuleScopeTextSearchAt(root, head);
    const found = await find(["Lervo could not", "a.b", "nowhere"]);
    expect(found).toHaveLength(3);
    expect(found).toEqual(
      expect.arrayContaining([
        { text: "Lervo could not", path: "src/a.ts", lines: 2 },
        { text: "Lervo could not", path: odd, lines: 1 },
        // The dot is a dot, so src/b.ts does not match.
        { text: "a.b", path: "src/a.ts", lines: 1 },
      ]),
    );
  });

  it("reads the commit and not the working tree, and takes a text that looks like an option", async () => {
    const { root, head } = await repositoryWith({ "a.ts": "--json\n" });
    await writeFile(resolve(root, "a.ts"), "changed\n");
    expect(await knowledgeRuleScopeTextSearchAt(root, head)(["--json", "changed"])).toEqual([
      { text: "--json", path: "a.ts", lines: 1 },
    ]);
  });

  it.each(["color.ui", "color.grep"])(
    "finds the same texts when the user has Git always color its output (%s)",
    async (setting) => {
      const { root, head } = await repositoryWith({ "src/a.ts": "Lervo could not\n" });
      await run("git", ["-C", root, "config", setting, "always"]);
      expect(await knowledgeRuleScopeTextSearchAt(root, head)(["Lervo could not"])).toEqual([
        { text: "Lervo could not", path: "src/a.ts", lines: 1 },
      ]);
    },
  );

  it("rejects when Git fails, and searches a found text once", async () => {
    const { root, head } = await repositoryWith({ "a.ts": "text\n" });
    await expect(knowledgeRuleScopeTextSearchAt(root, "0".repeat(40))(["text"])).rejects.toThrow();
    const find = knowledgeRuleScopeTextSearchAt(root, head);
    const first = await find(["text"]);
    await rm(resolve(root, ".git"), { recursive: true });
    expect(await find(["text"])).toEqual(first);
    // Another text needs Git, which is gone: a failure, never nothing found.
    await expect(find(["other"])).rejects.toThrow();
  });
});
