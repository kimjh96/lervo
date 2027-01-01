// Vitest setup file of a trial (pli_06058cf9): what each part of the function record costs a test
// process. COST_VARIANT is one of:
//   off    no record
//   on     the record as ci-proof-recorder.mjs takes it: read once, after the last hook
//   early  also read at the first test and then at test ends, each wait twice the one before
//   fb     no record, but feedback vectors at a function's first call, as the record makes V8 do
//   flush  no record, but unused bytecode is kept, as the record makes V8 do
import { appendFileSync } from "node:fs";
import { Session } from "node:inspector";
import { relative } from "node:path";
import { setFlagsFromString } from "node:v8";

import { afterAll, afterEach, beforeEach } from "vitest";

const variant = process.env.COST_VARIANT;
const FIRST_WAIT_MILLISECONDS = 250;
const now = performance.now.bind(performance);
const cpu = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
const before = cpu();
const names = new Map();
let session;
let reads = 0;
let readCost = 0;

function call(method, parameters) {
  let answer;
  session.post(method, parameters, (error, result) => {
    if (error) throw new Error(error.message);
    answer = result;
  });
  return answer;
}

function read() {
  const start = cpu();
  for (const { url, functions } of call("Profiler.takePreciseCoverage").result) {
    const known = names.get(url) ?? new Set();
    for (const { functionName, ranges } of functions)
      if (ranges[0].count > 0) known.add(`${functionName}:${ranges[0].startOffset}`);
    names.set(url, known);
  }
  reads += 1;
  readCost += cpu() - start;
}

if (variant === "fb") setFlagsFromString("--no-lazy-feedback-allocation");
if (variant === "flush") setFlagsFromString("--no-flush-bytecode");
if (variant === "on" || variant === "early") {
  session = new Session();
  session.connect();
  call("Profiler.enable");
  call("Profiler.startPreciseCoverage", { callCount: false, detailed: false });
}
if (variant === "early") {
  let next = 0;
  let wait = FIRST_WAIT_MILLISECONDS;
  const readWhenDue = () => {
    if (now() < next) return;
    read();
    next = now() + wait;
    wait *= 2;
  };
  beforeEach(readWhenDue);
  afterEach(readWhenDue);
}

afterAll(() => {
  if (session !== undefined) read();
  const root = globalThis.__vitest_worker__.config.root;
  const file = relative(root, globalThis.__vitest_worker__.filepath);
  const round = process.env.COST_ROUND;
  const row = { variant, round, file, cpu: cpu() - before, reads, readCost };
  appendFileSync(`${process.env.COST_OUT}/cost.jsonl`, `${JSON.stringify(row)}\n`);
  if (session === undefined) return;
  const own = [...names]
    .filter(([url]) => url.includes(root) && !url.includes("node_modules"))
    .map(([url, known]) => [url, [...known].sort()]);
  const line = JSON.stringify({ variant, round, file, own });
  appendFileSync(`${process.env.COST_OUT}/names-${variant}.jsonl`, `${line}\n`);
});
