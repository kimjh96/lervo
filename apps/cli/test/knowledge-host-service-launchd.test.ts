import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  applyHostResidentService,
  defaultKnowledgeHostServicePorts,
  inspectHostResidentService,
} from "../src/knowledge-host-service.js";

const execute = promisify(execFile);
const LABEL = "com.lervo.knowledge.host";
const domain = `gui/${process.getuid?.() ?? 0}`;
const directories: string[] = [];
const launchctl = (...args: string[]) => execute("/bin/launchctl", args);

/**
 * The service has one name on a computer, so this replaces the real one. It runs only on a computer
 * that is thrown away afterward, and never where the owner's service may be.
 */
const thrownAway =
  process.platform === "darwin" &&
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.LERVO_REAL_LAUNCHD === "1";

afterEach(async () => {
  if (!thrownAway) return;
  await launchctl("bootout", `${domain}/${LABEL}`).catch(() => undefined);
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

/** A program for the service that says which version it is and stays, or ends at once. */
async function program(root: string, version: string, stays = true): Promise<string> {
  const directory = resolve(root, version);
  await mkdir(directory, { recursive: true });
  const entry = resolve(directory, "bin.js");
  await writeFile(
    entry,
    stays
      ? `require("node:fs").writeFileSync(${JSON.stringify(resolve(root, "runs"))}, "${version} " + process.pid);
         process.on("SIGTERM", () => process.exit(0));
         setInterval(() => {}, 1000);`
      : "process.exit(1);",
    { mode: 0o755 },
  );
  return entry;
}

async function computer() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-real-launchd-")));
  directories.push(root);
  const state = resolve(root, "state");
  await mkdir(state, { recursive: true, mode: 0o700 });
  const ports = (entry: string) => ({
    ...defaultKnowledgeHostServicePorts(root),
    environment: { ...process.env, LERVO_USER_STATE_DIRECTORY: state },
    cliEntry: async () => entry,
    candidates: async () => ({
      wanted: new Map([["/work/repository", "codex" as const]]),
      nodeServed: [],
      notEnrolled: [],
    }),
    policyActive: async () => true,
    residentLaunch: async () => null,
  });
  const apply = async (entry: string) => {
    const stage = await inspectHostResidentService(ports(entry));
    await applyHostResidentService(stage, ports(entry));
    return stage.action;
  };
  const runs = async (version: string) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [found, pid] = (await readFile(resolve(root, "runs"), "utf8").catch(() => "")).split(
        " ",
      );
      if (found === version) return Number(pid);
      await new Promise((settle) => setTimeout(settle, 100));
    }
    throw new Error(`${version} does not run.`);
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  return { root, ports, apply, runs, alive };
}

describe.runIf(thrownAway)("replacing the host service with the real launchd", () => {
  it("installs it, replaces the running old version, and leaves one", async () => {
    const at = await computer();
    const old = await program(at.root, "old");
    expect(await at.apply(old)).toBe("install");
    const before = await at.runs("old");

    const next = await program(at.root, "new");
    expect(await at.apply(next)).toBe("upgrade");
    const after = await at.runs("new");
    expect(at.alive(before)).toBe(false);
    expect(at.alive(after)).toBe(true);
    const { stdout } = await launchctl("print", `${domain}/${LABEL}`);
    expect(stdout).toContain(next);
    expect(stdout).not.toContain(`${old}`);
    expect(await inspectHostResidentService(at.ports(next))).toMatchObject({
      disposition: "current",
      action: "none",
    });
  }, 120_000);

  it("goes back to the old version when the new one does not stay", async () => {
    const at = await computer();
    const old = await program(at.root, "old");
    await at.apply(old);
    await at.runs("old");
    await rm(resolve(at.root, "runs"));

    await expect(at.apply(await program(at.root, "broken", false))).rejects.toThrow();
    const pid = await at.runs("old");
    expect(at.alive(pid)).toBe(true);
    expect((await launchctl("print", `${domain}/${LABEL}`)).stdout).toContain(old);
  }, 120_000);

  it("starts it again when it was stopped", async () => {
    const at = await computer();
    const old = await program(at.root, "old");
    await at.apply(old);
    await at.runs("old");
    await rm(resolve(at.root, "runs"));
    await launchctl("bootout", `${domain}/${LABEL}`);
    expect(await at.apply(old)).toBe("activate");
    expect(at.alive(await at.runs("old"))).toBe(true);
  }, 120_000);
});
