import { recordWorkerProviderSelection } from "../src/provider-cli-selection.js";
import { runProviderCliCommand } from "../src/provider-cli-command.js";
import { createReadStream } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { ProjectStorage } from "@lervo/project-storage";
import { programInBand } from "@lervo/node-work-admission";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";
import {
  detectProviderCliPaths,
  LOGIN_SHELL_LOOKUPS,
  PROVIDER_CLI_LOOKUP,
  defaultProviderCliDetectionPorts,
  identifyProviderCli,
  executableRealPath,
  type ProviderCliDetectionPorts,
} from "../src/provider-cli-detection.js";
import { resolveAdmittedProviderCli } from "../src/provider-cli-admission.js";
import {
  invalidateProviderCliFailures,
  tryInvalidateProviderCliFailures,
} from "../src/provider-cli-invalidation.js";
import { acquireSqliteFileLock } from "@lervo/sqlite-connection";
import { KnowledgeProviderAvailabilityError } from "@lervo/repository-knowledge-compiler";
import { KnowledgeConvergenceRuntimeError } from "../src/failure.js";
import { providerCliFindings, readProviderCliProjection } from "../src/provider-cli-findings.js";

const roots: string[] = [];
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) };
});
afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const home = await mkdtemp(resolve(tmpdir(), "lervo-cli-admission-"));
  roots.push(home);
  const shell = process.execPath;
  const codex = resolve(home, "shell/codex");
  const claude = resolve(home, ".local/bin/claude");
  for (const path of [codex, claude]) {
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, "original", { mode: 0o700 });
  }
  const events = new Map<string, unknown>();
  const storage = {
    paths: { repositoryRoot: home },
    manifest: { projectId: "prj_provider_cli_test" },
    writableEventSchemaVersion: 4,
    events: {
      get: (id: string) => events.get(id) ?? null,
      append: (event: { eventId: string }) => {
        events.set(event.eventId, event);
      },
    },
  } as unknown as ProjectStorage;
  const command = vi.fn<ProviderCliDetectionPorts["command"]>(async (_exe, args) =>
    args[0] === "--version"
      ? {
          status: "completed",
          stdout: _exe.includes("claude") ? "2.1.308 (Claude Code)" : "codex-cli 0.166.0",
        }
      : {
          status: "completed",
          stdout:
            args[1] === PROVIDER_CLI_LOOKUP
              ? `\0/usr/bin:/bin\0${codex}\nclaude='claude --dangerously-skip-permissions'\n`
              : "",
        },
  );
  const ports: ProviderCliDetectionPorts = { home, shell, command, prefixes: [] };
  const probe = vi.fn(async (identity: { provider: string }) =>
    identity.provider === "codex"
      ? {
          admitted: false as const,
          reason: "capabilities_exposed" as const,
          exposedTools: ["exec", "spawn_agent"],
        }
      : { admitted: true as const, probeResultHash: sha256("no tools") },
  );
  const input = {
    storage,
    preferred: "codex" as const,
    allowed: ["codex", "claude"] as const,
    directory: resolve(home, "cache"),
    ports,
    probe,
    now: new Date("2026-10-31T00:00:00Z"),
  };
  return { home, codex, claude, events, input, ports, probe };
}

it("finds the login executable and Claude native location while rejecting aliases, relative paths and nonexecutables", async () => {
  const f = await fixture();
  const result = await detectProviderCliPaths(f.ports);
  expect(result.paths.codex).toContain(f.codex);
  expect(result.paths.claude).toContain(f.claude);
  expect(result.paths.claude.join()).not.toContain("dangerously");
  expect(f.ports.command).toHaveBeenCalledTimes(1);
  expect(f.ports.command).toHaveBeenCalledWith(
    process.execPath,
    ["-ilc", PROVIDER_CLI_LOOKUP, "lervo-provider-lookup", "codex", "claude"],
    5000,
    expect.objectContaining({ HOME: f.home, SHELL: process.execPath }),
  );
  expect(await executableRealPath("claude")).toBeNull();
  expect(await executableRealPath(f.home)).toBeNull();
  await chmod(f.codex, 0o600);
  expect(await executableRealPath(f.codex)).toBeNull();
});

it.each(["failed", "timed_out"] as const)(
  "reports shell %s and continues only with well-known locations",
  async (status) => {
    const f = await fixture();
    f.ports.command = async () => ({ status, stdout: f.codex });
    const result = await detectProviderCliPaths(f.ports);
    expect(result.failure).toBe(
      status === "timed_out" ? "login_shell_timed_out" : "login_shell_failed",
    );
    expect(result.paths.codex).not.toContain(f.codex);
    expect(result.paths.claude).toContain(f.claude);
  },
);

it.each(["failed", "timed_out"] as const)(
  "asks the login shell alone when the interactive shell %s",
  async (status) => {
    const f = await fixture();
    const calls: string[] = [];
    f.ports.command = async (_executable, args) => {
      calls.push(args[0]!);
      return args[0] === "-ilc"
        ? { status, stdout: `\0/interactive/bin\0${f.codex}\n` }
        : { status: "completed", stdout: `\0/login/bin:/usr/bin\0${f.codex}\n` };
    };
    const result = await detectProviderCliPaths(f.ports);
    expect(calls).toEqual(["-ilc", "-lc"]);
    expect(result.failure).toBeNull();
    expect(result.environment.PATH).toBe("/login/bin:/usr/bin");
    expect(result.paths.codex).toContain(f.codex);
  },
);

