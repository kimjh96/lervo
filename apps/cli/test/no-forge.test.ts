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
  /import (?!type)[^;]*from "\.\/github-cli-runner\.js"/u,
  /"gh"/u,
  /["']ls-remote["']/u,
  /api\.github\.com/u,
];
/**
 * Who may: the one `gh` runner and moving knowledge to the store (ADR-0708 retired publication),
 * and the check for a new version.
 */
const MAY = [
  /^packages\/repository-knowledge-runtime\/src\/github-cli-runner\.ts$/u,
  /^packages\/repository-knowledge-runtime\/src\/knowledge-store-migration-/u,
  /^apps\/cli\/src\/service-tool-directories\.ts$/u,
  /^apps\/cli\/src\/host-(?:release-source|follow)/u,
  // Names git subcommands to count their cost; it runs none.
  /^packages\/repository-knowledge\/src\/process-cost-git-command\.ts$/u,
  // The resident reads the day's CI jobs for the daily rule report, like host-follow a resident
  // observation; no work record, turn, or memory reads or waits for it (ADR-0785, ADR-0959).
  /^packages\/repository-knowledge-runtime\/src\/owner-rule-ci-forge\.ts$/u,
  // The resident reads the checks of commits whose push has settled, in the background, and writes
  // what failed as the pusher's lesson; no agent is called, no record moves, and nothing waits for
  // it (ADR-0896, which amends ADR-0700).
  /^packages\/repository-knowledge-runtime\/src\/check-forge\.ts$/u,
];

describe("what may ask GitHub (ADR-0700)", () => {
  it("is nothing agents' work or memory waits for", async () => {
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
