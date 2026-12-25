import { lstat, mkdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runHostCommand, type HostCommandOverrides } from "../src/host-command.js";
import { parseHostFollowArguments } from "../src/host-follow-arguments.js";
import type { HostFollowCycleResult } from "../src/host-follow-cycle.js";
import {
  HOST_FOLLOW_HANDOVER_EXIT_CODE,
  runFollowLoop,
  withFollowLock,
} from "../src/host-follow-loop.js";
import { FOLLOW_POLL_INTERVAL_MS } from "../src/host-follow-policy.js";
import { readActiveCli } from "../src/host-follow-runtime.js";
import type { HostFollowServicePorts } from "../src/host-follow-service.js";
import { emptyFollowState, readFollowControl, writeFollowState } from "../src/host-follow-state.js";
import type { ManagedServiceStatus } from "../src/managed-user-service-write.js";
import {
  cleanDirectories,
  followHarness,
  release,
  upgradeResult,
  type FollowHarness,
} from "./host-follow-fixture.js";
import { extractingInstaller } from "./host-release-fixture.js";

afterEach(cleanDirectories);

function capture() {
  const output: string[] = [];
  return {
    output,
    io: {
      cwd: "/",
      stdout: (text: string) => output.push(text),
      stderr: (text: string) => output.push(text),
    },
    json: () => JSON.parse(output.pop() as string) as Record<string, unknown>,
  };
}

function fakeServicePorts(home: string, calls: string[][]): HostFollowServicePorts {
  let installed = false;
  return {
    platform: "linux",
    homeDirectory: home,
    uid: 1000,
    searchPath: "/opt/gh/bin:relative/bin:/usr/bin",
    nodeExecutable: async () => process.execPath,
    async manage(args): Promise<ManagedServiceStatus> {
      calls.push(args);
      const action = args[args.indexOf("--action") + 1];
      if (action === "install") installed = true;
      if (action === "remove") installed = false;
      return {
        managerAvailable: true,
        installed,
        enabled: installed,
        active: installed,
        ...(action === "status" ? {} : { change: action }),
      };
    },
  };
}

function overrides(
  harness: FollowHarness,
  servicePorts?: HostFollowServicePorts,
): HostCommandOverrides {
  return {
    homeDirectory: harness.home,
    platform: "linux",
    createSource: () => harness.source,
    installer: extractingInstaller,
    now: harness.upgrade.now,
    inspectInstallConsumers: harness.upgrade.inspectInstallConsumers,
    readProcessTable: harness.upgrade.readProcessTable,
    keepLedgerFolds: harness.upgrade.keepLedgerFolds,
    follow: {
      listRepositories: harness.dependencies.listRepositories,
      runRepositoryUpgrade: harness.dependencies.runRepositoryUpgrade,
      runningInstallRoot: harness.dependencies.runningInstallRoot,
      ...(servicePorts === undefined ? {} : { servicePorts }),
    },
  };
}

const cycleResult = (fields: Partial<HostFollowCycleResult>): HostFollowCycleResult => ({
  outcome: "current",
  tag: null,
  code: null,
  activationId: null,
  pass: null,
  handover: false,
  precededBy: null,
  ledgerFolds: null,
  consecutiveSourceFailures: 0,
  backoff: 0,
  ...fields,
});

