import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

const script = resolve(import.meta.dirname, "../check-instruction-bridges.mjs");
const hash = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const roots = [];

async function repository({ agents, canonicalHash, targetPath = "CLAUDE.md" }) {
  const root = await mkdtemp(join(tmpdir(), "lervo-bridges-"));
  roots.push(root);
  const claude = "@AGENTS.md\n";
  await writeFile(join(root, "AGENTS.md"), agents);
  await writeFile(join(root, "CLAUDE.md"), claude);
  const records = join(root, ".lervo/knowledge/instruction-bridges/bc");
  await mkdir(records, { recursive: true });
  await writeFile(
    join(records, "kbridge_test.yaml"),
    [
      "canonical:",
      `  contentHash: ${canonicalHash}`,
      "  path: AGENTS.md",
      "target:",
      `  contentHash: ${hash(claude)}`,
      `  path: ${targetPath}`,
      "",
    ].join("\n"),
  );
  return root;
}

const check = (root) => spawnSync(process.execPath, [script, root], { encoding: "utf8" });

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("instruction bridge binding check", () => {
  it("passes a record that binds the current bytes", async () => {
    const result = check(await repository({ agents: "rules\n", canonicalHash: hash("rules\n") }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /match \(1 record\)/u);
  });

  it("fails a changed AGENTS.md and names the hash the record needs", async () => {
    const result = check(
      await repository({ agents: "new rules\n", canonicalHash: hash("old rules\n") }),
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /AGENTS\.md changed/u);
    assert.ok(result.stderr.includes(`set canonical.contentHash to ${hash("new rules\n")}`));
  });

  it("refuses a bound path outside the repository", async () => {
    const result = check(
      await repository({
        agents: "rules\n",
        canonicalHash: hash("rules\n"),
        targetPath: "../CLAUDE.md",
      }),
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /target\.path \.\.\/CLAUDE\.md is outside the repository/u);
  });

  it("passes a repository with no bridge records", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-bridges-"));
    roots.push(root);
    const result = check(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /match \(0 records\)/u);
  });
});
