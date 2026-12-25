import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { onboardHostResidentService } from "../src/knowledge-host-service-onboarding.js";
import type { KnowledgeHostServicePorts } from "../src/knowledge-host-service.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "lervo-service-onboarding-"));
  directories.push(path);
  return path;
}

/** An account home whose service manager is a fake that records every action asked of it. */
async function account(override?: string) {
  const home = await directory();
  const bin = join(home, "bin");
  await mkdir(bin);
  for (const name of ["node", "bin.js", "claude", "codex", "gh", "git"]) {
    await writeFile(join(bin, name), "#!/bin/sh\n");
    await chmod(join(bin, name), 0o755);
  }
  const definition = join(home, "Library", "LaunchAgents", "com.lervo.knowledge.host.plist");
  const status = {
    managerAvailable: true,
    installed: false,
    enabled: null as boolean | null,
    active: false,
  };
  const actions: string[] = [];
  const manage = vi.fn(async (args: string[]) => {
    const action = args[args.indexOf("--action") + 1]!;
    if (action === "status") return { ...status };
    actions.push(action);
    await mkdir(join(definition, ".."), { recursive: true });
    await writeFile(definition, await readFile(args[args.indexOf("--definition") + 1]!), {
      mode: 0o600,
    });
    Object.assign(status, { installed: true, active: true });
    return { ...status, change: "installed" };
  });
  const ports: KnowledgeHostServicePorts = {
    platform: "darwin",
    homeDirectory: home,
    uid: 501,
    environment: {
      HOME: home,
      PATH: bin,
      ...(override === undefined ? {} : { LERVO_USER_STATE_DIRECTORY: override }),
    },
    cliEntry: async () => join(bin, "bin.js"),
    nodeExecutable: async () => join(bin, "node"),
    candidates: async () => ({
      wanted: new Map([["/work/first", "claude" as const]]),
      nodeServed: [],
      notEnrolled: [],
    }),
    policyActive: async () => true,
    manage: manage as unknown as KnowledgeHostServicePorts["manage"],
    residentLaunch: async () => null,
  };
  return { home, ports, status, actions, manage };
}

describe("the host knowledge service at onboarding", () => {
  it("is installed once where the account has none", async () => {
    const { home, ports, actions } = await account();
    expect(await onboardHostResidentService(ports, home)).toEqual({
      code: "host_service_installed",
      installed: true,
    });
    expect((await onboardHostResidentService(ports, home)).installed).toBe(false);
    expect(actions).toEqual(["install"]);
  });

  it("is only reported when it is installed and stopped", async () => {
    const { home, ports, status, actions } = await account();
    await onboardHostResidentService(ports, home);
    status.active = false;
    const stopped = await onboardHostResidentService(ports, home);
    expect(stopped.installed).toBe(false);
    expect(stopped.code).not.toBe("host_service_installed");
    expect(actions).toEqual(["install"]);
  });

  it("stays out of the account's service manager for another home or another Lervo state", async () => {
    const notAccount = { code: "host_service_not_account_state", installed: false };
    const scratchHome = await account();
    expect(await onboardHostResidentService(scratchHome.ports, await directory())).toEqual(
      notAccount,
    );
    const scratchState = await account(await directory());
    expect(await onboardHostResidentService(scratchState.ports, scratchState.home)).toEqual(
      notAccount,
    );
    expect(scratchHome.manage).not.toHaveBeenCalled();
    expect(scratchState.manage).not.toHaveBeenCalled();
  });
});
