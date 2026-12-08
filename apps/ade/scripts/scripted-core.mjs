// What the harnesses that open the real shell share (ADE performance, "Measurement"): the scripted
// core of `session-host/examples/interface`, served in a fresh state directory, and the clean
// environment the core and the shell start with. `measure-webview.mjs` and `capture-window.mjs`
// use it.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { targetDir } from "./shared-target.mjs";

export const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

/** The scripted core's release build, in the build cache `root` uses. */
export function scriptedCorePath(root) {
  return join(targetDir(root), "release/examples/interface");
}

/** This process's environment with `extra`, without an enclosing agent session's markers. */
export function environment(extra) {
  // An enclosing agent session's markers would reach the scripted core's providers.
  const kept = Object.entries(process.env).filter(
    ([name]) => !/^(CLAUDE|CLAUDECODE|OTEL_)/u.test(name),
  );
  return { ...Object.fromEntries(kept), ...extra };
}

/** Resolves once `isReady(path)` holds, checking every 100 ms, or rejects at `limitMs`. */
export async function waitForFile(path, limitMs, isReady = existsSync) {
  const deadline = Date.now() + limitMs;
  while (!isReady(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await sleep(100);
  }
}

/**
 * Serves the scripted core in a new state directory and runs `use(state)` once its socket is up.
 * The core stops and the directory goes when `use` ends, however it ends.
 */
export async function withScriptedCore(scriptedCore, use) {
  const state = mkdtempSync(join(tmpdir(), "lervo-measure-"));
  const core = spawn(scriptedCore, ["serve", state], { env: environment({}), stdio: "ignore" });
  try {
    // Seeding the 100,000-item conversation takes a few seconds before the socket appears.
    await waitForFile(state, 60_000, (path) =>
      readdirSync(path, { recursive: true }).some((name) => String(name).endsWith(".sock")),
    );
    return await use(state);
  } finally {
    core.kill("SIGTERM");
    await sleep(500);
    rmSync(state, { recursive: true, force: true });
  }
}
