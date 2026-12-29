// Tries the changed parts of each file one at a time and says which ones no test noticed
// (ADR-1090). A part that was not tried, or whose run gave no answer, is counted as that and never
// as noticed.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { withoutPart } from "./changed-parts.mjs";

const CHILD = fileURLToPath(new URL("parts-trial-child.mjs", import.meta.url));
const TIME_OVER = "the time was over";
const START_MS = 5 * 60_000;
const SHORTEST_RUN_LIMIT_MS = 60_000;
/** A run this many times longer than the unchanged one is taken not to end. */
const RUN_LIMIT_FACTOR = 5;

/** Puts a list in an order whose every beginning is spread over the whole list. */
export function spread(items) {
  const placed = items.map((item, index) => {
    let place = 0;
    for (let rest = index, half = 0.5; rest > 0; rest = Math.floor(rest / 2), half /= 2)
      place += (rest % 2) * half;
    return { item, place };
  });
  return placed.toSorted((left, right) => left.place - right.place).map(({ item }) => item);
}

/** One child process and its answers; `ask` rejects with `{ late: true }` when none comes. */
export function openTrialChild(root) {
  const child = spawn(process.execPath, [CHILD], {
    cwd: root,
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const close = () => {
    // The tests run in processes below the child, and a part taken out can keep one of them busy
    // for good, so the whole group ends.
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  const answer = (limitMs) =>
    new Promise((resolveAnswer, reject) => {
      const settle = (finish, value) => {
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
        child.off("error", onError);
        finish(value);
      };
      const onMessage = (message) => settle(resolveAnswer, message);
      const onError = (error) => settle(reject, error);
      const onExit = (code, signal) =>
        settle(reject, new Error(`the test process ended (${signal ?? code})`));
      const timer = setTimeout(
        () => settle(reject, Object.assign(new Error("no answer in time"), { late: true })),
        limitMs,
      );
      child.on("message", onMessage);
      child.on("exit", onExit);
      child.on("error", onError);
    });
  return {
    ready: () => answer(START_MS),
    ask: (request, limitMs) => {
      const answered = answer(limitMs);
      child.send(request);
      return answered;
    },
    close,
  };
}

/** Keeps one child, and opens another after one was ended. */
function keptChild(root, open) {
  let child = null;
  return {
    async ask(request, limitMs) {
      if (child === null) {
        child = open(root);
        await child.ready();
      }
      return child.ask(request, limitMs);
    },
    close() {
      child?.close();
      child = null;
    },
  };
}

/** Runs the tests against the file without `part`, the fastest first, until one notices. */
async function tryPart(child, { file, text }, tests, part, shortestRunLimitMs) {
  const to = withoutPart(text, part);
  for (const { test, ms } of tests) {
    const limitMs = Math.max(shortestRunLimitMs, ms * RUN_LIMIT_FACTOR);
    try {
      const answer = await child.ask({ file, test, from: text, to }, limitMs);
      if (answer.failure !== undefined) return { outcome: "unknown", reason: answer.failure };
      if (!answer.passed) return { outcome: "noticed" };
    } catch (error) {
      child.close();
      return error.late === true
        ? { outcome: "endless" }
        : { outcome: "unknown", reason: error.message };
    }
  }
  return { outcome: "left" };
}

/** Why a test file can say nothing about the parts of a file, or null when it can. */
function cannotTell(answer) {
  if (answer.failure !== undefined) return answer.failure;
  if (!answer.runs) return "the root test configuration does not run it";
  if (!answer.passed) return "it fails with nothing taken out";
  return answer.loaded ? null : "it never loads the file";
}

/**
 * Runs each test file of `file` with nothing taken out. One that cannot tell a missing part is set
 * aside with its reason; the others come back with their time, the fastest first.
 */
async function runUnchanged(child, { file, text, tests }, until) {
  const telling = [];
  const setAside = [];
  for (const test of tests) {
    if (performance.now() >= until) return { telling, setAside, reason: TIME_OVER };
    let answer;
    try {
      answer = await child.ask({ file, test, from: text, to: text }, START_MS);
    } catch (error) {
      child.close();
      answer = { failure: error.message };
    }
    const reason = cannotTell(answer);
    if (reason === null) telling.push({ test, ms: answer.ms });
    else setAside.push({ test, reason });
  }
  telling.sort((left, right) => left.ms - right.ms);
  return { telling, setAside, reason: telling.length === 0 ? "none of its tests can tell" : null };
}

/**
 * Tries the parts of every file until `limitMs` is over. Each file gets the share of the time left
 * that its parts have among the parts left, and its parts are tried spread over the file.
 */
export async function tryParts({
  root,
  files,
  limitMs,
  unchanged,
  onFile,
  open = openTrialChild,
  shortestRunLimitMs = SHORTEST_RUN_LIMIT_MS,
}) {
  const until = performance.now() + limitMs;
  const child = keptChild(root, open);
  const end = () => child.close();
  process.once("exit", end);
  const results = [];
  let partsLeft = files.reduce((sum, { parts }) => sum + parts.length, 0);
  try {
    for (const file of files) {
      const now = performance.now();
      const share = now + ((until - now) * file.parts.length) / Math.max(1, partsLeft);
      partsLeft -= file.parts.length;
      const result = await tryFile(child, file, { until: share, unchanged, shortestRunLimitMs });
      results.push(result);
      onFile?.(result);
      if (result.stopped === true) break;
    }
  } finally {
    child.close();
    process.off("exit", end);
  }
  return results;
}

async function tryFile(child, file, { until, unchanged, shortestRunLimitMs }) {
  const result = { ...file, tried: [], setAside: [], reason: null };
  if (file.tests.length === 0) return { ...result, reason: "no test names it" };
  if (performance.now() >= until) return { ...result, reason: TIME_OVER };
  const { telling, setAside, reason } = await runUnchanged(child, file, until);
  result.setAside = setAside;
  if (reason !== null) return { ...result, reason };
  for (const part of spread(file.parts)) {
    if (performance.now() >= until) return { ...result, reason: TIME_OVER };
    result.tried.push({ part, ...(await tryPart(child, file, telling, part, shortestRunLimitMs)) });
    if (await unchanged()) continue;
    return { ...result, stopped: true, reason: `the checkout changed at ${part.line} ${part.how}` };
  }
  return result;
}
