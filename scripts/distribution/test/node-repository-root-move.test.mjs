import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, expect, it } from "vitest";

import {
  SQLiteNodeWorkAdmission,
  nodeWorkAdmissionDatabasePath,
  nodeWorkAdmissionScope,
} from "../../../packages/node-work-admission/src/index.js";
import { createNodeCliConfigurationTransition } from "../lib/node-cli-configuration-transition.mjs";
import { repositoryRootMove } from "../lib/node-repository-root-move.mjs";
import { manageRuntimeService } from "../manage-runtime-service.mjs";
import { renderRuntimeService } from "../render-runtime-service.mjs";

const instance = "nfi_0123456789abcdef01234567";
const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);
const digest = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The admission rows one checkout's store holds for the Node's scope. */
function scope(root) {
  const database = new DatabaseSync(nodeWorkAdmissionDatabasePath(root), { readOnly: true });
  try {
    const rows = database.prepare("SELECT config_digest, freeze_token FROM node_work_scope").all();
    const sessions = database.prepare("SELECT COUNT(*) AS count FROM node_work_session").get();
    return { rows: rows.map((row) => ({ ...row })), sessions: Number(sessions.count) };
  } finally {
    database.close();
  }
}

/**
 * One running Node bound to the old checkout. The fake systemd ends the Node's admission session
 * on stop and starts a replacement that registers in the store of the root its configuration
 * names, as the real Node does; `failAt` makes a start at that root fail.
 */
async function fixture() {
  const parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-node-root-move-")));
  roots.push(parent);
  const previousRoot = resolve(parent, "orca", "argo");
  const nextRoot = resolve(parent, "Lervo", "argo");
  await mkdir(previousRoot, { recursive: true });
  await mkdir(nextRoot, { recursive: true });
  const nodes = resolve(parent, "nodes");
  await mkdir(nodes);
  const config = resolve(nodes, "config.json");
  const before = { schemaVersion: 1, repositoryRoot: previousRoot, hub: { destinationId: "hub" } };
  const original = `${JSON.stringify(before, null, 2)}\n`;
  const moved = `${JSON.stringify({ ...before, repositoryRoot: nextRoot }, null, 2)}\n`;
  await writeFile(config, original, { mode: 0o600 });
  const candidate = resolve(parent, "candidate.json");
  await writeFile(candidate, moved, { mode: 0o600 });
  const restore = resolve(parent, "restore.json");
  await writeFile(restore, original, { mode: 0o600 });
  const executable = resolve(parent, "lervo-node");
  await writeFile(executable, "#!/bin/sh\n", { mode: 0o700 });
  const definition = resolve(parent, "node.service");
  await renderRuntimeService([
    ...["--manager", "systemd", "--runtime", "node", "--instance", instance],
    ...["--executable", executable, "--config", config, "--output", definition],
  ]);
  const scopeId = nodeWorkAdmissionScope(config);
  const alive = new Set([process.pid]);
  const observeProcess = (pid) =>
    alive.has(pid)
      ? {
          status: "present",
          identity: `proc_linux_ticks_v1:sha256:${String(pid).padStart(64, "0")}`,
        }
      : { status: "absent" };
  const open = (root) =>
    SQLiteNodeWorkAdmission.open({ path: nodeWorkAdmissionDatabasePath(root), observeProcess });
  let nextPid = 5000;
  let running = null;
  const state = { failAt: null, calls: [] };
  const startNode = async () => {
    const root = JSON.parse(await readFile(config, "utf8")).repositoryRoot;
    if (state.failAt === root) return false;
    nextPid += 1;
    alive.add(nextPid);
    const store = await open(root);
    const session = store.registerSession({
      scope: scopeId,
      configDigest: digest(await readFile(config)),
      ownerPid: nextPid,
    });
    running = { root, store, session };
    return true;
  };
  const stopNode = () => {
    if (running === null) return;
    running.store.unregisterSession(running.session);
    running.store.close();
    alive.delete(running.session.ownerPid);
    running = null;
  };
  const active = new Set();
  const enabled = new Set();
  const run = async (command, args) => {
    state.calls.push(args.slice(1).join(" "));
    if (command !== "systemctl" || args[0] !== "--user") return { exitCode: null };
    if (args[1] === "daemon-reload") return { exitCode: 0 };
    if (args[1] === "is-enabled") return { exitCode: enabled.has(args[2]) ? 0 : 1 };
    if (args[1] === "is-active") return { exitCode: active.has(args[2]) ? 0 : 3 };
    if (args[1] === "stop") {
      active.delete(args[2]);
      stopNode();
      return { exitCode: 0 };
    }
    if (args[1] === "start" || (args[1] === "enable" && args[2] === "--now")) {
      if (args[1] === "enable") enabled.add(args.at(-1));
      if (await startNode()) active.add(args.at(-1));
      return { exitCode: 0 };
    }
    return { exitCode: 1 };
  };
  const options = {
    platform: "linux",
    homeDirectory: parent,
    runCommand: run,
    wait: async () => {},
    // The production fence opens the store at the root the configuration names before replacement.
    openNodeWorkAdmission: async (source, configPath) => ({
      store: await open(source.repositoryRoot),
      scope: nodeWorkAdmissionScope(configPath),
    }),
  };
  const args = (action, source) => [
    ...["--action", action, "--manager", "systemd", "--runtime", "node", "--instance", instance],
    ...["--definition", definition, "--previous-definition", definition],
    ...["--executable", executable, "--config", config],
    ...(source === undefined ? [] : ["--configuration-source", source]),
    "--write",
  ];
  await manageRuntimeService(
    [
      ...[
        "--action",
        "install",
        "--manager",
        "systemd",
        "--runtime",
        "node",
        "--instance",
        instance,
      ],
      ...["--definition", definition, "--executable", executable, "--config", config, "--write"],
    ],
    options,
  );
  return {
    previousRoot,
    nextRoot,
    config,
    original,
    moved,
    candidate,
    restore,
    definition,
    options,
    args,
    state,
    running: () => running,
    close: () => stopNode(),
  };
}