it("keeps the PATH of the interactive shell, where installers such as bun add their directory", async () => {
  const f = await fixture();
  const shell = resolve(f.home, "startup-files-shell");
  await writeFile(
    shell,
    `#!/bin/sh\ncase "$1" in -ilc) PATH="${f.home}/.bun/bin:/usr/bin:/bin";; *) PATH=/usr/bin:/bin;; esac\nexport PATH\nscript=$2\nshift 3\neval "$script"\n`,
    { mode: 0o700 },
  );
  const result = await detectProviderCliPaths({
    ...f.ports,
    shell,
    command: runProviderCliCommand,
  });
  expect(result.failure).toBeNull();
  expect(result.environment.PATH).toBe(`${f.home}/.bun/bin:/usr/bin:/bin`);
});

it("starts both login shells through the call its ports give, with the same script and limits", async () => {
  const f = await fixture();
  const calls: unknown[] = [];
  const result = await detectProviderCliPaths({
    ...f.ports,
    shellStartedAs: (program) => ({ command: "/band", args: [program.command, ...program.args] }),
    command: async (executable, args, timeoutMs) => {
      calls.push([executable, args[0], args[1], timeoutMs]);
      return args[1] === "-ilc"
        ? { status: "timed_out", stdout: "" }
        : { status: "completed", stdout: "\0/login/bin\0" };
    },
  });
  const shell = await realpath(f.ports.shell);
  expect(calls).toEqual(
    LOGIN_SHELL_LOOKUPS.map(({ flags, timeoutMs }) => ["/band", shell, flags, timeoutMs]),
  );
  expect(result).toMatchObject({
    failure: null,
    interactiveLogin: false,
    interactiveFailure: "login_shell_timed_out",
  });
});

it("asks the login shell as an application does, outside the background band (ADR-1182)", () => {
  const program = { command: "/bin/zsh", args: ["-ilc", "script"] };
  expect(defaultProviderCliDetectionPorts().shellStartedAs?.(program)).toEqual(
    programInBand(program, "application"),
  );
});

it("falls back from rejected Codex to admitted Claude without weakening the contract", async () => {
  const f = await fixture();
  const result = await resolveAdmittedProviderCli(f.input);
  expect(result.selected).toMatchObject({
    provider: "claude",
    executable: f.claude,
    version: "2.1.308",
  });
  expect(result.projection.providers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        provider: "codex",
        admitted: false,
        exposedTools: ["exec", "spawn_agent"],
      }),
      expect.objectContaining({ provider: "claude", admitted: true }),
    ]),
  );
  const events = JSON.stringify([...f.events.values()]);
  expect(events).toContain("provider.cli.rejected");
  expect(events).toContain("provider.cli.admitted");
  expect(events).not.toContain(f.home);
  expect(events).not.toContain("dangerously");
  expect((await stat(resolve(f.home, "cache/current.json"))).mode & 0o777).toBe(0o600);
  expect((await stat(resolve(f.home, "cache"))).mode & 0o777).toBe(0o700);
});

it("reuses admission only for the exact real path, version and content, including retargeted links", async () => {
  const f = await fixture();
  await resolveAdmittedProviderCli(f.input);
  expect(f.probe).toHaveBeenCalledTimes(2);
  await resolveAdmittedProviderCli(f.input);
  expect(f.probe).toHaveBeenCalledTimes(2);
  await writeFile(f.claude, "updated bytes");
  await resolveAdmittedProviderCli(f.input);
  expect(f.probe).toHaveBeenCalledTimes(3);
  const replacement = resolve(f.home, "new-claude");
  await writeFile(replacement, "another executable", { mode: 0o700 });
  await unlink(f.claude);
  await symlink(replacement, f.claude);
  await resolveAdmittedProviderCli(f.input);
  expect(f.probe).toHaveBeenCalledTimes(4);
  await writeFile(f.codex, "new codex version");
  await writeFile(replacement, "new claude version");
  f.ports.command = async (_exe, args) =>
    args[0] === "--version"
      ? { status: "completed", stdout: "3.0.0" }
      : { status: "completed", stdout: "" };
  await resolveAdmittedProviderCli(f.input);
  expect(f.probe).toHaveBeenCalledTimes(6);
});

it("keeps an admitted result while detection alternates between two login PATHs", async () => {
  const f = await fixture();
  let loginPath = "/usr/bin:/bin";
  f.ports.command = vi.fn<ProviderCliDetectionPorts["command"]>(async (executable, args) =>
    args[0] === "--version"
      ? {
          status: "completed",
          stdout: executable.includes("claude") ? "2.1.308 (Claude Code)" : "codex-cli 0.166.0",
        }
      : {
          status: "completed",
          stdout: args[1] === PROVIDER_CLI_LOOKUP ? `\0${loginPath}\0${f.codex}\n` : "",
        },
  );
  const input = { ...f.input, preferred: "claude" as const, allowed: ["claude"] as const };
  // Far enough apart that each resolution asks the login shell again (ADR-1009).
  const at = (minutes: number) => new Date(Date.parse("2026-10-31T00:00:00Z") + minutes * 60_000);
  const resolveAt = async (minutes: number) =>
    (await resolveAdmittedProviderCli({ ...input, now: at(minutes) })).selected?.provider;
  expect(await resolveAt(0)).toBe("claude");
  loginPath = `${f.home}/fallback/bin:/usr/bin:/bin`;
  expect(await resolveAt(11)).toBe("claude");
  expect(f.probe).toHaveBeenCalledTimes(2);
  loginPath = "/usr/bin:/bin";
  expect(await resolveAt(22)).toBe("claude");
  loginPath = `${f.home}/fallback/bin:/usr/bin:/bin`;
  expect(await resolveAt(33)).toBe("claude");
  expect(f.probe).toHaveBeenCalledTimes(2);
  const cache = JSON.parse(await readFile(resolve(f.home, "cache/current.json"), "utf8"));
  expect(
    cache.identities.filter((identity: { provider: string }) => identity.provider === "claude"),
  ).toHaveLength(2);
  expect(cache.entries).toHaveLength(2);
  await writeFile(f.claude, "updated bytes");
  expect(await resolveAt(44)).toBe("claude");
  expect(f.probe).toHaveBeenCalledTimes(3);
  const replaced = JSON.parse(await readFile(resolve(f.home, "cache/current.json"), "utf8"));
  expect(replaced.entries).toHaveLength(1);
});

