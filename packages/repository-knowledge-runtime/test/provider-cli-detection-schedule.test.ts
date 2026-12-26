import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { ProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";
import { resolveAdmittedProviderCli } from "../src/provider-cli-admission.js";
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
  const shell = { answers: true };
  const command: ProviderCliDetectionPorts["command"] = async (path, args) => {
    if (args[0] === "--version")
      return { status: "completed", stdout: path.endsWith("claude") ? "2.1.354" : "0.174.0" };
    if (args[1] !== PROVIDER_CLI_LOOKUP) return { status: "completed", stdout: "" };
    lookups += 1;
    return shell.answers
      ? {
          status: "completed",
          stdout: `\0/usr/bin:/bin\0${executable("codex")}\n${executable("claude")}\n`,
        }
      : { status: "failed", stdout: "" };
  };
  const probe = vi.fn(async (identity: { provider: string }) =>
    identity.provider === "claude"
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
  return { home, executable, shell, probe, at };
}

it("starts no login shell for ten minutes while the admitted CLI is unchanged (ADR-1007)", async () => {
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

it("looks again at once when the admitted file was updated", async () => {
  const { at, executable, home } = await host();
  await at(0);
  await writeFile(resolve(home, "next"), "claude, a newer build", { mode: 0o700 });
  await rename(resolve(home, "next"), executable("claude"));
  expect(await at(61)).toEqual({ selected: "claude", lookups: 1 });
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
  // A resolution that does not name it could not select it, so it holds no detection there.
  expect(await at(62)).toEqual({ selected: null, lookups: 1 });
});

it("looks again every minute after a login shell that gave no PATH", async () => {
  const { at, shell, home } = await host();
  await mkdir(resolve(home, ".local/bin"), { recursive: true });
  await writeFile(resolve(home, ".local/bin/claude"), "claude", { mode: 0o700 });
  shell.answers = false;
  // Both lookups of ADR-0762 fail, and a well-known location still gives an admitted CLI.
  expect(await at(0)).toEqual({ selected: "claude", lookups: 2 });
  expect(await at(61)).toEqual({ selected: "claude", lookups: 2 });
});

it("looks again when the clock went back behind the last detection", async () => {
  const { at } = await host();
  await at(0);
  expect(await at(-1)).toEqual({ selected: "claude", lookups: 1 });
});
