import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";
import {
  materializeHostTerminalRuntime,
  TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES,
  terminalHookRuntimeStorePath,
} from "@lervo/repository-knowledge";

import { TERMINAL_HOOK_STUB } from "../src/terminal-hook-stub.js";
import { readCliPackageVersion } from "../src/version-command.js";

const launcherSource = fileURLToPath(new URL("../src/terminal-hook-launcher.mjs", import.meta.url));
const trackedStub = fileURLToPath(
  new URL("../../../.lervo/generated/terminal-hooks/runtime-v2.mjs", import.meta.url),
);
// The fixture runtime echoes its input, so the output shows the host runtime ran.
const runtimeContent =
  '#!/usr/bin/env node\nprocess.stdin.on("data", c => process.stdout.write(c));\n';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function fixture(options: { store: boolean } = { store: true }) {
  const home = await realpath(await mkdtemp(resolve(tmpdir(), "lvs-")));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const repository = resolve(home, "repository");
  const stub = resolve(repository, ".lervo/generated/terminal-hooks/runtime-v2.mjs");
  await mkdir(resolve(stub, ".."), { recursive: true });
  await writeFile(stub, TERMINAL_HOOK_STUB);
  const environment: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  delete environment.LERVO_TERMINAL_HOOK_DELEGATION;
  const store = terminalHookRuntimeStorePath(environment, process.platform, home);
  if (options.store) await materializeHostTerminalRuntime({ store, runtimeContent, assets: [] });
  return { home, repository, stub, environment, store, host: resolve(store, "launcher.mjs") };
}

async function installHostLauncher(f: Awaited<ReturnType<typeof fixture>>) {
  await copyFile(launcherSource, f.host);
  await chmod(f.host, 0o600);
}

function run(f: Awaited<ReturnType<typeof fixture>>, input: string, flags: string[] = []) {
  const child = spawn(
    process.execPath,
    [f.stub, "--provider", "claude", "--contract", "2", ...flags],
    { cwd: f.repository, env: f.environment, stdio: "pipe" },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
  child.stdin.end(input);
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) =>
    child.once("close", (code) => done({ code, stdout, stderr })),
  );
}

const start = JSON.stringify({ hook_event_name: "SessionStart", session_id: "s" });
const claim = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s" });
const integrity = "Lervo terminal hook runtime integrity verification failed.\n";

describe("the tracked terminal hook stub (ADR-0708)", () => {
  it("holds no release-specific byte, and the repository tracks exactly it", async () => {
    expect(TERMINAL_HOOK_STUB.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(Buffer.byteLength(TERMINAL_HOOK_STUB)).toBeLessThanOrEqual(
      TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES,
    );
    expect(TERMINAL_HOOK_STUB).not.toContain(readCliPackageVersion());
    expect(TERMINAL_HOOK_STUB).not.toContain("launcherVersion");
    // A copy or manifest that differs by a byte would make every upgrade here plan a refresh.
    expect(await readFile(trackedStub, "utf8")).toBe(TERMINAL_HOOK_STUB);
    expect(await readFile(trackedStub.replace(/\.mjs$/u, ".json"), "utf8")).toBe(
      `${JSON.stringify({
        byteCount: Buffer.byteLength(TERMINAL_HOOK_STUB),
        contentHash: `sha256:${createHash("sha256").update(TERMINAL_HOOK_STUB).digest("hex")}`,
        contractId: "lervo_terminal_hooks_v2",
        kind: "lervo_terminal_hook_launcher",
        runtimePath: ".lervo/generated/terminal-hooks/runtime-v2.mjs",
        schemaVersion: 4,
      })}\n`,
    );
  });

  it("runs the host launcher, which runs the verified host runtime with the same input", async () => {
    const f = await fixture();
    await installHostLauncher(f);
    expect(await run(f, start)).toEqual({ code: 0, stdout: start, stderr: "" });
    // A claim the host runtime answered is no unanswered claim.
    expect(await run(f, claim, ["--claim"])).toEqual({ code: 0, stdout: claim, stderr: "" });
  });

  it("lets the turn proceed unmanaged when the host has no launcher, and marks the store", async () => {
    const f = await fixture();
    expect(await run(f, start)).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(JSON.parse(await readFile(resolve(f.store, "unavailable.json"), "utf8"))).toEqual({
      schemaVersion: 1,
      code: "hook_runtime_unavailable",
    });
    // ADR-0652: a write nothing checked is refused.
    expect(await run(f, claim, ["--claim"])).toEqual({
      code: 2,
      stdout: "",
      stderr: "Lervo could not check this write; retry it.\n",
    });
  });

  it("surfaces an error from inside the host launcher instead of calling Lervo unavailable", async () => {
    const f = await fixture();
    await writeFile(
      f.host,
      'throw Object.assign(new Error("inner module missing"), { code: "ERR_MODULE_NOT_FOUND", url: "file:///elsewhere/runtime.mjs" });\n',
      { mode: 0o600 },
    );
    const result = await run(f, start);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("inner module missing");
    await expect(access(resolve(f.store, "unavailable.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("creates nothing on a host without Lervo", async () => {
    const f = await fixture({ store: false });
    expect(await run(f, start)).toEqual({ code: 0, stdout: "", stderr: "" });
    await expect(access(f.store)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")(
    "fails closed when the host launcher is a link or others may write it",
    async () => {
      const f = await fixture();
      await installHostLauncher(f);
      await chmod(f.host, 0o620);
      expect(await run(f, start)).toEqual({ code: 2, stdout: "", stderr: integrity });
      await chmod(f.host, 0o600);
      const elsewhere = resolve(f.home, "elsewhere.mjs");
      await copyFile(launcherSource, elsewhere);
      await chmod(elsewhere, 0o600);
      await rm(f.host);
      await symlink(elsewhere, f.host);
      expect(await run(f, start)).toEqual({ code: 2, stdout: "", stderr: integrity });
      await rm(f.host);
      await installHostLauncher(f);
      await chmod(f.store, 0o720);
      expect(await run(f, start)).toEqual({ code: 2, stdout: "", stderr: integrity });
    },
  );
});
