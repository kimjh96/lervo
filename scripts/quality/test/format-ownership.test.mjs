import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  frozenFormatListProblems,
  lervoLifecycleOwnedFormatPaths,
} from "../lib/format-ownership.mjs";
import { frozenFormatEntriesIn } from "../lib/frozen-format-list.mjs";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function fixture(content) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-format-ownership-"));
  roots.push(root);
  const directory = resolve(root, ".lervo/knowledge/document-normalizations/ab");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "record.yaml"), content, "utf8");
  return root;
}

describe("formatter ownership", () => {
  it("keeps Markdown enabled and routes formatting through the ownership-aware wrapper", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../../..");
    const ignore = await readFile(resolve(repositoryRoot, ".prettierignore"), "utf8");
    const manifest = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
    expect(ignore).not.toContain("**/*.md");
    expect(manifest.scripts.format).toBe("node scripts/quality/run-prettier.mjs --write");
    expect(manifest.scripts["format:check"]).toBe("node scripts/quality/run-prettier.mjs --check");
  });

  it("derives exact lifecycle-owned outputs without excluding unrelated Markdown", async () => {
    const root = await fixture(
      "schemaVersion: 1\noutputs:\n  - path: docs/reviewed.md\n  - path: docs/reviewed/detail.md\n",
    );
    expect([...(await lervoLifecycleOwnedFormatPaths(root))].sort()).toEqual([
      "docs/reviewed.md",
      "docs/reviewed/detail.md",
    ]);
  });

  it("requires explicit reviewed byte ownership on version-2 records", async () => {
    const root = await fixture(
      "schemaVersion: 2\nbyteOwnership:\n  owner: reviewer\n  rewritePolicy: reviewed_exact\noutputs:\n  - path: docs/reviewed.md\n",
    );
    expect([...(await lervoLifecycleOwnedFormatPaths(root))]).toEqual(["docs/reviewed.md"]);
    const invalid = await fixture(
      "schemaVersion: 2\nbyteOwnership:\n  owner: reviewer\n  rewritePolicy: repository_tool\noutputs:\n  - path: docs/reviewed.md\n",
    );
    await expect(lervoLifecycleOwnedFormatPaths(invalid)).rejects.toThrow(
      "Invalid Lervo normalization ownership record",
    );
  });

  it("projects generated and shared-block registry ownership for every rewriter adapter", async () => {
    const root = await fixture("schemaVersion: 1\noutputs:\n  - path: docs/reviewed.md\n");
    const directory = resolve(root, ".lervo/documents");
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, "doc_generated.yaml"),
      "schemaVersion: 1\nrecord:\n  path: docs/generated.md\n  ownership:\n    mode: lervo_generated\n",
    );
    await writeFile(
      resolve(directory, "doc_shared.yaml"),
      "schemaVersion: 1\nrecord:\n  path: AGENTS.md\n  ownership:\n    mode: managed_blocks\n",
    );
    await writeFile(
      resolve(directory, "doc_user.yaml"),
      "schemaVersion: 1\nrecord:\n  path: README.md\n  ownership:\n    mode: user\n",
    );
    expect([...(await lervoLifecycleOwnedFormatPaths(root))].sort()).toEqual([
      "AGENTS.md",
      "docs/generated.md",
      "docs/reviewed.md",
    ]);
  });

  it("fails closed on unsafe or malformed lifecycle ownership", async () => {
    const root = await fixture("schemaVersion: 1\noutputs:\n  - path: ../outside.md\n");
    await expect(lervoLifecycleOwnedFormatPaths(root)).rejects.toThrow(
      "Unsafe Lervo normalization output path",
    );
  });

  it("fails a missing normalization folder while the repository holds its knowledge (B2)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-format-ownership-"));
    roots.push(root);
    await expect(lervoLifecycleOwnedFormatPaths(root)).rejects.toThrow("is missing");
  });

  it("reads the frozen list in store mode and keeps it shrinking", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-format-ownership-"));
    roots.push(root);
    await mkdir(resolve(root, ".lervo/knowledge"), { recursive: true });
    await mkdir(resolve(root, "docs"), { recursive: true });
    await writeFile(
      resolve(root, ".lervo/knowledge/policy.yaml"),
      "schemaVersion: 1\nknowledge:\n  authority: store\n",
    );
    await writeFile(resolve(root, "docs/kept.md"), "# Kept\n");
    await writeFile(
      resolve(root, ".prettierignore"),
      [
        "node_modules/",
        "# lervo:begin knowledge-format-frozen schema=1",
        "/docs/kept.md",
        "/docs/gone.md",
        "# lervo:end knowledge-format-frozen",
        "",
      ].join("\n"),
    );
    expect([...(await lervoLifecycleOwnedFormatPaths(root))].sort()).toEqual([
      "docs/gone.md",
      "docs/kept.md",
    ]);
    expect(await frozenFormatListProblems(root, async () => ["docs/kept.md"])).toEqual([
      "docs/kept.md changed but is still in the frozen list; delete its line, or record its new bytes' hash above it.",
      "docs/gone.md is in the frozen list but no longer exists; delete its line.",
    ]);
    // The cleanup pull request writes the list: a base without the block lists nothing yet, so
    // the documents whose links it rewrote stay listed as it leaves them.
    expect(
      await frozenFormatListProblems(
        root,
        async () => ["docs/kept.md"],
        async () => null,
      ),
    ).toEqual(["docs/gone.md is in the frozen list but no longer exists; delete its line."]);
    // After that, the list only shrinks.
    expect(
      await frozenFormatListProblems(
        root,
        async () => [],
        async () => ["docs/gone.md"],
      ),
    ).toEqual([
      "docs/kept.md was added to the frozen list, which only shrinks; delete its line.",
      "docs/gone.md is in the frozen list but no longer exists; delete its line.",
    ]);
  });

  it("keeps a changed path frozen while its schema 2 hash names its new bytes", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-format-ownership-"));
    roots.push(root);
    await mkdir(resolve(root, ".lervo/knowledge"), { recursive: true });
    await mkdir(resolve(root, "docs"), { recursive: true });
    await writeFile(
      resolve(root, ".lervo/knowledge/policy.yaml"),
      "schemaVersion: 1\nknowledge:\n  authority: store\n",
    );
    const applied = "*  Not   formatted\n";
    await writeFile(resolve(root, "docs/applied.md"), applied);
    await writeFile(resolve(root, "docs/edited.md"), "# Edited\n");
    const hash = `sha256:${createHash("sha256").update(applied).digest("hex")}`;
    const stale = `sha256:${"0".repeat(64)}`;
    const block = [
      "# lervo:begin knowledge-format-frozen schema=2",
      "# Lervo-managed.",
      `# ${hash}`,
      "/docs/applied.md",
      `# ${stale}`,
      "/docs/edited.md",
      "# lervo:end knowledge-format-frozen",
      "",
    ].join("\n");
    await writeFile(resolve(root, ".prettierignore"), block);
    expect(frozenFormatEntriesIn(block)).toEqual([
      { path: "docs/applied.md", contentHash: hash },
      { path: "docs/edited.md", contentHash: stale },
    ]);
    // The base listed both in schema 1; a hash names one path's new bytes, the other's is stale.
    expect(
      await frozenFormatListProblems(
        root,
        async () => ["docs/applied.md", "docs/edited.md", ".prettierignore"],
        async () => ["docs/applied.md", "docs/edited.md"],
      ),
    ).toEqual([
      "docs/edited.md changed but is still in the frozen list; delete its line, or record its new bytes' hash above it.",
    ]);
    // Prettier still skips the listed path, as in schema 1.
    expect([...(await lervoLifecycleOwnedFormatPaths(root))].sort()).toEqual([
      "docs/applied.md",
      "docs/edited.md",
    ]);
  });
});