it("reports provider_not_admitted until an admitted allowed executable appears", async () => {
  const f = await fixture();
  await rm(f.claude);
  const missing = await resolveAdmittedProviderCli(f.input);
  expect(missing.selected).toBeNull();
  expect(providerCliFindings(missing.projection)).toContainEqual(
    expect.objectContaining({ code: "provider_not_admitted", actor: "provider admission" }),
  );
  await writeFile(f.claude, "installed later", { mode: 0o700 });
  const available = await resolveAdmittedProviderCli(f.input);
  expect(available.selected?.provider).toBe("claude");
  expect(available.projection.waiting).toBe(false);
  expect(providerCliFindings(available.projection).map((finding) => finding.code)).not.toContain(
    "provider_not_admitted",
  );
});

it("never selects a provider outside delegation scope and honors optional executable overrides", async () => {
  const f = await fixture();
  const onlyCodex = await resolveAdmittedProviderCli({ ...f.input, allowed: ["codex"] });
  expect(onlyCodex.selected).toBeNull();
  await mkdir(resolve(f.home, ".lervo"), { recursive: true });
  const override = resolve(f.home, "custom-claude");
  await writeFile(override, "owner executable", { mode: 0o700 });
  await writeFile(
    resolve(f.home, ".lervo/provider-clis.json"),
    JSON.stringify({ schemaVersion: 1, executables: { claude: override } }),
  );
  const selected = await resolveAdmittedProviderCli(f.input);
  expect(selected.selected?.executable).toBe(override);
});

it("names why each unprobed candidate was skipped, and lists the candidates a waiting finding waits on (pli_91e2319f)", async () => {
  const f = await fixture();
  // Delegation excludes Claude: it is never probed, and waiting names it with Codex's rejection.
  const onlyCodex = await resolveAdmittedProviderCli({ ...f.input, allowed: ["codex"] });
  expect(onlyCodex.projection.providers).toEqual([
    expect.objectContaining({ provider: "codex", admitted: false, reason: "capabilities_exposed" }),
    expect.objectContaining({ provider: "claude", admitted: false, reason: "outside_delegation" }),
  ]);
  expect(providerCliFindings(onlyCodex.projection)).toContainEqual({
    code: "provider_not_admitted",
    severity: "attention",
    actor: "provider admission",
    detail: "codex:0.166.0:capabilities_exposed,claude:2.1.308:outside_delegation",
  });
  // A skip is not a rejection: it raises no provider_cli_rejected finding of its own.
  expect(
    providerCliFindings(onlyCodex.projection).filter(
      (finding) => finding.code === "provider_cli_rejected",
    ),
  ).toEqual([expect.objectContaining({ detail: "codex:0.166.0:capabilities_exposed" })]);

  // Claude admitted first: Codex, never probed before, is skipped and is no reason to wait.
  await rm(resolve(f.home, "cache"), { recursive: true, force: true });
  f.probe.mockClear();
  const claudeFirst = await resolveAdmittedProviderCli({ ...f.input, preferred: "claude" });
  expect(f.probe).toHaveBeenCalledTimes(1);
  expect(claudeFirst.projection.providers).toContainEqual(
    expect.objectContaining({
      provider: "codex",
      admitted: false,
      reason: "earlier_candidate_admitted",
    }),
  );
  expect(providerCliFindings(claudeFirst.projection).map((finding) => finding.code)).toEqual([
    "provider_cli_detected",
    "provider_cli_admitted",
    "provider_cli_detected",
  ]);
});

it("reports a waiting projection with no detected candidate as none_detected", () => {
  expect(
    providerCliFindings({
      observedAt: "2026-10-31T00:00:00Z",
      detectionFailure: null,
      providers: [],
      selected: null,
      waiting: true,
    }),
  ).toEqual([
    {
      code: "provider_not_admitted",
      severity: "attention",
      actor: "provider admission",
      detail: "none_detected",
    },
  ]);
});

it("names probe_budget_spent on every later path of a provider whose budget refusal paused it (pli_30515d4b)", async () => {
  const f = await fixture();
  const other = resolve(f.home, "other/claude");
  await mkdir(resolve(other, ".."), { recursive: true });
  await writeFile(other, "other bytes", { mode: 0o700 });
  f.probe.mockRejectedValue(
    Object.assign(new Error("budget denied"), { code: "normalization_budget_exceeded" }),
  );
  const { projection } = await resolveAdmittedProviderCli({
    ...f.input,
    preferred: "claude",
    allowed: ["claude"],
    executable: other,
  });
  // The refusal spends the one call; the provider's second path is skipped for the same reason.
  expect(f.probe).toHaveBeenCalledTimes(1);
  expect(projection.providers.map((cli) => [cli.provider, cli.reason])).toEqual([
    ["claude", "probe_budget_spent"],
    ["claude", "probe_budget_spent"],
    ["codex", "outside_delegation"],
  ]);
});

const waitingOn = (providers: readonly (string | null)[]) =>
  ({
    observedAt: "2026-10-31T00:00:00Z",
    detectionFailure: null,
    selected: null,
    waiting: true,
    providers: providers.map((reason, index) => ({
      provider: "claude" as const,
      version: `2.1.${index}`,
      executableHash: `sha256:${"a".repeat(64)}`,
      admitted: false,
      reason,
      exposedTools: [],
    })),
  }) as unknown as Parameters<typeof providerCliFindings>[0];

