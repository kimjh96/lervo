import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { lintKnowledgeStoreMode } from "../src/knowledge-store-lint.js";
import { withKnowledgeFrozenList } from "../src/knowledge-store-migration-cleanup.js";

const roots: string[] = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function repository(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-store-lint-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const store = { knowledge: { authority: "store" as const } };

describe("store-mode knowledge lint", () => {
  it("checks nothing while the repository holds its knowledge", async () => {
    const root = await repository({ "docs/instructions/generated/rule_x.md": "# x\n" });
    expect(await lintKnowledgeStoreMode(root, {})).toEqual([]);
  });

  it("fails a moved item that reappears and a missing frozen list", async () => {
    const root = await repository({
      "docs/instructions/generated/rule_x.md": "# x\n",
      ".lervo/knowledge/history-acceptance.json": "{}\n",
    });
    expect(
      (await lintKnowledgeStoreMode(root, store)).map((issue) => [issue.code, issue.path]),
    ).toEqual([
      ["knowledge_moved_item_reappeared", "docs/instructions/generated/rule_x.md"],
      ["knowledge_moved_item_reappeared", ".lervo/knowledge/history-acceptance.json"],
      ["knowledge_frozen_list_missing", ".prettierignore"],
    ]);
  });

  it("fails a frozen path that no longer exists and passes a current list", async () => {
    const root = await repository({
      "docs/kept.md": "# kept\n",
      ".prettierignore": withKnowledgeFrozenList("", ["docs/kept.md", "docs/gone.md"]),
    });
    expect(await lintKnowledgeStoreMode(root, store)).toEqual([
      expect.objectContaining({ code: "knowledge_frozen_list_stale", target: "docs/gone.md" }),
    ]);
    await writeFile(join(root, ".prettierignore"), withKnowledgeFrozenList("", ["docs/kept.md"]));
    expect(await lintKnowledgeStoreMode(root, store)).toEqual([]);
  });
});
