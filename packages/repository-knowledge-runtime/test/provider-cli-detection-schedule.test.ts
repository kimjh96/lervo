import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { ProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";
import {
  resolveAdmittedProviderCli,
  type ResolveProviderCliInput,
} from "../src/provider-cli-admission.js";
import {
  PROVIDER_CLI_LOOKUP,
  type ProviderCliDetectionPorts,
} from "../src/provider-cli-detection.js";

const START = Date.parse("2026-12-27T00:00:00Z");
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** One host whose login shell finds `claude` and `codex` in a directory only the shell names. */
async function host() {
  const home = await mkdtemp(resolve(tmpdir(), "lervo-cli-schedule-"));
  roots.push(home);
  const executable = (provider: string) => resolve(home, "shell", provider);
  await mkdir(resolve(home, "shell"));
  for (const provider of ["claude", "codex"])
    await writeFile(executable(provider), provider, { mode: 0o700 });
  let lookups = 0;
  /** Which login shells answer, what theirs names, and whether claude's own command still runs. */
  const shell = { interactive: true, plain: false, names: ["codex", "claude"], claudeRuns: true };
  const command: ProviderCliDetectionPorts["command"] = async (path, args) => {
    if (args[0] === "--version") {
      if (!path.endsWith("claude")) return { status: "completed", stdout: "0.174.0" };
      return shell.claudeRuns
        ? { status: "completed", stdout: "2.1.354" }
        : { status: "failed", stdout: "" };
    }
    if (args[1] !== PROVIDER_CLI_LOOKUP) return { status: "completed", stdout: "" };
    lookups += 1;
    return (args[0] === "-ilc" ? shell.interactive : shell.plain)
      ? {
          status: "completed",
          stdout: `\0/usr/bin:/bin\0${shell.names.map((name) => `${executable(name)}\n`).join("")}`,
        }
      : { status: "failed", stdout: "" };
  };
  const admitted = new Set(["claude"]);
  const probe = vi.fn(async (identity: { provider: string }) =>
    admitted.has(identity.provider)
      ? { admitted: true as const, probeResultHash: sha256("no tools") }
      : {
          admitted: false as const,
          reason: "capabilities_exposed" as const,
          exposedTools: ["exec"],
        },
  );
  const storage = {
    paths: { repositoryRoot: home },
    manifest: { projectId: "prj_provider_cli_test" },
    writableEventSchemaVersion: 4,
    events: { get: () => null, append: () => undefined },
  } as unknown as ProjectStorage;
  /** Resolves `seconds` after the start; returns the selected provider and the lookups it started. */
  const at = async (
    seconds: number,
    options: Partial<Parameters<typeof resolveAdmittedProviderCli>[0]> = {},
  ) => {
    const before = lookups;
    const { selected } = await resolveAdmittedProviderCli({
      storage,
      preferred: "claude",
      allowed: ["claude"],
      directory: resolve(home, "cache"),
      ports: { home, shell: process.execPath, command, prefixes: [] },
      probe,
      now: new Date(START + seconds * 1000),
      ...options,
    });
    return { selected: selected?.provider ?? null, lookups: lookups - before };
  };
  return { home, executable, shell, admitted, probe, at };
}

it("starts no login shell for ten minutes while the last detection gives a CLI (ADR-1008)", async () => {
  const { at, probe } = await host();
  expect(await at(0)).toEqual({ selected: "claude", lookups: 1 });
  expect(await at(61)).toEqual({ selected: "claude", lookups: 0 });
  expect(await at(599)).toEqual({ selected: "claude", lookups: 0 });
  // The time counts from the detection, not from the last use.
  expect(await at(600)).toEqual({ selected: "claude", lookups: 1 });
  expect(probe).toHaveBeenCalledTimes(1);
});

it("starts no login shell for an observer that only reads the cache, for as long", async () => {
  const { at } = await host();
  await at(0);
  expect(await at(599, { admissionMode: "cached" })).toEqual({ selected: "claude", lookups: 0 });
  expect(await at(600, { admissionMode: "cached" })).toEqual({ selected: "claude", lookups: 1 });
});

it("starts no login shell for a CLI updated in place, and probes the new file", async () => {
  const { at, executable, home, probe } = await host();
  await at(0);
  await writeFile(resolve(home, "next"), "claude, a newer build", { mode: 0o700 });
  await rename(resolve(home, "next"), executable("claude"));
  expect(await at(61)).toEqual({ selected: "claude", lookups: 0 });
  expect(probe).toHaveBeenCalledTimes(2);
});

it("looks again every minute when the admitted file is unchanged but no longer runs", async () => {
  const { at, executable, shell, home } = await host();
  await at(0);
  // The node a script CLI needs is gone; the file itself is as it was.
  shell.claudeRuns = false;
  await writeFile(executable("claude"), "claude", { mode: 0o700 });
  expect(await at(61)).toEqual({ selected: null, lookups: 1 });
  shell.claudeRuns = true;
  const cache = JSON.parse(await readFile(resolve(home, "cache/current.json"), "utf8"));
  expect(cache.detectedAt).toBe(new Date(START + 61_000).toISOString());
  expect(await at(122)).toEqual({ selected: "claude", lookups: 0 });
});

it("finds a CLI only the login shell names a minute after the admitted one is paused", async () => {
  const { at, shell, admitted } = await host();
  shell.names = ["claude"];
  admitted.add("codex");
  const both = { allowed: ["claude", "codex"] as const };
  expect(await at(0, both)).toEqual({ selected: "claude", lookups: 1 });
  shell.names = ["claude", "codex"];
  const paused = { ...both, providerPaused: async (provider: string) => provider === "claude" };
  expect(await at(30, paused)).toEqual({ selected: null, lookups: 0 });
  expect(await at(61, paused)).toEqual({ selected: "codex", lookups: 1 });
});

it("probes a paused provider once when it looks again in the same resolution", async () => {
  const { at, admitted, probe } = await host();
  await at(0);
  admitted.clear();
  probe.mockClear();
  const pause = {
    paused: true,
    resetAt: null,
    nextReprobeAt: new Date(START).toISOString(),
  } as Awaited<ReturnType<NonNullable<ResolveProviderCliInput["providerPaused"]>>>;
  probe.mockResolvedValue({ admitted: false, reason: "probe_failed", exposedTools: [] } as never);
  expect(await at(61, { providerPaused: async () => pause })).toEqual({
    selected: null,
    lookups: 1,
  });
  expect(probe).toHaveBeenCalledTimes(1);
});

it("looks again every minute when the admitted file is gone", async () => {
  const { at, executable } = await host();
  await at(0);
  await rm(executable("claude"));
  expect(await at(61)).toEqual({ selected: null, lookups: 1 });
  expect(await at(100)).toEqual({ selected: null, lookups: 0 });
  expect(await at(122)).toEqual({ selected: null, lookups: 1 });
});

it("looks again every minute for a repository none of whose allowed providers is admitted", async () => {
  const { at } = await host();
  await at(0);
  const codexOnly = { preferred: "codex", allowed: ["codex"] } as const;
  expect(await at(30, codexOnly)).toEqual({ selected: null, lookups: 0 });
  expect(await at(61, codexOnly)).toEqual({ selected: null, lookups: 1 });
});

it("looks again every minute when the admitted CLI is one only another caller named", async () => {
  const { at, executable, home } = await host();
  await rm(executable("claude"));
  const named = resolve(home, "named", "claude");
  await mkdir(resolve(home, "named"));
  await writeFile(named, "claude", { mode: 0o700 });
  expect(await at(0, { executable: named })).toEqual({ selected: "claude", lookups: 1 });
  expect(await at(61, { executable: named })).toEqual({ selected: "claude", lookups: 0 });
  // A resolution that does not name it selects nothing from the last detection, so it looks again.
  expect(await at(62)).toEqual({ selected: null, lookups: 1 });
});

it("looks again every minute after a login shell that gave no PATH", async () => {
  const { at, shell, home } = await host();
  await mkdir(resolve(home, ".local/bin"), { recursive: true });
  await writeFile(resolve(home, ".local/bin/claude"), "claude", { mode: 0o700 });
  shell.interactive = false;
  // Both lookups of ADR-0762 fail, and a well-known location still gives an admitted CLI.
  expect(await at(0)).toEqual({ selected: "claude", lookups: 2 });
  expect(await at(61)).toEqual({ selected: "claude", lookups: 2 });
});

it("looks again every minute after only the plain login shell answered", async () => {
  const { at, shell } = await host();
  shell.interactive = false;
  shell.plain = true;
  expect(await at(0)).toEqual({ selected: "claude", lookups: 2 });
  expect(await at(59)).toEqual({ selected: "claude", lookups: 0 });
  shell.interactive = true;
  expect(await at(61)).toEqual({ selected: "claude", lookups: 1 });
  expect(await at(122)).toEqual({ selected: "claude", lookups: 0 });
});

it("looks again every minute after a detection an older build kept", async () => {
  const { at, home } = await host();
  await at(0);
  const file = resolve(home, "cache/current.json");
  const { interactiveLogin, ...older } = JSON.parse(await readFile(file, "utf8"));
  expect(interactiveLogin).toBe(true);
  await writeFile(file, JSON.stringify(older), { mode: 0o600 });
  expect(await at(61)).toEqual({ selected: "claude", lookups: 1 });
});

it("looks again when the clock went back behind the last detection", async () => {
  const { at } = await host();
  await at(0);
  expect(await at(-1)).toEqual({ selected: "claude", lookups: 1 });
});