describe("lervo host upgrade --follow", () => {
  it("plans without writing, then follows one cycle with no Hub configured", async () => {
    const harness = await followHarness();
    harness.releases.push(release("9.9.10"));
    const { io, json, output } = capture();
    const base = ["upgrade", "--follow", "--json"];
    expect(await runHostCommand(base, io, overrides(harness))).toBe(0);
    expect(json()).toMatchObject({
      operation: "host_follow_plan",
      repository: "owner/lervo",
      next: "repository_pass",
      activeVersion: "9.9.9",
    });
    expect(await runHostCommand(["upgrade", "--follow"], io, overrides(harness))).toBe(0);
    expect(output.pop()).toContain("Follow plan for owner/lervo: repository_pass");
    expect(await lstat(harness.layout.follow.statePath).catch(() => null)).toBeNull();
    // Nothing configures a Hub: the follower reads only GitHub Releases and this host. The first
    // pass yields to the newer release at its first repository boundary (ADR-0589).
    expect(await runHostCommand([...base, "--apply", "--once"], io, overrides(harness))).toBe(0);
    expect(json()).toMatchObject({
      operation: "host_follow_cycle",
      outcome: "upgraded",
      tag: "v9.9.10",
      handover: true,
      precededBy: { outcome: "repositories_upgraded", yielded: true },
    });
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.10");
  });

  it("pauses, pins, and resumes on this host", async () => {
    const harness = await followHarness();
    const { io, json } = capture();
    const ports = fakeServicePorts(harness.home, []);
    const run = (...args: string[]) =>
      runHostCommand(["upgrade", "--follow", ...args, "--json"], io, overrides(harness, ports));
    expect(await run("--pause")).toBe(0);
    expect(json()).toMatchObject({ control: { paused: true, pinnedTag: null } });
    expect(await run("--pin", "v9.9.10")).toBe(0);
    expect(await readFollowControl(harness.layout)).toMatchObject({
      paused: true,
      pinnedTag: "v9.9.10",
    });
    expect(await run("--resume")).toBe(0);
    expect(await readFollowControl(harness.layout)).toMatchObject({
      paused: false,
      pinnedTag: null,
    });
    expect(await run("--status")).toBe(0);
    expect(json()).toMatchObject({
      operation: "host_follow_status",
      activeVersion: "9.9.9",
      service: { installed: false },
    });
  });

  it("names a held rollback while the failed release is active (ADR-0897)", async () => {
    const harness = await followHarness();
    const failed = (tag: string) => ({
      tag,
      failedAt: "2026-12-23T00:00:00.000Z",
      code: "node_fleet_readiness_timeout",
      activationId: null,
      rollbackHold: {
        code: "host_follow_rollback_unverified" as const,
        repositories: [{ repositoryRoot: "/repositories/one", readerCode: null }],
      },
    });
    await writeFollowState(harness.layout, {
      ...emptyFollowState(),
      repository: "owner/lervo",
      failedTags: [failed("v9.9.9"), failed("v9.9.8")],
    });
    const { io, json, output } = capture();
    const run = (...args: string[]) =>
      runHostCommand(
        ["upgrade", "--follow", "--status", ...args],
        io,
        overrides(harness, fakeServicePorts(harness.home, [])),
      );
    expect(await run("--json")).toBe(0);
    expect(json().attention).toEqual([
      "host_follow_rollback_unverified: v9.9.9 failed on this host and stays active, because the previous CLI did not say it can read /repositories/one (no answer). Publish a release that fixes v9.9.9; the follower installs it, or run lervo host upgrade --from-release <tag> --repository owner/lervo --apply.",
    ]);
    expect(await run()).toBe(0);
    expect(output.pop()).toContain("not rolled back (host_follow_rollback_unverified)");

    await writeFollowState(harness.layout, {
      ...emptyFollowState(),
      failedTags: [
        {
          ...failed("v9.9.9"),
          rollbackHold: {
            code: "host_follow_rollback_unreadable",
            repositories: [
              { repositoryRoot: "/repositories/one", readerCode: "event_writer_schema_newer" },
            ],
          },
        },
      ],
    });
    expect(await run("--json")).toBe(0);
    expect(json().attention).toEqual([
      expect.stringContaining(
        "the previous CLI cannot read /repositories/one (event_writer_schema_newer).",
      ),
    ]);
  });

  it("prints a next step for a held rollback that this CLI accepts as typed (ADR-0897)", async () => {
    const harness = await followHarness();
    const { io, json } = capture();
    const run = (...args: string[]) =>
      runHostCommand(
        ["upgrade", ...args, "--json"],
        io,
        overrides(harness, fakeServicePorts(harness.home, [])),
      );
    expect(await run("--follow", "--apply", "--once")).toBe(0);
    // v9.9.10 meets a host failure, and the fixture's v9.9.9 answers no repository question.
    harness.releases.push(release("9.9.10"));
    harness.behavior.current = (args) =>
      args.includes("--apply")
        ? { kind: "failed", code: "node_fleet_readiness_timeout" }
        : upgradeResult("ready", { planId: "plan_node" });
    expect(await run("--follow", "--apply", "--once")).toBe(1);
    expect(json()).toMatchObject({ outcome: "rollback_held", tag: "v9.9.10" });

    expect(await run("--follow", "--status")).toBe(0);
    const [attention] = json().attention as string[];
    const printed = /run lervo host (upgrade .+)\.$/u.exec(attention ?? "")?.[1] ?? "";
    harness.releases.push(release("9.9.11"));
    const typed = printed.replace("<tag>", "v9.9.11").split(" ");
    expect(await runHostCommand(typed, io, overrides(harness))).toBe(0);
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.11");
  });

  it("refuses a second follower on the same host", async () => {
    const harness = await followHarness();
    await mkdir(harness.layout.cliDirectory, { recursive: true });
    await writeFile(harness.layout.follow.lockPath, `${process.pid}\n`);
    const { io, json } = capture();
    expect(
      await runHostCommand(
        ["upgrade", "--follow", "--apply", "--once", "--json"],
        io,
        overrides(harness),
      ),
    ).toBe(1);
    expect(json()).toMatchObject({ error: { code: "host_follow_in_progress" } });
    await expect(withFollowLock(harness.layout, async () => 0)).rejects.toMatchObject({
      code: "host_follow_in_progress",
    });
  });

  it("installs the follower service on the runtime link and keeps the shell PATH", async () => {
    const harness = await followHarness();
    const calls: string[][] = [];
    const ports = fakeServicePorts(harness.home, calls);
    const { io, json } = capture();
    const run = (...args: string[]) =>
      runHostCommand(["upgrade", "--follow", ...args, "--json"], io, overrides(harness, ports));
    expect(await run("--service", "install")).toBe(0);
    expect(json()).toMatchObject({ action: "install", configAction: "create" });
    expect(await lstat(harness.layout.follow.runtimePointer).catch(() => null)).toBeNull();
    expect(await run("--service", "install", "--apply")).toBe(0);
    expect(json()).toMatchObject({
      operation: "host_follow_service",
      serviceIdentity: "lervo-host-follow.service",
      change: "install",
    });
    expect(await readlink(harness.layout.follow.runtimePointer)).toBe(
      (await readActiveCli(harness.layout)).packageRoot,
    );
    expect(JSON.parse(await readFile(harness.layout.follow.configPath, "utf8"))).toEqual({
      schemaVersion: 1,
      repository: null,
      binDirectory: harness.layout.binDirectory,
      searchPath: "/opt/gh/bin:/usr/bin",
    });
    // The fake manager writes no unit file; place one where systemd keeps it, then remove it.
    const unit = resolve(harness.home, ".config", "systemd", "user", "lervo-host-follow.service");
    await mkdir(resolve(unit, ".."), { recursive: true });
    await writeFile(unit, "[Unit]\n");
    expect(await run("--service", "remove", "--apply")).toBe(0);
    expect(json()).toMatchObject({ request: "remove", action: "remove", change: "remove" });
    expect(calls.some((args) => args.includes("remove"))).toBe(true);
    const install = calls.find((args) => args.includes("install")) as string[];
    expect(install).toEqual(
      expect.arrayContaining([
        "--runtime",
        "host-follow",
        "--executable",
        resolve(harness.layout.follow.runtimePointer, "dist", "bin.js"),
        "--config",
        harness.layout.follow.configPath,
        "--write",
      ]),
    );
  });

  it("reports an installed definition that this CLI renders differently (ADR-0577)", async () => {
    const harness = await followHarness();
    const unit = resolve(harness.home, ".config", "systemd", "user", "lervo-host-follow.service");
    const fake = fakeServicePorts(harness.home, []);
    // Like the real manager, install writes the reviewed definition where systemd keeps it.
    const ports: HostFollowServicePorts = {
      ...fake,
      async manage(args, options) {
        if (args[args.indexOf("--action") + 1] === "install") {
          await mkdir(resolve(unit, ".."), { recursive: true });
          await writeFile(unit, await readFile(args[args.indexOf("--definition") + 1]!));
        }
        return fake.manage(args, options);
      },
    };
    const { io, json, output } = capture();
    const run = (...args: string[]) =>
      runHostCommand(["upgrade", "--follow", ...args], io, overrides(harness, ports));
    expect(await run("--status", "--json")).toBe(0);
    expect(json()).toMatchObject({ serviceDefinition: "not_installed" });
    expect(await run("--service", "install", "--apply", "--json")).toBe(0);
    expect(await run("--status", "--json")).toBe(0);
    expect(json()).toMatchObject({ serviceDefinition: "current" });
    // A shell whose Node differs, such as nvm against Homebrew, does not make the service outdated.
    const otherShell = { ...ports, nodeExecutable: async () => "/opt/other-node/bin/node" };
    expect(
      await runHostCommand(
        ["upgrade", "--follow", "--status", "--json"],
        io,
        overrides(harness, otherShell),
      ),
    ).toBe(0);
    expect(json()).toMatchObject({ serviceDefinition: "node_changed" });
    // A definition an earlier release rendered, such as a launchd follower in the background.
    await writeFile(unit, "[Unit]\nDescription=Lervo host release follower\n");
    expect(await run("--status", "--json")).toBe(0);
    expect(json()).toMatchObject({ serviceDefinition: "definition_outdated" });
    expect(await run("--json")).toBe(0);
    expect(json()).toMatchObject({
      operation: "host_follow_plan",
      serviceDefinition: "definition_outdated",
    });
    expect(await run("--status")).toBe(0);
    expect(output.pop()).toContain(
      "service definition: outdated (definition_outdated); when no pass is in flight, run lervo host upgrade --follow --service install --apply",
    );
    expect(await run("--service", "install", "--json")).toBe(0);
    expect(json()).toMatchObject({ action: "upgrade" });
  });

  it("parses only coherent follow arguments", () => {
    expect(parseHostFollowArguments(["--follow", "--apply", "--once"]).mode).toEqual({
      kind: "run",
      once: true,
    });
    for (const args of [
      ["--follow", "--once"],
      ["--follow", "--pause", "--resume"],
      ["--follow", "--pin", "latest"],
      ["--follow", "--pause", "--apply"],
      ["--follow", "--service", "restart"],
      ["--follow", "--config", "/c.json"],
      ["--follow", "--apply", "--config", "/c.json", "--repository", "a/b"],
      ["--follow", "--repository", "../x"],
      ["--follow", "--bin-directory", "relative"],
    ]) {
      let failure: unknown = null;
      try {
        parseHostFollowArguments(args);
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({ code: "host_upgrade_arguments_invalid" });
    }
  });

  it("follows the repository this host last installed from, and asks once when none", async () => {
    const harness = await followHarness();
    const seen: string[] = [];
    const recording = {
      ...overrides(harness),
      createSource: (repository: string) => {
        seen.push(repository);
        return harness.source;
      },
    };
    const { io, json } = capture();
    expect(await runHostCommand(["upgrade", "--follow", "--json"], io, recording)).toBe(0);
    expect(seen).toEqual(["owner/lervo"]);
    // A host whose journal names no install source refuses until --repository names one.
    await rm(harness.layout.journalPath);
    expect(await runHostCommand(["upgrade", "--follow", "--json"], io, recording)).toBe(1);
    expect(json()).toMatchObject({ error: { code: "host_follow_repository_unknown" } });
    const ports = fakeServicePorts(harness.home, []);
    const service = (...args: string[]) =>
      runHostCommand(
        ["upgrade", "--follow", "--service", "install", ...args, "--json"],
        io,
        overrides(harness, ports),
      );
    expect(await service()).toBe(1);
    expect(json()).toMatchObject({ blocker: { code: "host_follow_repository_unknown" } });
    expect(await service("--repository", "owner/lervo")).toBe(0);
    expect(json()).toMatchObject({ blocker: null });
    expect(
      await runHostCommand(
        ["upgrade", "--follow", "--repository", "owner/lervo", "--json"],
        io,
        recording,
      ),
    ).toBe(0);
  });
});

describe("runFollowLoop", () => {
  it("sleeps with jitter and backoff, then exits for the service manager on handover", async () => {
    const harness = await followHarness();
    const results = [
      cycleResult({ outcome: "current" }),
      cycleResult({ outcome: "source_unavailable", consecutiveSourceFailures: 1, backoff: 1 }),
      null,
      cycleResult({ outcome: "upgraded", handover: true }),
    ];
    const delays: number[] = [];
    const lines: string[] = [];
    const code = await runFollowLoop({
      layout: harness.layout,
      runCycle: async () => {
        const next = results.shift();
        if (next === null)
          throw Object.assign(new Error("damaged"), { code: "host_follow_state_invalid" });
        return next as HostFollowCycleResult;
      },
      random: () => 0,
      sleep: async (milliseconds) => {
        delays.push(milliseconds);
      },
      log: (line) => lines.push(line),
      now: harness.upgrade.now,
      signal: new AbortController().signal,
    });
    expect(code).toBe(HOST_FOLLOW_HANDOVER_EXIT_CODE);
    expect(delays).toEqual([
      Math.round(FOLLOW_POLL_INTERVAL_MS * 0.8),
      Math.round(2 * FOLLOW_POLL_INTERVAL_MS * 0.8),
      Math.round(2 * FOLLOW_POLL_INTERVAL_MS * 0.8),
    ]);
    expect(lines.map((line) => (JSON.parse(line) as { outcome: string }).outcome)).toEqual([
      "current",
      "source_unavailable",
      "cycle_failed",
      "upgraded",
    ]);
    // The lock is released for the restarted follower.
    await expect(withFollowLock(harness.layout, async () => "free")).resolves.toBe("free");
  });

  /** Runs the follower loop until its first wait and records what it asks of the supervisor. */
  async function superviseRun(harness: FollowHarness, args: string[]) {
    const controller = new AbortController();
    const calls: string[] = [];
    const base = overrides(harness);
    const config = resolve(harness.home, "follow.json");
    await writeFile(
      config,
      JSON.stringify({
        schemaVersion: 1,
        repository: null,
        binDirectory: harness.layout.binDirectory,
        searchPath: "/usr/bin",
      }),
    );
    const { io } = capture();
    const code = await runHostCommand(
      ["upgrade", "--follow", "--apply", ...args.map((arg) => (arg === "@config" ? config : arg))],
      io,
      {
        ...base,
        follow: {
          ...base.follow,
          signal: controller.signal,
          log: () => undefined,
          restoreSearchPath: () => undefined,
          // The first wait ends the loop, as a stop request from the service manager does.
          sleep: async () => {
            controller.abort();
          },
          superviseContextServer: (store) => {
            calls.push(`supervise ${store}`);
            return {
              ensure: async () => {
                calls.push("ensure");
              },
              stop: async () => {
                calls.push("stop");
              },
            };
          },
        },
      },
    );
    return { code, calls };
  }

  it("supervises the host's context server for as long as the service loop runs", async () => {
    const harness = await followHarness();
    const { code, calls } = await superviseRun(harness, ["--config", "@config"]);
    expect(code).toBe(0);
    expect(calls[0]).toBe(`supervise ${resolve(harness.home, ".lervo", "terminal-hooks")}`);
    expect(calls[1]).toBe("ensure");
    expect(calls.filter((call) => call === "ensure").length).toBeGreaterThanOrEqual(2);
    expect(calls.at(-1)).toBe("stop");
  });

  it("runs no context server from a follow run without the service configuration", async () => {
    const harness = await followHarness();
    const { code, calls } = await superviseRun(harness, []);
    expect(code).toBe(0);
    expect(calls).toEqual([]);
  });

  it("starts no context server in a follower that loses the host lock", async () => {
    const harness = await followHarness();
    await mkdir(harness.layout.cliDirectory, { recursive: true });
    await writeFile(harness.layout.follow.lockPath, `${process.pid}\n`);
    const { code, calls } = await superviseRun(harness, ["--config", "@config"]);
    expect(code).toBe(1);
    expect(calls.filter((call) => !call.startsWith("supervise "))).toEqual([]);
  });

  it("stops cleanly when the service manager stops it", async () => {
    const harness = await followHarness();
    const controller = new AbortController();
    let cycles = 0;
    const code = await runFollowLoop({
      layout: harness.layout,
      runCycle: async () => {
        cycles += 1;
        controller.abort();
        return cycleResult({});
      },
      random: Math.random,
      sleep: async () => undefined,
      log: () => undefined,
      now: harness.upgrade.now,
      signal: controller.signal,
    });
    expect([code, cycles]).toEqual([0, 1]);
  });
});
