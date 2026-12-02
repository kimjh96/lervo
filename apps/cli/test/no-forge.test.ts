import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");
const SOURCES = [
  "apps/cli/src",
  "packages/repository-knowledge/src",
  "packages/repository-knowledge-runtime/src",
];
/** What starts `gh` or asks a remote. A type import runs nothing. */
const ASKS = [
  /import (?!type)[^;]*from "\.\/knowledge-publication-github-cli\.js"/u,
  /import (?!type)[^;]*from "\.\/gh-executable\.js"/u,
  /"gh"/u,
  /["']ls-remote["']/u,
  /api\.github\.com/u,
];
/**
 * Who may: publishing knowledge and moving it to the store (both go with ADR-0687), the sweep of
 * finished conversations (until it reads work records, ADR-0700), and the check for a new version.
 */
const MAY = [
  /^packages\/repository-knowledge-runtime\/src\/knowledge-publication-/u,
  /^packages\/repository-knowledge-runtime\/src\/knowledge-store-migration-/u,
  /^apps\/cli\/src\/conversation-sweep/u,
  /^apps\/cli\/src\/gh-executable\.ts$/u,
  /^apps\/cli\/src\/service-tool-directories\.ts$/u,
  /^apps\/cli\/src\/host-(?:release-source|follow)/u,
  // Names git subcommands to count their cost; it runs none.
  /^packages\/repository-knowledge\/src\/process-cost-observation\.ts$/u,
];

describe("what may ask GitHub (ADR-0700)", () => {
  it("is nothing in agents' work or memory", async () => {
    const asking: string[] = [];
    for (const directory of SOURCES)
      for (const name of await readdir(resolve(ROOT, directory))) {
        const path = `${directory}/${name}`;
        if (!name.endsWith(".ts") || MAY.some((allowed) => allowed.test(path))) continue;
        const source = await readFile(resolve(ROOT, path), "utf8");
        if (ASKS.some((pattern) => pattern.test(source))) asking.push(path);
      }
    expect(asking).toEqual([]);
  });
});