it("shows a skip reason a projection from before skip reasons left null as unknown (pli_30515d4b)", () => {
  expect(providerCliFindings(waitingOn([null]))).toEqual([
    {
      code: "provider_not_admitted",
      severity: "attention",
      actor: "provider admission",
      detail: "claude:2.1.0:unknown",
    },
    {
      code: "provider_cli_detected",
      severity: "info",
      actor: "provider admission",
      detail: "claude:2.1.0",
    },
  ]);
});

it("keeps the waiting finding and every budget finding within 32 when many candidates are spent (pli_30515d4b)", () => {
  const twenty = providerCliFindings(
    waitingOn(Array.from({ length: 20 }, () => "probe_budget_spent")),
  );
  expect(twenty).toHaveLength(32);
  expect(twenty[0]).toEqual(
    expect.objectContaining({
      code: "provider_not_admitted",
      detail: Array.from(
        { length: 20 },
        (_, index) => `claude:2.1.${index}:probe_budget_spent`,
      ).join(","),
    }),
  );
  expect(
    twenty.filter((finding) => finding.detail?.match(/^claude:2\.1\.\d+:probe_budget_spent$/)),
  ).toHaveLength(20);
  // Only plain detected lines give way: 32 - 1 waiting - 20 budget findings leaves 11.
  expect(twenty.filter((finding) => finding.code === "provider_cli_detected")).toHaveLength(11);

  const forty = providerCliFindings(
    waitingOn(Array.from({ length: 40 }, () => "probe_budget_spent")),
  );
  expect(forty).toHaveLength(32);
  expect(forty[0]?.detail?.split(",")).toHaveLength(40);
});

it("exposes detection, admission, rejection and waiting through continuity and agent-owned attention", async () => {
  const f = await fixture();
  const { projection } = await resolveAdmittedProviderCli(f.input);
  const state = await readProviderCliProjection(f.home);
  expect(state).toEqual(projection);
  const findings = providerCliFindings(state);
  expect(findings.map((finding) => finding.code)).toEqual(
    expect.arrayContaining([
      "provider_cli_detected",
      "provider_cli_admitted",
      "provider_cli_rejected",
    ]),
  );
  expect(findings.every((finding) => finding.actor === "provider admission")).toBe(true);
  expect(
    await readFile(resolve(f.home, ".lervo/state/knowledge/provider-clis.json"), "utf8"),
  ).not.toContain(f.home);
});

it("discovers npm global and the nvm default with the same algorithm on either host", async () => {
  const f = await fixture();
  const prefix = resolve(f.home, "npm-global");
  await mkdir(resolve(f.home, ".nvm/alias"), { recursive: true });
  await mkdir(resolve(f.home, ".nvm/versions/node/v24.1.0/bin"), { recursive: true });
  await writeFile(resolve(f.home, ".nvm/alias/default"), "v24.1.0\n");
  await writeFile(resolve(f.home, ".npmrc"), `prefix=${prefix}\n`);
  const paths = (await detectProviderCliPaths(f.ports)).paths;
  expect(paths.codex).toContain(resolve(prefix, "bin/codex"));
  expect(paths.claude).toContain(resolve(f.home, ".nvm/versions/node/v24.1.0/bin/claude"));
});

it("does not admit an identity that changes while probing and retries transient rejections on schedule", async () => {
  const f = await fixture();
  const probe = vi.fn(async (identity: { provider: string }) => {
    if (identity.provider === "claude") await writeFile(f.claude, "changed while probing");
    return { admitted: true as const, probeResultHash: sha256("passed") };
  });
  const result = await resolveAdmittedProviderCli({ ...f.input, allowed: ["claude"], probe });
  expect(result.selected).toBeNull();
  expect(result.projection.providers).toContainEqual(
    expect.objectContaining({ provider: "claude", reason: "identity_changed" }),
  );
  const failed = vi.fn(async () => ({
    admitted: false as const,
    reason: "probe_timed_out" as const,
    exposedTools: [],
  }));
  await resolveAdmittedProviderCli({ ...f.input, allowed: ["codex"], probe: failed });
  const before = failed.mock.calls.length;
  await resolveAdmittedProviderCli({ ...f.input, allowed: ["codex"], probe: failed });
  expect(failed).toHaveBeenCalledTimes(before);
  await resolveAdmittedProviderCli({
    ...f.input,
    allowed: ["codex"],
    probe: failed,
    now: new Date(f.input.now.getTime() + 60_001),
  });
  expect(failed).toHaveBeenCalledTimes(before + 1);
});