it("recognizes a move only when the repository root is the sole difference", () => {
  const before = { repositoryRoot: "/a", hub: { destinationId: "hub" } };
  expect(repositoryRootMove(before, { ...before, repositoryRoot: "/b" })).toEqual({
    from: "/a",
    to: "/b",
  });
  expect(repositoryRootMove(before, before)).toBeNull();
  expect(
    repositoryRootMove(before, { repositoryRoot: "/b", hub: { destinationId: "other" } }),
  ).toBeNull();
  expect(repositoryRootMove(before, { ...before, repositoryRoot: "/b", extra: 1 })).toBeNull();
});

it("replaces only the bytes and leaves the frozen binding of the old checkout's store", async () => {
  const f = await fixture();
  try {
    const transition = await createNodeCliConfigurationTransition(
      { config: f.config, configurationSource: f.candidate },
      {
        replaceConfiguration: () => {
          throw new Error("A move never rebinds the old checkout's scope.");
        },
      },
    );
    await transition.apply();
    expect(await readFile(f.config, "utf8")).toBe(f.moved);
    await transition.restore();
    expect(await readFile(f.config, "utf8")).toBe(f.original);
  } finally {
    f.close();
  }
});

it("refuses a move to a root that is a symbolic link or missing", async () => {
  const f = await fixture();
  try {
    const link = resolve(f.previousRoot, "..", "..", "link-argo");
    await symlink(f.nextRoot, link);
    for (const root of [link, resolve(f.nextRoot, "..", "missing")]) {
      const candidate = `${JSON.stringify({ ...JSON.parse(f.original), repositoryRoot: root }, null, 2)}\n`;
      await writeFile(f.candidate, candidate, { mode: 0o600 });
      await expect(
        createNodeCliConfigurationTransition(
          { config: f.config, configurationSource: f.candidate },
          { replaceConfiguration: () => true },
        ),
      ).rejects.toMatchObject({ code: "service_upgrade_unknown" });
    }
    expect(await readFile(f.config, "utf8")).toBe(f.original);
  } finally {
    f.close();
  }
});

