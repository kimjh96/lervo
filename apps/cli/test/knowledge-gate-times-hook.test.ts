// Where the built CLI's gate says its time went, under Lervo's own pre-commit hook and a real
// `git commit` (git-hook-gate-times.md).
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import { afterEach, expect, it, vi } from "vitest";

import {
  applyKnowledgeGitHooks,
  GATE_SECONDS,
  inspectKnowledgeGitHooks,
} from "../src/knowledge-git-hooks.js";
import { STARTUP_EFFECTS_VARIABLE } from "../src/startup-effects.js";
import { repository, sessionStart, storeEvents } from "./knowledge-delivery-fixture.js";

const run = promisify(execFile);
const builtEntry = resolve(import.meta.dirname, "../dist/bin.js");
/** The wait a scene puts before one stage. */
const WAIT_SECONDS = 1;
const WAIT_MS = WAIT_SECONDS * 1_000;
/** Longer than the hook waits for its gate, so the check comes late. */
const PAST_THE_HOOK_SECONDS = GATE_SECONDS + 1;
/** How often a script of a scene looks whether what it waits for has come. */
const CLOCK_LOOK_SECONDS = 0.1;
/** How long a scene may take. */
const SCENE_LIMIT_MS = 60_000;
/**
 * Waits in a script of a scene while `waiting` holds. It ends with the scene at the latest, so a
 * gate that never ends leaves no script behind that looks for ever.
 */
const lookWhile = (waiting: string) =>
  [
    "looks=0",
    `while ${waiting} && [ "$looks" -lt ${SCENE_LIMIT_MS / 1_000 / CLOCK_LOOK_SECONDS} ]; do`,
    `/bin/sleep ${CLOCK_LOOK_SECONDS}; looks=$((looks + 1))`,
    "done",
  ].join("\n");
const GATE_TIMES = ".lervo/terminal-hooks/gate-times";
const roots: string[] = [];

vi.setConfig({ testTimeout: SCENE_LIMIT_MS });

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface Line {
  checkId: string;
  action: string;
  startedAt: string;
  launchToStartMs: number;
  stages: Record<string, { ms: number; cpuMs: number }>;
}

interface Scene {
  /** Seconds before the gate starts. */
  start?: number;
  /**
   * The hook's own clock runs out before the gate starts. Every other scene holds that clock until
   * the gate has ended: on a loaded host a gate is late without any wait of the scene's, and the
   * hook then drops what the gate says (git-hook-gate-times.md).
   */
  pastTheHook?: true;
  /** Seconds in each Git the gate runs. */
  git?: number;
  /** What changes in the checkout, its hooks installed, before the commit. */
  before?: (root: string) => Promise<void>;
  /** The hook refuses this session's commit, because its check could not run (ADR-0855). */
  refused?: true;
}

/** Commits once under Lervo's hook. */
async function commit(home: string, waits: Scene = {}) {
  const root = await repository(32);
  await sessionStart(root, "startup");
  await applyKnowledgeGitHooks(await inspectKnowledgeGitHooks(root));
  const git = (await run("sh", ["-c", "command -v git"])).stdout.trim();
  const slowGit = `PATH="${home}/git:$PATH"`;
  await run("mkdir", [join(home, "bin"), join(home, "git")]);
  const script = async (path: string, body: string) => {
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
  };
  await script(join(home, "git/git"), `/bin/sleep ${waits.git ?? 0}\nexec "${git}" "$@"`);
  // The hook's watchdog is the only caller of this name. It is stopped once the gate has ended, and
  // gives up at once when it was asked for another time than the hook's.
  if (waits.pastTheHook !== true)
    await script(
      join(home, "bin/sleep"),
      `[ "$1" = ${GATE_SECONDS} ] || exit 1\n${lookWhile('kill -0 "$PPID" 2>/dev/null')}`,
    );
  await script(
    join(home, "bin/lervo"),
    [
      `/bin/sleep ${waits.start ?? 0}`,
      // The hook names the claim last, and its clock leaves a link there when it gives up.
      ...(waits.pastTheHook === true
        ? ['for claim in "$@"; do :; done', lookWhile('[ ! -L "$claim" ]')]
        : []),
      `${waits.git === undefined ? "" : slowGit} exec "${process.execPath}" "${builtEntry}" "$@"`,
    ].join("\n"),
  );
  await waits.before?.(root);
  await writeFile(resolve(root, "apps/a.ts"), "export const a = 1;\n");
  await run(git, ["-C", root, "add", "apps/a.ts"]);
  const beganAt = Date.now();
  const { landed, stderr } = await run(
    git,
    ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", "commit", "-qm", "x"],
    {
      env: {
        ...process.env,
        HOME: home,
        PATH: [join(home, "bin"), dirname(git), "/usr/bin", "/bin"].join(":"),
        CLAUDE_CODE_SESSION_ID: "session-1",
        [STARTUP_EFFECTS_VARIABLE]: "skip",
      },
    },
  ).then(
    (ran) => ({ landed: true, stderr: ran.stderr }),
    (failure: { stderr: string }) => ({ landed: false, stderr: failure.stderr }),
  );
  expect(landed, stderr).toBe(waits.refused !== true);
  return { root, stderr, beganAt };
}