it.each([
  [25, "timed_out"],
  [26, "timed_out"],
  [26, "failed"],
  [26, "threw"],
] as const)(
  "records an identity re-check that did not finish after the probe as unfinished, not changed, at writer %i when it %s",
  async (writer, failure) => {
    const f = await fixture();
    (f.input.storage as { writableEventSchemaVersion: number }).writableEventSchemaVersion = writer;
    const command = f.ports.command;
    let probed = false;
    const ports: ProviderCliDetectionPorts = {
      ...f.ports,
      command: vi.fn<ProviderCliDetectionPorts["command"]>(async (executable, args, ...rest) =>
        probed && args[0] === "--version"
          ? failure === "threw"
            ? Promise.reject(new Error("spawn failed"))
            : { status: failure, stdout: "" }
          : command(executable, args, ...rest),
      ),
    };
    const probe = vi.fn(async () => {
      probed = true;
      return { admitted: true as const, probeResultHash: sha256("passed") };
    });
    const result = await resolveAdmittedProviderCli({
      ...f.input,
      ports,
      allowed: ["claude"],
      probe,
    });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(result.selected).toBeNull();
    expect(result.projection.providers).toContainEqual(
      expect.objectContaining({
        provider: "claude",
        admitted: false,
        reason: "identity_check_unfinished",
      }),
    );
    const rejected = [...f.events.values()].filter(
      (event) => (event as { type: string }).type === "provider.cli.rejected",
    );
    // Schemas 1 through 25 have no reason for it, so a writer below 26 records no event.
    expect(rejected).toEqual(
      writer < 26
        ? []
        : [
            expect.objectContaining({
              schemaVersion: 26,
              payload: expect.objectContaining({
                provider: "claude",
                reason: "identity_check_unfinished",
              }),
            }),
          ],
    );
    // The transient backoff applies: no new probe before 60 seconds, one after.
    probed = false;
    await resolveAdmittedProviderCli({ ...f.input, ports, allowed: ["claude"], probe });
    expect(probe).toHaveBeenCalledTimes(1);
    probed = false;
    const retried = await resolveAdmittedProviderCli({
      ...f.input,
      ports: f.ports,
      allowed: ["claude"],
      probe: vi.fn(async () => ({ admitted: true as const, probeResultHash: sha256("passed") })),
      now: new Date(f.input.now.getTime() + 60_001),
    });
    expect(retried.selected).toMatchObject({ provider: "claude" });
  },
);

it.each([
  ["the executable is removed", "removed"],
  ["the executable is no longer executable", "not_executable"],
  ["the version command answers without a version", "unreadable_version"],
  ["the file is rewritten while the version command times out", "rewritten_during_timeout"],
] as const)(
  "records a finished re-check that observed a difference as changed, not unfinished, when %s",
  async (_name, change) => {
    const f = await fixture();
    (f.input.storage as { writableEventSchemaVersion: number }).writableEventSchemaVersion = 26;
    const command = f.ports.command;
    let probed = false;
    const ports: ProviderCliDetectionPorts = {
      ...f.ports,
      command: vi.fn<ProviderCliDetectionPorts["command"]>(async (executable, args, ...rest) => {
        if (!probed || args[0] !== "--version") return command(executable, args, ...rest);
        if (change === "unreadable_version") return { status: "completed", stdout: "Claude Code" };
        if (change === "rewritten_during_timeout") {
          await writeFile(f.claude, "rewritten", { mode: 0o700 });
          return { status: "timed_out", stdout: "" };
        }
        return command(executable, args, ...rest);
      }),
    };
    const probe = vi.fn(async () => {
      probed = true;
      if (change === "removed") await unlink(f.claude);
      if (change === "not_executable") await chmod(f.claude, 0o600);
      return { admitted: true as const, probeResultHash: sha256("passed") };
    });
    const result = await resolveAdmittedProviderCli({
      ...f.input,
      ports,
      allowed: ["claude"],
      probe,
    });
    expect(result.selected).toBeNull();
    expect(result.projection.providers).toContainEqual(
      expect.objectContaining({ provider: "claude", admitted: false, reason: "identity_changed" }),
    );
    expect(
      [...f.events.values()].filter(
        (event) => (event as { type: string }).type === "provider.cli.rejected",
      ),
    ).toEqual([
      expect.objectContaining({
        schemaVersion: 4,
        payload: expect.objectContaining({ provider: "claude", reason: "identity_changed" }),
      }),
    ]);
  },
);

it("publishes detected providers without model probes when continuity only observes cached admission", async () => {
  const f = await fixture();
  const observed = await resolveAdmittedProviderCli({ ...f.input, admissionMode: "cached" });
  expect(f.probe).not.toHaveBeenCalled();
  expect(observed.projection.providers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ provider: "codex", admitted: false, reason: "cached_observer" }),
      expect.objectContaining({ provider: "claude", admitted: false, reason: "cached_observer" }),
    ]),
  );
  const admitted = await resolveAdmittedProviderCli(f.input);
  const replayed = await resolveAdmittedProviderCli({ ...f.input, admissionMode: "cached" });
  expect(replayed.projection.providers).toEqual(admitted.projection.providers);
  expect(f.probe).toHaveBeenCalledTimes(2);
});

