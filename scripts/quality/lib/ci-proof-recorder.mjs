import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll } from "vitest";

import { PROOF_SPOOL_DIRECTORY } from "./ci-proof-record.mjs";
import { CI_TEST_LEDGER_DIRECTORY } from "./ci-test-ledger-artifacts.mjs";

/**
 * Vitest setup file that records which functions one test file ran in its own process (ADR-1183,
 * step 3). It only observes: a failure leaves no record, which reads as unknown, and one line.
 *
 * V8 keeps the record without counting calls. It then names each function once, at the first read
 * after it ran, so the file is read once, after its last hook: this setup file comes first, and
 * Vitest runs the last hooks in the reverse order. A process that runs a second test file would
 * miss what the first one ran, so that file gets no record.
 */
const STARTED = Symbol.for("lervo.ciProofRecorder");
const directory = process.env[CI_TEST_LEDGER_DIRECTORY];

const unrecorded = (code, error) =>
  process.stdout.write(`${code}: this test file has no function record (${error})\n`);

/** One profiler call; the inspector answers before `post` returns. */
function call(session, method, parameters) {
  let answer;
  session.post(method, parameters, (error, result) => {
    if (error) throw new Error(`${method}: ${error.message}`);
    answer = result;
  });
  return answer;
}

/** Each repository module the process loaded, with the names of the functions it ran. */
function modulesRun(session, root) {
  const modules = new Map();
  for (const { url, functions } of call(session, "Profiler.takePreciseCoverage").result) {
    const absolute = url.startsWith("file:") ? fileURLToPath(url) : url;
    const path = relative(root, absolute);
    if (!absolute.startsWith(`${root}/`) || path.split("/").includes("node_modules")) continue;
    const names = modules.get(path) ?? new Set();
    for (const { functionName, ranges } of functions)
      if (ranges[0].count > 0) names.add(functionName);
    modules.set(path, names);
  }
  return modules;
}

function start() {
  const session = new Session();
  session.connect();
  call(session, "Profiler.enable");
  call(session, "Profiler.startPreciseCoverage", { callCount: false, detailed: false });
  // Vitest may start in another directory than its root, and a test may leave the process in one.
  const { root } = globalThis.__vitest_worker__.config;
  return () => {
    const file = relative(root, globalThis.__vitest_worker__.filepath);
    const modules = [...modulesRun(session, root)].map(([path, names]) => [path, [...names]]);
    session.disconnect();
    const spool = resolve(directory, PROOF_SPOOL_DIRECTORY);
    mkdirSync(spool, { recursive: true });
    const name = createHash("sha256").update(file).digest("hex");
    writeFileSync(resolve(spool, `${name}.json`), JSON.stringify({ file, modules }));
  };
}

if (globalThis[STARTED]) unrecorded("ci_proof_process_shared", "its process ran another one first");
else {
  globalThis[STARTED] = true;
  try {
    const finish = start();
    afterAll(() => {
      try {
        finish();
      } catch (error) {
        unrecorded("ci_proof_record_failed", error.message);
      }
    });
  } catch (error) {
    unrecorded("ci_proof_record_failed", error.message);
  }
}
