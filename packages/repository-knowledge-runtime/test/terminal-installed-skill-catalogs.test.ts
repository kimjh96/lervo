import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import type { ProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import type { EventEnvelope } from "@lervo/schemas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  installedTerminalSkillCatalogs,
  installedTerminalSkills,
} from "../src/terminal-installed-skills.js";
import { enqueueTerminalSkillTurn } from "../src/terminal-skill-queue.js";
import { runTerminalSkillObservationCycle } from "../src/terminal-skill-stage.js";
import { fixture } from "./fixture.js";

/** The arguments of every Git process, after `-C <root>`. */
const git = vi.hoisted(() => ({ calls: [] as string[][], failsOnce: null as string | null }));
vi.mock("@lervo/bounded-process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/bounded-process")>();
  const run = promisify(actual.execFile);
  const counted = async (file: string, args: string[], options: object) => {
    const call = args.slice(2);
    git.calls.push(call);
    if (git.failsOnce === call[0]) {
      git.failsOnce = null;
      throw new Error("git was stopped");
    }
    return run(file, args, options);
  };
  return {
    ...actual,
    execFile: Object.assign(actual.execFile.bind(null), { [promisify.custom]: counted }),
  };
});

const { execFile } =
  await vi.importActual<typeof import("@lervo/bounded-process")>("@lervo/bounded-process");
const execute = promisify(execFile);
const PROVIDER_SESSION = sha256("session");

let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  f = await fixture(false);
  git.calls = [];
  git.failsOnce = null;
});
afterEach(async () => {
  await f.storage.close();
  await rm(f.directory, { recursive: true, force: true });
});

const skillPath = (name: string) => `.agents/skills/${name}/SKILL.md`;

/** Commits these skill bodies and returns the commit. */
async function commit(bodies: Record<string, string>): Promise<string> {
  for (const [name, body] of Object.entries(bodies)) {
    const path = resolve(f.root, skillPath(name));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }
  const run = (...args: string[]) => execute("git", ["-C", f.root, ...args]);
  await run("add", "-f", ".agents");
  await run("-c", "user.name=Test", "-c", "user.email=test@lervo.invalid", "commit", "-m", "skill");
  return (await run("rev-parse", "HEAD")).stdout.trim();
}

const reads = (command: string) => git.calls.filter(([name]) => name === command);
const digest = (body: string) => sha256(Buffer.from(body));

it("reads one tree a commit and one blob a skill text, and gives what each commit holds", async () => {
  const first = await commit({ deploy: "# Deploy\n", review: "# Review\n" });
  const second = await commit({ deploy: "# Deploy again\n" });
  const alone = [
    await installedTerminalSkills(f.root, first),
    await installedTerminalSkills(f.root, second),
  ];
  git.calls = [];

  const catalogs = installedTerminalSkillCatalogs(f.root);
  expect((await catalogs.current()).skills).toEqual(alone[1]!.skills);
  for (const [index, revision] of [first, second, first, second].entries())
    expect((await catalogs.at(revision)).skills).toEqual(alone[index % 2]!.skills);

  expect(alone.map(({ skills }) => skills.map(({ contentHash }) => contentHash))).toEqual([
    [digest("# Deploy\n"), digest("# Review\n")],
    [digest("# Deploy again\n"), digest("# Review\n")],
  ]);
  // One for the commit the checkout is at, and one for each commit a turn names.
  expect(reads("ls-tree")).toHaveLength(3);
  expect(reads("cat-file")).toHaveLength(3);
});

it("asks Git again after a read that failed", async () => {
  const revision = await commit({ deploy: "# Deploy\n" });
  const catalogs = installedTerminalSkillCatalogs(f.root);
  git.failsOnce = "ls-tree";
  await expect(catalogs.at(revision)).rejects.toThrow("git was stopped");
  git.failsOnce = "cat-file";
  await expect(catalogs.at(revision)).rejects.toThrow("git was stopped");
  expect((await catalogs.at(revision)).skills).toMatchObject([{ skillId: "deploy" }]);
});