it("removes aliases and functions before finding the real installed executable", async () => {
  const f = await fixture();
  const shell = resolve(f.home, "login-shell");
  const marker = resolve(f.home, "alias-executed");
  // POSIX-mode bash (macOS /bin/sh) would expand an earlier alias inside `codex()`.
  await writeFile(
    shell,
    `#!/bin/sh
codex() { touch "${marker}"; }
alias codex='touch "${marker}"'
PATH="${resolve(f.codex, "..")}:/usr/bin:/bin"
export PATH
script=$2
shift 3
eval "$script"
`,
    { mode: 0o700 },
  );
  const result = await detectProviderCliPaths({
    ...f.ports,
    shell,
    command: runProviderCliCommand,
  });
  expect(result.paths.codex[0]).toBe(f.codex);
  expect(result.environment.PATH).toBe(`${resolve(f.codex, "..")}:/usr/bin:/bin`);
  await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([".volta/bin", ".asdf/shims", ".local/share/mise/shims"])(
  "finds %s shims after shell failure and preserves the invocation name",
  async (directory) => {
    const f = await fixture();
    const bin = resolve(f.home, directory);
    await mkdir(bin, { recursive: true });
    const dispatcher = resolve(f.home, "dispatcher");
    await writeFile(
      dispatcher,
      '#!/bin/sh\ncase "$0" in */codex) echo 1.2.3;; *) exit 1;; esac\n',
      { mode: 0o700 },
    );
    const shim = resolve(bin, "codex");
    await symlink(dispatcher, shim);
    const ports = { ...f.ports, shell: "/missing-shell", command: runProviderCliCommand };
    const detection = await detectProviderCliPaths(ports);
    expect(detection.failure).toBe("login_shell_failed");
    expect(detection.paths.codex).toContain(shim);
    const identity = await identifyProviderCli("codex", shim, ports, detection.environment);
    expect(identity).toMatchObject({
      executable: shim,
      realPath: await realpath(dispatcher),
      version: "1.2.3",
    });
  },
);

it("uses the account home and shell when HOME and SHELL are absent or empty", async () => {
  for (const value of [undefined, ""]) {
    vi.stubEnv("HOME", value);
    vi.stubEnv("SHELL", value);
    const ports = defaultProviderCliDetectionPorts();
    expect(ports.home.startsWith("/")).toBe(true);
    expect(ports.shell.startsWith("/")).toBe(true);
  }
  vi.unstubAllEnvs();
});

it("never probes a later candidate after the preferred provider is admitted", async () => {
  const f = await fixture();
  const probe = vi.fn(async () => ({ admitted: true as const, probeResultHash: sha256("passed") }));
  const result = await resolveAdmittedProviderCli({ ...f.input, probe });
  expect(result.selected?.provider).toBe("codex");
  expect(probe).toHaveBeenCalledTimes(1);
  expect(probe).toHaveBeenCalledWith(expect.objectContaining({ provider: "codex" }));
  expect(result.projection.selected).toBeNull();
});

it.each(["later_candidate", "outside_delegation"])(
  "caches unprobed native detection identities for %s",
  async (reason) => {
    const f = await fixture();
    for (const path of [f.codex, f.claude])
      await writeFile(path, Buffer.from("7f454c4601020304", "hex"));
    const probe = vi.fn(async () => ({
      admitted: true as const,
      probeResultHash: sha256("passed"),
    }));
    const input = {
      ...f.input,
      probe,
      allowed: reason === "outside_delegation" ? (["codex"] as const) : f.input.allowed,
    };
    await resolveAdmittedProviderCli(input);
    expect(probe).toHaveBeenCalledTimes(1);
    const cache = JSON.parse(await readFile(resolve(f.home, "cache/current.json"), "utf8"));
    expect(cache.identities).toHaveLength(2);
    expect(cache.entries).toHaveLength(1);
    const versions = vi
      .mocked(f.ports.command)
      .mock.calls.filter((call) => call[1][0] === "--version").length;
    const hashes = vi.mocked(createReadStream).mock.calls.length;
    await resolveAdmittedProviderCli(input);
    await resolveAdmittedProviderCli({ ...input, admissionMode: "cached" });
    expect(createReadStream).toHaveBeenCalledTimes(hashes);
    expect(
      vi.mocked(f.ports.command).mock.calls.filter((call) => call[1][0] === "--version"),
    ).toHaveLength(versions);
    const fallback = await resolveAdmittedProviderCli({
      ...input,
      preferred: "claude",
      allowed: f.input.allowed,
    });
    expect(fallback.selected?.provider).toBe("claude");
    expect(probe).toHaveBeenCalledTimes(2);
    expect(createReadStream).toHaveBeenCalledTimes(hashes);
    await writeFile(f.claude, Buffer.from("7f454c460102030405", "hex"));
    await resolveAdmittedProviderCli({ ...input, preferred: "claude", allowed: f.input.allowed });
    expect(probe).toHaveBeenCalledTimes(3);
    expect(createReadStream).toHaveBeenCalledTimes(hashes + 1);
  },
);

it("skips paused cached admissions and retains them for explicit recovery", async () => {
  const f = await fixture();
  const probe = vi.fn(async () => ({ admitted: true as const, probeResultHash: sha256("passed") }));
  const input = { ...f.input, preferred: "claude" as const, probe };
  expect((await resolveAdmittedProviderCli(input)).selected?.provider).toBe("claude");
  const paused = await resolveAdmittedProviderCli({
    ...input,
    providerPaused: async (provider) => provider === "claude",
  });
  expect(paused.selected?.provider).toBe("codex");
  expect(probe).toHaveBeenCalledTimes(2);
  expect((await resolveAdmittedProviderCli(input)).selected?.provider).toBe("claude");
  expect(probe).toHaveBeenCalledTimes(2);
});

it("reuses unprobed script detection until the candidate is evaluated for use", async () => {
  const f = await fixture();
  const probe = vi.fn(async () => ({ admitted: true as const, probeResultHash: sha256("passed") }));
  const input = { ...f.input, probe };
  await resolveAdmittedProviderCli(input);
  const claudeVersions = () =>
    vi
      .mocked(f.ports.command)
      .mock.calls.filter(([path, args]) => path === f.claude && args[0] === "--version").length;
  expect(claudeVersions()).toBe(1);
  const hashes = vi.mocked(createReadStream).mock.calls.length;
  await resolveAdmittedProviderCli(input);
  await resolveAdmittedProviderCli({ ...input, admissionMode: "cached" });
  expect(claudeVersions()).toBe(1);
  expect(createReadStream).toHaveBeenCalledTimes(hashes);
  const command = f.ports.command;
  f.ports.command = (path, args, timeout, environment) =>
    path === f.claude && args[0] === "--version"
      ? Promise.resolve({ status: "completed", stdout: "claude 3.0.0" })
      : command(path, args, timeout, environment);
  const selected = await resolveAdmittedProviderCli({ ...input, preferred: "claude" });
  expect(selected.selected?.version).toBe("3.0.0");
  expect(probe).toHaveBeenCalledTimes(2);
  expect(probe).toHaveBeenLastCalledWith(
    expect.objectContaining({ provider: "claude", version: "3.0.0" }),
  );
  expect(createReadStream).toHaveBeenCalledTimes(hashes);
});

it.each(["knowledge_authority_unavailable", "knowledge_capacity_unavailable"])(
  "preserves the resolution failure scope for %s",
  async (code) => {
    const f = await fixture();
    const probe = vi.fn(async () => {
      throw Object.assign(new Error("unavailable"), { code });
    });
    await expect(
      resolveAdmittedProviderCli({ ...f.input, preferred: "claude", probe }),
    ).rejects.toMatchObject({ code });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ provider: "claude" }));
  },
);