it("hands the running work scope from the old checkout's store to the new one", async () => {
  const f = await fixture();
  try {
    const before = scope(f.previousRoot);
    expect(before).toEqual({
      rows: [{ config_digest: digest(f.original), freeze_token: null }],
      sessions: 1,
    });
    await expect(
      manageRuntimeService(f.args("upgrade", f.candidate), f.options),
    ).resolves.toMatchObject({ change: "upgraded", active: true });
    expect(await readFile(f.config, "utf8")).toBe(f.moved);
    expect(f.running().root).toBe(f.nextRoot);
    // The old store ends exactly as the stopped Node left it: its binding, no freeze, no session.
    expect(scope(f.previousRoot)).toEqual({ rows: before.rows, sessions: 0 });
    expect(scope(f.nextRoot)).toEqual({
      rows: [{ config_digest: digest(f.moved), freeze_token: null }],
      sessions: 1,
    });

    // Compensation carries the configuration back through a guarded rollback.
    await expect(
      manageRuntimeService(f.args("rollback", f.restore), f.options),
    ).resolves.toMatchObject({ change: "rolled_back", active: true });
    expect(await readFile(f.config, "utf8")).toBe(f.original);
    expect(f.running().root).toBe(f.previousRoot);
    expect(scope(f.nextRoot)).toMatchObject({ sessions: 0 });
  } finally {
    f.close();
  }
});

it("restores the old checkout's configuration and Node when the moved Node does not start", async () => {
  const f = await fixture();
  try {
    const definition = await readFile(f.definition);
    f.state.failAt = f.nextRoot;
    await expect(
      manageRuntimeService(f.args("upgrade", f.candidate), f.options),
    ).rejects.toMatchObject({ code: "service_upgrade_failed" });
    expect(await readFile(f.config, "utf8")).toBe(f.original);
    expect(await readFile(f.definition)).toEqual(definition);
    expect(f.running().root).toBe(f.previousRoot);
    expect(scope(f.previousRoot)).toEqual({
      rows: [{ config_digest: digest(f.original), freeze_token: null }],
      sessions: 1,
    });
  } finally {
    f.close();
  }
});

it("restarts the unchanged old Node when a transition refuses before replacing anything", async () => {
  const f = await fixture();
  try {
    const definition = await readFile(f.definition);
    const refusal = Object.assign(new Error("The history move was undone."), {
      code: "node_history_move_copy_failed",
      predecessorUnchanged: true,
    });
    await expect(
      manageRuntimeService(f.args("upgrade", f.candidate), {
        ...f.options,
        prepareConfigurationTransition: async (input, admission) => {
          const inner = await createNodeCliConfigurationTransition(input, admission);
          return {
            ...inner,
            apply: async () => {
              throw refusal;
            },
          };
        },
      }),
    ).rejects.toMatchObject({ code: "node_history_move_copy_failed" });
    expect(await readFile(f.config, "utf8")).toBe(f.original);
    expect(await readFile(f.definition)).toEqual(definition);
    expect(f.running().root).toBe(f.previousRoot);
    // The fence ended: the restarted Node holds the old store's scope, unfrozen.
    expect(scope(f.previousRoot)).toEqual({
      rows: [{ config_digest: digest(f.original), freeze_token: null }],
      sessions: 1,
    });
  } finally {
    f.close();
  }
});

it("refuses a configuration replacement outside a Node upgrade or rollback", async () => {
  const f = await fixture();
  try {
    const install = f.args("install", f.candidate);
    install.splice(install.indexOf("--previous-definition"), 2);
    await expect(manageRuntimeService(install, f.options)).rejects.toMatchObject({
      code: "invalid_arguments",
    });
    await expect(readFile(f.config, "utf8")).resolves.toBe(f.original);
  } finally {
    f.close();
  }
});