async function temporaryHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "lervo-gate-times-hook-"));
  roots.push(home);
  return home;
}

/** Commits once and reads the line its gate left, which a late gate writes after the commit. */
async function committed(waits: Scene) {
  const home = await temporaryHome();
  const { root, stderr, beganAt } = await commit(home, waits);
  const line = await vi.waitFor(
    async () => {
      const [file] = await readdir(join(home, GATE_TIMES));
      const text = await readFile(join(home, GATE_TIMES, file!), "utf8");
      return JSON.parse(text) as Line;
    },
    { timeout: 20_000, interval: 100 },
  );
  return { root, line, stderr, beganAt };
}

/** A stage's wall and CPU time since the stage before it. */
function spent(line: Line, stage: string, before: string) {
  return {
    ms: line.stages[stage]!.ms - line.stages[before]!.ms,
    cpuMs: line.stages[stage]!.cpuMs - line.stages[before]!.cpuMs,
  };
}

it("puts a slow start before the process, not in any stage", async () => {
  const { root, line } = await committed({ start: WAIT_SECONDS });
  const checks = await storeEvents(root, "knowledge.action.checked");
  expect(line.launchToStartMs).toBeGreaterThanOrEqual(WAIT_MS);
  expect(Object.keys(line.stages)).toEqual([
    "loaded",
    "entered",
    "rule_change_checked",
    "roots_resolved",
    "store_opened",
    "rules_read",
    "decided",
    "recorded",
    "finished",
  ]);
  expect(line.action).toBe("commit");
  expect(checks.map(({ checkId }) => checkId)).toContain(line.checkId);
});

it("puts a slow Git in the stage that asked it, as waiting and not as CPU time", async () => {
  const { line, beganAt } = await committed({ git: WAIT_SECONDS });
  const asked = spent(line, "rule_change_checked", "entered");
  // No more than the commit took until then, so nothing that waited after the start is in it.
  expect(line.launchToStartMs).toBeLessThanOrEqual(Date.parse(line.startedAt) - beganAt);
  expect(asked.ms).toBeGreaterThanOrEqual(WAIT_MS);
  expect(asked.ms - asked.cpuMs).toBeGreaterThanOrEqual(WAIT_MS / 2);
});

it("leaves its line when the hook stopped waiting, under the ID both of its records carry", async () => {
  const { root, line } = await committed({
    start: PAST_THE_HOOK_SECONDS,
    pastTheHook: true,
  });
  const checks = await storeEvents(root, "knowledge.action.checked");
  expect(line.launchToStartMs).toBeGreaterThanOrEqual(PAST_THE_HOOK_SECONDS * 1_000);
  expect(checks.filter(({ checkId }) => checkId === line.checkId)).toMatchObject([
    { outcome: "failed_open", failedOpenCause: "deadline" },
    { outcome: "failed_open", failedOpenCause: "deadline", lateOutcome: "allowed" },
  ]);
});

it("lets the commit run and says so with a code when the line cannot be kept", async () => {
  const home = await temporaryHome();
  await mkdir(dirname(join(home, GATE_TIMES)), { recursive: true });
  await writeFile(join(home, GATE_TIMES), "");
  const { root, stderr } = await commit(home);
  expect(stderr).toMatch(/^knowledge_gate_times_unwritten \([\w:]+\): /mu);
  expect(await storeEvents(root, "knowledge.action.checked")).toMatchObject([
    { outcome: "allowed" },
  ]);
});

/** Damages the store, so that no check and no record of one can use it. */
const damageStore = async (root: string) =>
  writeFile(resolve(await knowledgeStoreDirectoryOf(root), "events.sqlite"), "no store");

it("marks a check that failed as recorded when the checkout's marker keeps it", async () => {
  const { root, line, stderr } = await committed({ before: damageStore, refused: true });
  expect(Object.keys(line.stages).slice(-3)).toEqual(["decided", "recorded", "finished"]);
  expect(await readFile(resolve(root, ".git/lervo/failed-open"), "utf8")).toContain(line.checkId);
  expect(stderr).toContain("knowledge_gate_check_failed");
  expect(stderr).not.toContain("knowledge_gate_unrecorded");
});

it("says a check nothing could record, and does not mark it as recorded", async () => {
  const { line, stderr } = await committed({
    async before(root) {
      await damageStore(root);
      await rm(resolve(root, ".git/lervo/failed-open"), { force: true });
      await mkdir(resolve(root, ".git/lervo/failed-open"), { recursive: true });
    },
    refused: true,
  });
  expect(Object.keys(line.stages).slice(-2)).toEqual(["decided", "finished"]);
  expect(stderr).toMatch(/\(knowledge_gate_unrecorded, [\w:]+\)/u);
});

it("does not mark the checkout's roots as resolved when they were not", async () => {
  const { line } = await committed({
    before: (root) => rm(resolve(root, ".lervo/project.yaml")),
  });
  expect(Object.keys(line.stages)).toEqual([
    "loaded",
    "entered",
    "rule_change_checked",
    "decided",
    "recorded",
    "finished",
  ]);
});
