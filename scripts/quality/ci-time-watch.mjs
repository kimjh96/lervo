#!/usr/bin/env node
// The watch for tests and checks that take longer (ADR-1224).
//
//   sweep <output>                          Run by .github/workflows/ci-time-watch.yml.
//   await [--after <number>] [--hours <n>]  Run by whoever gives the work on. Ends when a sweep named
//                                           something after that number, and prints it.
//
// `await` ends with 0 for findings, 3 when the hours passed without one, and 2 when no sweep ended for
// so long that silence says nothing.
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { writeStateFile } from "./lib/ci-sweep-state.mjs";
import { readCiTestHistoryApi } from "./lib/ci-test-shadow-history-github.mjs";
import { DEFAULT_WAIT_HOURS, awaitFindings } from "./lib/ci-time-await.mjs";
import { timeWatchPorts } from "./lib/ci-time-github.mjs";
import { readTimeState } from "./lib/ci-time-state.mjs";
import { sweepTimes } from "./lib/ci-time-sweep.mjs";
import { timeReport } from "./lib/ci-time-text.mjs";

const USAGE = `ci_time_watch_usage: the command or an option is not known. Write one of:
  ci-time-watch.mjs sweep <output>
  ci-time-watch.mjs await [--after <number of the last finding>] [--hours <hours>]`;

class UsageError extends Error {
  message = USAGE;
}

/** A folder for downloads, gone when `use` ends. */
async function withFolder(use) {
  const folder = await mkdtemp(join(tmpdir(), "lervo-ci-time-"));
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function sweep([output]) {
  if (output === undefined) throw new UsageError();
  const repository = process.env.GITHUB_REPOSITORY;
  const now = Date.now();
  const { last, state } = await withFolder(async (work) => {
    const read = await readTimeState({
      repository,
      directory: join(work, "last"),
      request: readCiTestHistoryApi,
    });
    const ports = await timeWatchPorts({ root: process.cwd(), repository, work, now });
    const earlier = read?.state ?? null;
    return { last: earlier, state: await sweepTimes({ last: earlier, now, ...ports }) };
  });
  await writeStateFile(resolve(output), state);
  const report = timeReport(state, last?.lastFinding);
  await writeFile(resolve(output, "report.md"), report);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
  process.stdout.write(report);
}

function waitOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      after: { type: "string", default: "0" },
      hours: { type: "string", default: String(DEFAULT_WAIT_HOURS) },
    },
  });
  const [after, hours] = [Number(values.after), Number(values.hours)];
  if (!Number.isSafeInteger(after) || !(hours > 0)) throw new UsageError();
  return { after, hours };
}

async function wait(args) {
  const options = waitOptions(args);
  const repository = execFileSync(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
    { encoding: "utf8" },
  ).trim();
  const { exit, text } = await withFolder((folder) =>
    awaitFindings({
      ...options,
      read: async () => {
        const read = await readTimeState({
          repository,
          directory: join(folder, "state"),
          request: readCiTestHistoryApi,
        });
        return read?.state ?? null;
      },
      now: Date.now,
      sleep,
    }),
  );
  process.stdout.write(`${text}\n`);
  process.exitCode = exit;
}

const commands = { sweep, await: wait };
const [command, ...args] = process.argv.slice(2);
if (commands[command] === undefined) throw new UsageError();
await commands[command](args);
