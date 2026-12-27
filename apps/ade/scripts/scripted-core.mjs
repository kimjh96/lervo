// Serving the scripted core of `session-host/examples/interface` for one window of the interface
// harness (ADE performance, "Measurement"). `measure-webview.mjs` measures that window and
// `capture-window.mjs` captures it; both open the shell with `LERVO_SESSION_HOST_DIR` set to the
// state directory served here, so the window talks to this core and never to the user's.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

/** This process's environment with `extra`, for the core and the shell it opens. */
export function environment(extra) {
  // An enclosing agent session's markers would reach the scripted core's providers.
  const kept = Object.entries(process.env).filter(
    ([name]) => !/^(CLAUDE|CLAUDECODE|OTEL_)/u.test(name),
  );
  return { ...Object.fromEntries(kept), ...extra };
}

export async function waitForFile(path, limitMs, isReady = existsSync) {
  const deadline = Date.now() + limitMs;
  while (!isReady(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await sleep(100);
  }
}

/**
 * Serves the scripted core at `binary` in a new state directory, once its socket is up. `serving`
 * is its argument after that directory, or none for the core the measurements use. `close` stops it
 * and removes the directory.
 */
export async function serveScriptedCore(binary, ...serving) {
  const state = mkdtempSync(join(tmpdir(), "lervo-measure-"));
  const core = spawn(binary, ["serve", state, ...serving], {
    env: environment({}),
    stdio: "ignore",
  });
  const close = async () => {
    core.kill("SIGTERM");
    await sleep(500);
    rmSync(state, { recursive: true, force: true });
  };
  try {
    // Seeding the 100,000-item conversation takes a few seconds before the socket appears.
    await waitForFile(state, 60_000, (path) =>
      readdirSync(path, { recursive: true }).some((name) => String(name).endsWith(".sock")),
    );
  } catch (error) {
    await close();
    throw error;
  }
  return { state, close };
}
