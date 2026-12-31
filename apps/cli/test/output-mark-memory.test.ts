// Output its tool could not mark, told by what tags covered elsewhere in the repository (ADR-0926).
import { spawn } from "node:child_process";
import { once } from "node:events";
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
/** Each holds an output directory its tool made itself, so it is tagged. */
let tagged: readonly [string, string];
beforeEach(async () => {
  fixture = await claimFixture();
  await appendFile(resolve(fixture.repository, ".git/info/exclude"), "/out*/\n");
  const third = await fixture.startConversation("Output", "Remi");
  tagged = [fixture.first.worktree, third.worktree];
  for (const worktree of tagged) {
    await output(resolve(worktree, "out"), ["debug", "wheels"]);
    await writeFile(resolve(worktree, "out/CACHEDIR.TAG"), TAG);
  }
});
afterEach(() => fixture.cleanup());

const removeTagged = () =>
  Promise.all(tagged.map((worktree) => rm(resolve(worktree, "out"), { recursive: true })));

it("clears an untagged directory that holds only what tags covered, also once they are gone", async () => {
  const { second } = fixture;
  await boundHostRestingOutput(LOOK);
  await removeTagged();
  await output(resolve(second.worktree, "out"), ["debug"]);

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 1, unread: 0, failed: 0 });
  expect(await stands(second.worktree, "out")).toBe(false);
}, 60_000);

it("clears one also while a process works in the worktree around it", async () => {
  const { second } = fixture;
  await boundHostRestingOutput(LOOK);
  await output(resolve(second.worktree, "out"), ["debug"]);
  const working = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    cwd: second.worktree,
    stdio: "ignore",
  });
  await once(working, "spawn");
  try {
    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 3, inUse: 0, unread: 0 });
  } finally {
    working.kill();
    await once(working, "exit");
  }
  expect(await stands(second.worktree, "out")).toBe(false);
}, 60_000);

it("keeps a name that stood in the tagged directory of one worktree, however often it was seen", async () => {
  const { second } = fixture;
  await writeFile(resolve(tagged[0], "out/notes.txt"), "put here by hand");
  await boundHostRestingOutput(LOOK);
  await boundHostRestingOutput(LOOK);
  await removeTagged();
  await output(resolve(second.worktree, "out"), ["debug"]);
  await writeFile(resolve(second.worktree, "out/notes.txt"), "only here");

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, failed: 0 });
  expect(await stands(second.worktree, "out/notes.txt")).toBe(true);
}, 60_000);

it("learns nothing from a directory its installer marked without a tag", async () => {
  const { repository, second } = fixture;
  await appendFile(resolve(repository, ".git/info/exclude"), "node_modules/\n");
  for (const worktree of tagged) {
    await output(resolve(worktree, "node_modules"), ["debug"]);
    await writeFile(resolve(worktree, "node_modules/.package-lock.json"), "{}");
    await writeFile(resolve(worktree, "package.json"), "{}");
    await git(worktree, "add", "package.json");
  }
  await boundHostRestingOutput(LOOK);
  await output(resolve(second.worktree, "node_modules"), ["debug"]);

  // The two tagged directories and the two marked ones.
  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 4, failed: 0 });
  expect(await stands(second.worktree, "node_modules/debug/built")).toBe(true);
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

    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 2, failed: 0 });
    for (const part of ["debug", "wheels"])
      expect(await stands(second.worktree, path, part, "built")).toBe(true);
  },
  60_000,
);

it("knows no untagged output from a memory that does not read", async () => {
  const { repository, second } = fixture;
  await boundHostRestingOutput(LOOK);
  await removeTagged();
  await output(resolve(second.worktree, "out"), ["debug"]);
  await writeFile(resolve(repository, ".git/lervo-output-marks.json"), "{");

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, unread: 0 });
  expect(await stands(second.worktree, "out/debug/built")).toBe(true);
}, 60_000);