it("serializes concurrent probes while cached-only observers cannot overwrite new results", async () => {
  const f = await fixture();
  let release!: () => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const probe = vi.fn(async () => {
    started();
    await blocked;
    return { admitted: true as const, probeResultHash: sha256("passed") };
  });
  const first = resolveAdmittedProviderCli({ ...f.input, probe });
  await ready;
  const observer = await resolveAdmittedProviderCli({ ...f.input, admissionMode: "cached" });
  expect(observer.selected).toBeNull();
  await expect(stat(resolve(f.home, "cache/current.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const second = resolveAdmittedProviderCli({ ...f.input, probe });
  release();
  expect((await first).selected?.provider).toBe("codex");
  expect((await second).selected?.provider).toBe("codex");
  expect(probe).toHaveBeenCalledTimes(1);
  const bytes = await readFile(resolve(f.home, "cache/current.json"), "utf8");
  const projection = await readFile(
    resolve(f.home, ".lervo/state/knowledge/provider-clis.json"),
    "utf8",
  );
  const events = f.events.size;
  await resolveAdmittedProviderCli({
    ...f.input,
    admissionMode: "cached",
    now: new Date(f.input.now.getTime() + 120_000),
  });
  expect(await readFile(resolve(f.home, "cache/current.json"), "utf8")).toBe(bytes);
  expect(await readFile(resolve(f.home, ".lervo/state/knowledge/provider-clis.json"), "utf8")).toBe(
    projection,
  );
  expect(f.events.size).toBe(events);
});

it("backs off repeated transient failures exponentially to a one-hour cap", async () => {
  const f = await fixture();
  const probe = vi.fn(async () => ({
    admitted: false as const,
    reason: "probe_failed" as const,
    exposedTools: [],
  }));
  let elapsed = 0;
  const run = (milliseconds: number) =>
    resolveAdmittedProviderCli({
      ...f.input,
      allowed: ["codex"],
      probe,
      now: new Date(f.input.now.getTime() + milliseconds),
    });
  await run(0);
  for (const delay of [
    60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000, 3_600_000,
  ]) {
    const count = probe.mock.calls.length;
    await run(elapsed + delay - 1);
    expect(probe).toHaveBeenCalledTimes(count);
    elapsed += delay;
    await run(elapsed);
    expect(probe).toHaveBeenCalledTimes(count + 1);
  }
});

it("projects the worker observation separately when preferred and delegation orders differ", async () => {
  const f = await fixture();
  const first = await resolveAdmittedProviderCli(f.input);
  await recordWorkerProviderSelection(f.home, first.selected!);
  await writeFile(f.codex, "now admitted codex");
  const probe = vi.fn(async () => ({ admitted: true as const, probeResultHash: sha256("passed") }));
  const current = await resolveAdmittedProviderCli({
    ...f.input,
    allowed: ["claude", "codex"],
    preferred: "codex",
    probe,
  });
  expect(current.selected?.provider).toBe("codex");
  expect(current.projection.providers).toContainEqual(
    expect.objectContaining({ provider: "codex", admitted: true }),
  );
  expect(current.projection.selected).toEqual({ provider: "claude", version: "2.1.308" });
  const observed = await resolveAdmittedProviderCli({
    ...f.input,
    preferred: "claude",
    allowed: ["codex", "claude"],
    admissionMode: "cached",
  });
  expect(observed.projection.selected).toEqual({ provider: "claude", version: "2.1.308" });
});

it("forgets a provider's recorded failures after an explicit probe, host-wide and per repository", async () => {
  const f = await fixture();
  // Claude was logged out: its probe failed, and this repository's record says none is admitted.
  const failing = vi.fn(async () => ({
    admitted: false as const,
    reason: "probe_failed" as const,
    exposedTools: [],
  }));
  await resolveAdmittedProviderCli({ ...f.input, allowed: ["claude"], probe: failing });
  const projectionPath = resolve(f.home, ".lervo/state/knowledge/provider-clis.json");
  expect(JSON.parse(await readFile(projectionPath, "utf8"))).toMatchObject({ waiting: true });
  // Another repository on the host whose record shows Claude admitted keeps it.
  const other = await mkdtemp(resolve(tmpdir(), "lervo-cli-admission-other-"));
  roots.push(other);
  await mkdir(resolve(other, ".lervo/state/knowledge"), { recursive: true });
  const kept = JSON.parse(await readFile(projectionPath, "utf8")) as {
    providers: { admitted: boolean; reason: string | null }[];
  };
  kept.providers = kept.providers.map((cli) => ({ ...cli, admitted: true, reason: null }));
  await writeFile(
    resolve(other, ".lervo/state/knowledge/provider-clis.json"),
    JSON.stringify(kept),
  );

  expect(
    await invalidateProviderCliFailures({
      provider: "claude",
      repositoryRoots: [f.home, other],
      directory: f.input.directory,
    }),
  ).toEqual({ hostCacheEntries: 1, repositoryProjections: 1 });
  await expect(stat(projectionPath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    stat(resolve(other, ".lervo/state/knowledge/provider-clis.json")),
  ).resolves.toBeDefined();
  // A minute later, inside the failure's backoff, the next admission probes Claude again once.
  const passing = vi.fn(async () => ({ admitted: true as const, probeResultHash: sha256("ok") }));
  const later = new Date(f.input.now.getTime() + 60_000);
  const admitted = await resolveAdmittedProviderCli({
    ...f.input,
    allowed: ["claude"],
    probe: passing,
    now: later,
  });
  expect(passing).toHaveBeenCalledTimes(1);
  expect(admitted.selected?.provider).toBe("claude");
  // Every other repository then reuses that one host result instead of probing again.
  await resolveAdmittedProviderCli({ ...f.input, allowed: ["claude"], probe: passing, now: later });
  expect(passing).toHaveBeenCalledTimes(1);
});

it("keeps the hourly backoff when the provider fails again after an explicit probe", async () => {
  const f = await fixture();
  const failing = vi.fn(async () => ({
    admitted: false as const,
    reason: "probe_failed" as const,
    exposedTools: [],
  }));
  const at = (minutes: number) => new Date(f.input.now.getTime() + minutes * 60_000);
  const run = (minutes: number) =>
    resolveAdmittedProviderCli({
      ...f.input,
      allowed: ["claude"],
      probe: failing,
      now: at(minutes),
    });
  // Seven failures climb the backoff to its one-hour cap: 1, 2, 4, 8, 16, 32, then 60 minutes.
  let minutes = 0;
  await run(minutes);
  for (const delay of [1, 2, 4, 8, 16, 32]) await run((minutes += delay));
  expect(failing).toHaveBeenCalledTimes(7);
  await invalidateProviderCliFailures({
    provider: "claude",
    repositoryRoots: [f.home],
    directory: f.input.directory,
  });
  // The invalidated entry is probed at once; failing again keeps it an hour away, not a minute.
  await run((minutes += 1));
  expect(failing).toHaveBeenCalledTimes(8);
  await run(minutes + 2);
  await run(minutes + 59);
  expect(failing).toHaveBeenCalledTimes(8);
  await run(minutes + 60);
  expect(failing).toHaveBeenCalledTimes(9);
});

it("waits briefly for an admission holding the host cache lock, then reports instead of failing", async () => {
  const f = await fixture();
  await resolveAdmittedProviderCli(f.input);
  // Another connection holds the host cache lock, as another process's admission does.
  const release = await acquireSqliteFileLock(resolve(f.input.directory, "cache-lock.sqlite"));
  const input = {
    provider: "claude" as const,
    repositoryRoots: [f.home],
    directory: f.input.directory,
  };
  await expect(tryInvalidateProviderCliFailures(input, [5, 5])).resolves.toEqual({
    invalidated: null,
    reason: "knowledge_capacity_unavailable",
  });
  // A holder that finishes within the bound lets the cleanup run.
  setTimeout(release, 20);
  await expect(tryInvalidateProviderCliFailures(input, [200])).resolves.toMatchObject({
    invalidated: { hostCacheEntries: 0 },
    reason: null,
  });
});

it("writes its records again only when it saw something else, and their time once a minute", async () => {
  const f = await fixture();
  const cache = resolve(f.input.directory, "current.json");
  const projection = resolve(f.home, ".lervo/state/knowledge/provider-clis.json");
  // A replaced file is another inode, also when its content is the same.
  const files = async () => [(await stat(cache)).ino, (await stat(projection)).ino];
  const admit = (seconds: number) =>
    resolveAdmittedProviderCli({
      ...f.input,
      now: new Date(f.input.now.getTime() + seconds * 1000),
    });
  await admit(0);
  const first = await files();
  await admit(59);
  expect(await files()).toEqual(first);
  expect((await readProviderCliProjection(f.home))?.observedAt).toBe(f.input.now.toISOString());

  const paused = await resolveAdmittedProviderCli({
    ...f.input,
    now: new Date(f.input.now.getTime() + 59_000),
    providerPaused: async () => true,
  });
  expect(paused.selected).toBeNull();
  expect((await readProviderCliProjection(f.home))?.waiting).toBe(true);

  await admit(59);
  await admit(130);
  expect((await readProviderCliProjection(f.home))?.observedAt).toBe(
    new Date(f.input.now.getTime() + 130_000).toISOString(),
  );
});

it("records a quota pause as no admitted provider, and a foreground yield as nothing at all", async () => {
  // ADR-0675: owner eligibility reads only this projection. A yield writes none, so team work
  // can never make the host give up its lease; an observed quota pause can.
  const f = await fixture();
  const input = { ...f.input, preferred: "claude" as const, allowed: ["claude"] as const };
  const yielded = vi.fn(async () => {
    throw new KnowledgeConvergenceRuntimeError("knowledge_foreground_yield");
  });
  await expect(resolveAdmittedProviderCli({ ...input, probe: yielded })).rejects.toMatchObject({
    code: "knowledge_foreground_yield",
  });
  expect(yielded).toHaveBeenCalledTimes(1);
  expect(await readProviderCliProjection(f.home)).toBeNull();

  const quota = vi.fn(async () => {
    throw new KnowledgeProviderAvailabilityError("quota", sha256("quota observation"), null);
  });
  const paused = await resolveAdmittedProviderCli({ ...input, probe: quota });
  expect(paused.selected).toBeNull();
  expect(await readProviderCliProjection(f.home)).toMatchObject({ waiting: true });
});

it("resolves a provider once another process that was resolving one lets the cache go", async () => {
  const f = await fixture();
  await mkdir(f.input.directory, { recursive: true, mode: 0o700 });
  const release = await acquireSqliteFileLock(resolve(f.input.directory, "cache-lock.sqlite"));
  const resolving = resolveAdmittedProviderCli(f.input);
  const settled = vi.fn();
  void resolving.then(settled, settled);
  await new Promise((done) => setTimeout(done, 100));
  release();
  expect((await resolving).selected).toMatchObject({ provider: "claude" });
  expect(settled).toHaveBeenCalledTimes(1);
});