/** Queues `count` turns that ended at each commit, with the storage that recorded them. */
async function queueTurns(revisions: readonly string[], count: number) {
  const now = new Date();
  const recorded = new Map<string, Partial<EventEnvelope>>();
  const appended: EventEnvelope[] = [];
  for (const [revision, repositoryRevision] of revisions.entries())
    for (let index = 0; index < count; index++) {
      const name = `${revision}${index}`.padStart(24, "0");
      const turn = {
        repositoryRevision,
        contextEventId: `evt_c${name}`,
        turnEventId: `evt_t${name}`,
      };
      const event = {
        actor: { kind: "agent" as const, provider: "claude" },
        occurredAt: now.toISOString(),
      } as Partial<EventEnvelope>;
      const provider = { providerSessionDigest: PROVIDER_SESSION, providerTurnDigest: null };
      recorded.set(turn.contextEventId, {
        ...event,
        type: "terminal.context.prepared",
        payload: { ...provider, selectedPointers: [] },
      });
      recorded.set(turn.turnEventId, {
        ...event,
        type: "terminal.turn.observed",
        payload: { ...provider, contextEventId: turn.contextEventId },
      });
      await enqueueTerminalSkillTurn(f.root, {
        ...turn,
        ...provider,
        provider: "claude",
        start: null,
        end: null,
        enqueuedAt: new Date(now.getTime() - 20 * 60_000).toISOString(),
      });
    }
  const storage = {
    ...f.storage,
    writableEventSchemaVersion: 9,
    events: {
      get: (eventId: string) => recorded.get(eventId) ?? null,
      list: () => [],
      latest: () => null,
      transact: (work: (transaction: object) => void) =>
        work({ append: (event: EventEnvelope) => appended.push(event) }),
    },
  } as unknown as ProjectStorage;
  git.calls = [];
  // A second ahead, so the last records written are not left as written in the future.
  const cycle = () =>
    runTerminalSkillObservationCycle({ storage, now: new Date(Date.now() + 1_000) });
  return { appended, cycle };
}

const TURNS_A_COMMIT = 4;

it("assesses every queued turn from one reading of each commit they ended at", async () => {
  const revisions = [
    await commit({ deploy: "# Deploy\n" }),
    await commit({ deploy: "# Deploy again\n" }),
    // No such commit: what its skills were stays unknown.
    "0".repeat(40),
  ];
  const { appended, cycle } = await queueTurns(revisions, TURNS_A_COMMIT);
  expect((await cycle()).assessedCount).toBe(revisions.length * TURNS_A_COMMIT);

  const outcomes = appended.map(({ payload }) => payload.skillTelemetry);
  expect(outcomes.filter((outcome) => outcome === "unavailable")).toHaveLength(2 * TURNS_A_COMMIT);
  expect(outcomes.filter((outcome) => outcome === "unknown")).toHaveLength(TURNS_A_COMMIT);
  const trees = reads("ls-tree").map((call) => call.find((word) => /^[0-9a-f]{40}$/u.test(word)));
  const treesOf = (revision: string | undefined) => trees.filter((read) => read === revision);
  // The second commit once as the checkout's own, and the missing one for each turn that names it.
  expect(treesOf(revisions[0])).toHaveLength(1);
  expect(treesOf(revisions[1])).toHaveLength(2);
  expect(treesOf(revisions[2])).toHaveLength(TURNS_A_COMMIT);
  expect(reads("cat-file")).toHaveLength(2);
});

it("assesses the queued turns and then fails when the checkout's own skills cannot be read", async () => {
  const { appended, cycle } = await queueTurns([await commit({ deploy: "# Deploy\n" })], 2);
  git.failsOnce = "ls-tree";
  await expect(cycle()).rejects.toThrow("git was stopped");
  expect(appended.map(({ payload }) => payload.skillTelemetry)).toEqual([
    "unavailable",
    "unavailable",
  ]);
});

/** The file of the branch the checkout is on, which Git resolves HEAD through. */
async function branchFile(): Promise<string> {
  const { stdout } = await execute("git", ["-C", f.root, "symbolic-ref", "HEAD"]);
  return resolve(f.root, ".git", stdout.trim());
}

it("finds no installed skill where no commit is yet, and ends as usual", async () => {
  await commit({ deploy: "# Deploy\n" });
  const { cycle } = await queueTurns([], 0);
  await rm(await branchFile());
  expect((await installedTerminalSkillCatalogs(f.root).current()).skills).toEqual([]);
  expect(await cycle()).toEqual({ assessedCount: 0 });
});

it.each([
  ["a branch that names no object ID", "not an object ID\n"],
  ["a commit that the repository lost", `${"a".repeat(40)}\n`],
])("fails, and does not say that no skill is installed, for %s", async (_name, content) => {
  await commit({ deploy: "# Deploy\n" });
  const { cycle } = await queueTurns([], 0);
  await writeFile(await branchFile(), content);
  await expect(installedTerminalSkillCatalogs(f.root).current()).rejects.toThrow();
  await expect(cycle()).rejects.toThrow();
});
