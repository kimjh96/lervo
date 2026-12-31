// Serving the scripted core of `session-host/examples/interface` for one window of the interface
// harness (ADE performance, "Measurement"). `measure-webview.mjs` measures that window and
// `capture-window.mjs` captures it; both open the shell with `LERVO_SESSION_HOST_DIR` set to the
// state directory served here, so the window talks to this core and never to the user's.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requireOwnStorage } from "./opened-shell.mjs";

export const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

/** The variable whose libraries macOS loads into a program before it starts. */
const INSERTED_LIBRARIES = "DYLD_INSERT_LIBRARIES";

/**
 * Refuses an environment that inserts a library which is no file. macOS ends such a program at its
 * start, and when that program is a copy of the app it tells the person at the Mac, in a window of
 * its own, that Lervo quit unexpectedly (pli_a216964b).
 */
function requireInsertedLibraries(variables) {
  const missing = (variables[INSERTED_LIBRARIES] ?? "")
    .split(":")
    .filter((path) => path !== "" && !statSync(path, { throwIfNoEntry: false })?.isFile());
  if (missing.length > 0) {
    throw new Error(`${INSERTED_LIBRARIES} names no file: ${missing.join(", ")}`);
  }
}

/**
 * This process's environment with `extra`, for the core or the shell at `program`. It throws before
 * anything is opened when a library to insert is missing, or when the window would share the storage
 * of the owner's own (`opened-shell.mjs`).
 */
export function environment(extra, program) {
  // An enclosing agent session's markers would reach the scripted core's providers.
  const kept = Object.entries(process.env).filter(
    ([name]) => !/^(CLAUDE|CLAUDECODE|OTEL_)/u.test(name),
  );
  const variables = { ...Object.fromEntries(kept), ...extra };
  requireInsertedLibraries(variables);
  requireOwnStorage(program, variables);
  return variables;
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
 * and removes the directory; so does the end of this process, when a script fails before it closes.
 */
export async function serveScriptedCore(binary, ...serving) {
  const state = mkdtempSync(join(tmpdir(), "lervo-measure-"));
  const core = spawn(binary, ["serve", state, ...serving], {
    env: environment({}, binary),
    stdio: "ignore",
  });
  const abandon = () => {
    core.kill("SIGKILL");
    rmSync(state, { recursive: true, force: true });
  };
  process.once("exit", abandon);
  const close = async () => {
    process.off("exit", abandon);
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
