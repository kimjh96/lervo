// Output its tool could not mark, told by what a tag covered elsewhere in the repository (ADR-0925).
import { access, appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { boundHostRestingOutput } from "../src/resting-output-host.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

const TAG = "Signature: 8a477f597d28d172789f06886806bc55\n";
/** Everything at rest goes, and nothing needs to have rested. */
const ALL = { boundBytes: 0, restMs: 0 };
/** Looks at every place and clears nothing. */
const LOOK = { boundBytes: Number.POSITIVE_INFINITY, restMs: 0 };

const stands = (...path: string[]) =>
  access(resolve(...path)).then(
    () => true,
    () => false,
  );

async function output(directory: string, parts: readonly string[]): Promise<void> {
  for (const part of parts) {
    await mkdir(resolve(directory, part), { recursive: true });
    await writeFile(resolve(directory, part, "built"), "x".repeat(10_000));
  }
}

let fixture: ClaimFixture;
beforeEach(async () => {
  fixture = await claimFixture();
  await appendFile(resolve(fixture.repository, ".git/info/exclude"), "/out*/\n");
  // The tool made this one itself, so it tagged it.
  const tagged = resolve(fixture.first.worktree, "out");
  await output(tagged, ["debug", "wheels"]);
  await writeFile(resolve(tagged, "CACHEDIR.TAG"), TAG);
});
afterEach(() => fixture.cleanup());

it("clears an untagged directory that holds only what a tag covered, also once the tag is gone", async () => {
  const { first, second } = fixture;
  await boundHostRestingOutput(LOOK);
  await rm(resolve(first.worktree, "out"), { recursive: true });
  await output(resolve(second.worktree, "out"), ["debug"]);

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 1, unread: 0, failed: 0 });
  expect(await stands(second.worktree, "out")).toBe(false);
}, 60_000);

const KEPT: readonly [string, string, (worktree: string) => Promise<unknown>][] = [
  [
    "holds one entry no tag covered",
    "out",
    (worktree) => writeFile(resolve(worktree, "out/notes.txt"), "only here"),
  ],
  [
    "holds another repository",
    "out",
    (worktree) => git(worktree, "init", "-q", resolve(worktree, "out/debug/repo")),
  ],
  ["stands at a path no tag was found at", "out-other", () => Promise.resolve()],
];

it.each(KEPT)(
  "keeps an untagged directory whole when it %s",
  async (_why, path, change) => {
    const { second } = fixture;
    await boundHostRestingOutput(LOOK);
    await output(resolve(second.worktree, path), ["debug", "wheels"]);
    await change(second.worktree);

    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 1, failed: 0 });
    for (const part of ["debug", "wheels"])
      expect(await stands(second.worktree, path, part, "built")).toBe(true);
  },
  60_000,
);

it("knows no untagged output from a memory that does not read", async () => {
  const { repository, first, second } = fixture;
  await boundHostRestingOutput(LOOK);
  await rm(resolve(first.worktree, "out"), { recursive: true });
  await output(resolve(second.worktree, "out"), ["debug"]);
  await writeFile(resolve(repository, ".git/lervo-output-marks.json"), "{");

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, unread: 0 });
  expect(await stands(second.worktree, "out/debug/built")).toBe(true);
}, 60_000);
