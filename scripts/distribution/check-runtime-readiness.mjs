import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { validNodeRuntimeHealthSnapshot } from "./runtime-readiness-contract.mjs";

const MAXIMUM_HEALTH_BYTES = 4_096;

export class RuntimeReadinessError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = "RuntimeReadinessError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new RuntimeReadinessError(code, message);
}

function parse(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (
      !key?.startsWith("--") ||
      value === undefined ||
      value.startsWith("--") ||
      values.has(key)
    ) {
      fail("invalid_arguments", "A runtime preflight argument is invalid.");
    }
    values.set(key, value);
  }
  const runtime = values.get("--runtime");
  if (runtime === "node") {
    if ([...values.keys()].some((key) => key !== "--runtime" && key !== "--snapshot")) {
      fail("invalid_arguments", "An unknown Node preflight argument was provided.");
    }
    const snapshot = values.get("--snapshot");
    if (snapshot === undefined || !isAbsolute(snapshot) || snapshot.includes("\0")) {
      fail("invalid_arguments", "An absolute Node readiness snapshot path is required.");
    }
    return { runtime, snapshot: resolve(snapshot) };
  }
  // ADR-0694: the Hub is retired, so the Node is the only runtime with a readiness snapshot.
  fail("invalid_arguments", "The runtime must be node.");
}

async function boundedRegularFile(path, maximumBytes, ownerOnly) {
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    throw new RuntimeReadinessError(
      "health_unavailable",
      "The readiness input could not be read.",
      {
        cause: error,
      },
    );
  }
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size < 1 ||
    metadata.size > maximumBytes ||
    (ownerOnly && process.platform !== "win32" && (metadata.mode & 0o077) !== 0)
  ) {
    fail("unsafe_health_input", "The readiness input file is unsafe.");
  }
  return readFile(path);
}

function processAlive(processId, probe = process.kill) {
  try {
    probe(processId, 0);
    return true;
  } catch {
    return false;
  }
}

async function checkNode(input, options) {
  const bytes = await boundedRegularFile(input.snapshot, MAXIMUM_HEALTH_BYTES, true);
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("invalid_health_snapshot", "The Node readiness snapshot JSON is invalid.");
  }
  if (!validNodeRuntimeHealthSnapshot(value)) {
    fail("invalid_health_snapshot", "The Node readiness snapshot contract is invalid.");
  }
  if (!processAlive(value.processId, options.processProbe)) {
    return { runtime: "node", status: "not_ready", failureCode: "process_unavailable" };
  }
  if (value.status !== "ready") {
    return {
      runtime: "node",
      status: "not_ready",
      failureCode: value.status === "degraded" ? "runtime_degraded" : `runtime_${value.status}`,
    };
  }
  return { runtime: "node", status: "ready" };
}

export async function checkRuntimeReadiness(args, options = {}) {
  const input = parse(args[0] === "--" ? args.slice(1) : args);
  return checkNode(input, options);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    const result = await checkRuntimeReadiness(process.argv.slice(2));
    process.stdout.write(`Lervo ${result.runtime} readiness: ${result.status}.\n`);
    if (result.status !== "ready") process.exitCode = 1;
  } catch (error) {
    const code = error instanceof RuntimeReadinessError ? error.code : "readiness_check_failed";
    process.stderr.write(`Lervo runtime readiness check failed (${code}).\n`);
    process.exitCode = 1;
  }
}
