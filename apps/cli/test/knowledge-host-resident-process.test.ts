// The host resident as its own process, as launchd starts it. In a test's process the runner keeps
// the event loop alive, so only a child process shows a resident that ends itself (pli_bee2c03c).
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { registerRepository } from "@lervo/repository-registry";
import { afterEach, expect, it } from "vitest";

import { checkoutFixture } from "../../../packages/repository-knowledge-runtime/test/fixture.js";

/** How long a resident with nothing to do is watched; without the hold it ends within this. */
const QUIET_MILLISECONDS = 1_500;
/** Loading the command from source takes most of a start on a busy host. */
const DEADLINE_MILLISECONDS = 60_000;
const TEST_MILLISECONDS = 150_000;

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

/** Runs `lervo knowledge worker --watch --host` from source with its own home and state. */
function startHostResident(directory: string, state: string) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      resolve(
        import.meta.dirname,
        "../../../packages/event-store-sqlite/test/support/register-workspace-source.mjs",
      ),
      "--input-type=module",
      "-e",
      `const { runHostKnowledgeResidentsCommand } = await import(process.argv[1]);
       process.exitCode = await runHostKnowledgeResidentsCommand(["--watch", "--host"], {
         stdout: (text) => process.stdout.write(text),
         stderr: (text) => process.stderr.write(text),
       });`,
      resolve(import.meta.dirname, "../src/knowledge-host-resident-command.ts"),
    ],
    {
      env: {
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        HOME: directory,
        LERVO_USER_STATE_DIRECTORY: state,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<number | null>((settle) => child.once("exit", settle));
  cleanups.push(async () => {
    child.kill("SIGKILL");
    await exited;
  });
  return { child, exited, output: () => output };
}

function hostRepositories(state: string): Array<Record<string, unknown>> | null {
  try {
    return (
      JSON.parse(readFileSync(resolve(state, "knowledge-host-resident.json"), "utf8")) as {
        repositories: Array<Record<string, unknown>>;
      }
    ).repositories;
  } catch {
    return null;
  }
}

/** Waits for the condition; a resident that ends first fails the test with its code and output. */
async function whileRunning(
  resident: ReturnType<typeof startHostResident>,
  condition: () => boolean,
): Promise<void> {
  const deadline = Date.now() + DEADLINE_MILLISECONDS;
  while (!condition()) {
    const { exitCode } = resident.child;
    if (exitCode !== null)
      throw new Error(`The host resident exited with ${String(exitCode)}: ${resident.output()}`);
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for the host resident: ${resident.output()}`);
    await delay(20);
  }
}

async function staysUp(resident: ReturnType<typeof startHostResident>): Promise<void> {
  await delay(QUIET_MILLISECONDS);
  expect(resident.child.exitCode, resident.output()).toBeNull();
}

async function stopsOnSignal(resident: ReturnType<typeof startHostResident>): Promise<void> {
  resident.child.kill("SIGTERM");
  expect(await resident.exited, resident.output()).toBe(0);
}

/** Replaces a watched file by rename, as Lervo writes it, so a rescan never reads it half written. */
async function replace(path: string, content: string | Buffer) {
  await writeFile(`${path}.next`, content, { mode: 0o600 });
  await rename(`${path}.next`, path);
}

async function checkoutWithState() {
  const checkout = await checkoutFixture(true);
  cleanups.push(() =>
    rm(checkout.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  );
  await checkout.storage.close();
  const state = resolve(checkout.directory, "user-state");
  await mkdir(state, { recursive: true, mode: 0o700 });
  return { directory: checkout.directory, state, root: await realpath(checkout.root) };
}

it(
  "stays up while every checkout is held, retries once its coordinate changes, and stops on SIGTERM",
  async () => {
    const { directory, state, root } = await checkoutWithState();
    await registerRepository({
      registryPath: resolve(state, "repositories.json"),
      repositoryRoot: root,
    });
    const coordinatePath = resolve(root, ".lervo/data/event-contract.json");
    const current = await readFile(coordinatePath).catch(() => null);
    await replace(coordinatePath, "{");
    const heldAtOpen = () =>
      hostRepositories(state)?.some((entry) => entry.reason === "resident_start_failed") ?? false;

    const resident = startHostResident(directory, state);
    await whileRunning(resident, heldAtOpen);
    await staysUp(resident);
    expect(heldAtOpen()).toBe(true);

    if (current === null) await rm(coordinatePath);
    else await replace(coordinatePath, current);
    await whileRunning(resident, () => !heldAtOpen());
    // This process is no `lervo` command, so its refresh fails; a prompt can read why (ADR-1126).
    const refresh = resolve(root, ".lervo/state/repository-health-refresh.json");
    const recorded = () => existsSync(refresh) && readFileSync(refresh, "utf8");
    await whileRunning(resident, () => String(recorded()).includes("health_refresh_entry_unknown"));
    await stopsOnSignal(resident);
  },
  TEST_MILLISECONDS,
);

it(
  "stays up while no checkout is registered and stops on SIGTERM",
  async () => {
    const { directory, state } = await checkoutWithState();
    const resident = startHostResident(directory, state);
    await whileRunning(resident, () => hostRepositories(state) !== null);
    await staysUp(resident);
    await stopsOnSignal(resident);
  },
  TEST_MILLISECONDS,
);
