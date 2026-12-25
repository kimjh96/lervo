import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runHostCommand } from "../src/host-command.js";
import {
  installedLedgerFold,
  keepHostLedgerFolds,
  ledgerFoldLines,
  type HostLedgerFoldPorts,
} from "../src/host-ledger-folds.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** A package root whose `dist/bin.js` is `source`, as an install lays it out. */
async function installed(source: string): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lervo-ledger-folds-")));
  directories.push(root);
  await mkdir(join(root, "dist"));
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(root, "dist", "bin.js"), source);
  await chmod(join(root, "dist", "bin.js"), 0o755);
  return root;
}

const ports = (overrides: Partial<HostLedgerFoldPorts>): HostLedgerFoldPorts => ({
  listRepositories: async () => ["/one", "/two", "/three"],
  repositoryHeld: async () => false,
  run: async () => ({ fold: "kept" }),
  elapsed: () => 0,
  ...overrides,
});

describe("keepHostLedgerFolds", () => {
  it("runs the new install for each repository, one at a time, and leaves a held one alone", async () => {
    const calls: string[] = [];
    const keep = keepHostLedgerFolds(
      ports({
        repositoryHeld: async (root) => root === "/two",
        run: async (executable, root) => {
          calls.push(`start ${executable} ${root}`);
          await Promise.resolve();
          calls.push(`end ${root}`);
          return { fold: "kept" };
        },
      }),
    );
    expect(await keep("/install")).toEqual({
      status: "ran",
      repositories: [
        { repositoryRoot: "/one", fold: "kept" },
        { repositoryRoot: "/two", fold: "skipped", reason: "repository_owner_hold" },
        { repositoryRoot: "/three", fold: "kept" },
      ],
    });
    expect(calls).toEqual([
      "start /install/dist/bin.js /one",
      "end /one",
      "start /install/dist/bin.js /three",
      "end /three",
    ]);
  });

  it("shares one time limit and names each repository it did not reach", async () => {
    let elapsed = 0;
    const limits: number[] = [];
    const keep = keepHostLedgerFolds(
      ports({
        elapsed: () => elapsed,
        run: async (_executable, _root, limit) => {
          limits.push(limit);
          elapsed += limits.length === 1 ? 100_000 : limit;
          return { fold: "kept" };
        },
      }),
    );
    expect(await keep("/install")).toMatchObject({
      repositories: [
        { fold: "kept" },
        { fold: "kept" },
        { repositoryRoot: "/three", fold: "skipped", reason: "work_ledger_fold_time_limit" },
      ],
    });
    expect(limits[1]).toBe(limits[0]! - 100_000);
  });

  it("reports a failure per repository, or why it tried none, and never throws", async () => {
    const failure = Object.assign(new Error("no"), { code: "EACCES" });
    const failing = await keepHostLedgerFolds(
      ports({
        listRepositories: async () => ["/one", "/two"],
        run: async (_executable, root) => {
          if (root === "/one") throw failure;
          return { fold: "current" };
        },
      }),
    )("/install");
    expect(failing).toMatchObject({
      repositories: [{ reason: "work_ledger_fold_failed:EACCES" }, { fold: "current" }],
    });
    expect(ledgerFoldLines(failing)).toEqual([
      "work ledger fold of /one: not kept (work_ledger_fold_failed:EACCES)",
    ]);
    const unread = await keepHostLedgerFolds(
      ports({ listRepositories: () => Promise.reject(failure) }),
    )("/install");
    expect(unread).toEqual({
      status: "skipped",
      reason: "repositories_unreadable",
      detail: "EACCES",
    });
    expect(ledgerFoldLines(unread)).toEqual([
      "work ledger folds: not kept (repositories_unreadable: EACCES)",
    ]);
  });
});

describe("installedLedgerFold", () => {
  const run = async (source: string, limit = 20_000) =>
    installedLedgerFold({ PATH: "/usr/bin" })(
      join(await installed(source), "dist", "bin.js"),
      "/repository",
      limit,
    );

  it("asks the installed CLI itself, with no startup effect, from outside a checkout", async () => {
    // Answers with what it was run with, in the one field an outcome carries as free text.
    const outcome = await run(
      `console.log(JSON.stringify({ fold: "skipped", reason: [...process.argv.slice(2), process.env.LERVO_STARTUP_EFFECTS, process.cwd().endsWith("/dist")].join(" ") }));`,
    );
    expect(outcome).toEqual({
      fold: "skipped",
      reason: "host keep-ledger-fold /repository skip true",
    });
    expect(await run(`console.log('{"fold":"kept"}')`)).toEqual({ fold: "kept" });
  });

  it("names a release that does not answer, and one stopped at its limit", async () => {
    // A release older than this command prints its usage and fails.
    expect(await run(`console.error("usage"); process.exit(1);`)).toEqual({
      fold: "skipped",
      reason: "work_ledger_fold_unanswered",
    });
    expect(await run("setInterval(() => undefined, 1000);", 500)).toEqual({
      fold: "skipped",
      reason: "work_ledger_fold_time_limit",
    });
  });
});

it("answers `host keep-ledger-fold` for one repository", async () => {
  const { root } = await repository(22);
  const output: string[] = [];
  const io = { cwd: root, stdout: (text: string) => output.push(text), stderr: () => undefined };
  expect(await runHostCommand(["keep-ledger-fold", root], io)).toBe(0);
  expect(output.map((line) => JSON.parse(line))).toEqual([{ fold: "no_events" }]);
});
