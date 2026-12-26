import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  pruneExpiredAgentTurns,
  recordPrecedingAgentTurn,
} from "../src/instruction-capture-agent-turn.js";
import { writeLessonComparisonTrial } from "../src/lesson-comparison-store.js";
import { updateSendBackRecord } from "../src/owner-rule-send-back-store.js";
import { pruneLeftPrivateWrites, replacePrivateFile } from "../src/private-file-replace.js";
import { RESIDENT_CYCLE_STATE_PATH, writeResidentCycleState } from "../src/resident-cycle-state.js";

// pli_8bbe11f4: a process killed while it wrote a private record left its file for good.

const WRITING = ".lervo/state/knowledge/writing";
const AGENT_TURNS = ".lervo/state/knowledge/instruction-capture/agent-turns";
const DAY_MS = 86_400_000;
const SLOT_RETENTION_MS = 6 * 3_600_000;

async function age(path: string, now: Date, by = DAY_MS): Promise<void> {
  const at = new Date(now.getTime() - by);
  await utimes(path, at, at);
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-private-replace-"));
  roots.push(root);
  return root;
}

describe("replacing a private file", () => {
  it("leaves only the record, readable by its owner alone", async () => {
    const root = await repository();
    await replacePrivateFile(root, ".lervo/state", "record.json", "one");
    await replacePrivateFile(root, ".lervo/state", "record.json", "two");
    const record = resolve(root, ".lervo/state/record.json");
    expect(await readFile(record, "utf8")).toBe("two");
    expect((await stat(record)).mode & 0o777).toBe(0o600);
    expect(await readdir(resolve(root, WRITING))).toEqual([]);
  });

  it("leaves nothing being written when the record's place cannot be taken", async () => {
    const root = await repository();
    const state = resolve(root, ".lervo/state");
    await mkdir(resolve(state, "knowledge/writing"), { recursive: true });
    await mkdir(resolve(state, "held/record.json/inside"), { recursive: true });
    await expect(
      replacePrivateFile(root, ".lervo/state/held", "record.json", "one"),
    ).rejects.toThrow();
    expect(await readdir(resolve(root, WRITING))).toEqual([]);
  });

  it.each([".lervo/state/held", WRITING])("follows no symbolic link at %s", async (linked) => {
    const root = await repository();
    const outside = await repository();
    await mkdir(resolve(root, linked, ".."), { recursive: true });
    await symlink(outside, resolve(root, linked));
    await expect(
      replacePrivateFile(root, ".lervo/state/held", "record.json", "one"),
    ).rejects.toThrow("private_state_directory_invalid");
    expect(await readdir(outside)).toEqual([]);
  });

  it("removes only its own files left a day ago", async () => {
    const root = await repository();
    const now = new Date();
    await pruneLeftPrivateWrites(root, now);
    await replacePrivateFile(root, ".lervo/state", "record.json", "whole");
    const writing = resolve(root, WRITING);
    const [left, fresh, folder] = [1, 2, 3].map(() => `${randomUUID()}.tmp`);
    await writeFile(resolve(writing, fresh!), '{"half":');
    await mkdir(resolve(writing, folder!));
    for (const name of [left!, "note.tmp"]) await writeFile(resolve(writing, name), "x");
    for (const name of [left!, folder!, "note.tmp"]) await age(resolve(writing, name), now);
    await age(resolve(writing, fresh!), now, DAY_MS - 60_000);
    await pruneLeftPrivateWrites(root, now);
    expect((await readdir(writing)).sort()).toEqual([folder!, fresh!, "note.tmp"].sort());
    expect(await readFile(resolve(root, ".lervo/state/record.json"), "utf8")).toBe("whole");
  });

  it("removes only its own agent-turn slots, past the first that fails", async () => {
    const root = await repository();
    const now = new Date();
    const slots = resolve(root, AGENT_TURNS);
    await mkdir(resolve(slots, `${"b".repeat(24)}.json`), { recursive: true });
    const [denied, alsoDenied] = ["a", "d"].map((each) => `${each.repeat(24)}.json`);
    const fresh = `${"f".repeat(24)}.json`;
    for (const name of [denied!, alsoDenied!, fresh, `${"c".repeat(24)}.json`, "note.txt"])
      await writeFile(resolve(slots, name), "{}");
    for (const name of [denied!, alsoDenied!]) await chmod(resolve(slots, name), 0);
    for (const name of await readdir(slots)) await age(resolve(slots, name), now);
    const recordedAt = new Date(now.getTime() - SLOT_RETENTION_MS + 60_000).toISOString();
    await writeFile(resolve(slots, fresh), JSON.stringify({ recordedAt }));
    await expect(pruneExpiredAgentTurns(root, now)).rejects.toThrow(
      `private_files_not_removed: 2 in ${AGENT_TURNS} (2 EACCES)`,
    );
    expect((await readdir(slots)).sort()).toEqual(
      [denied!, alsoDenied!, fresh, `${"b".repeat(24)}.json`, "note.txt"].sort(),
    );
  });

  it.each([
    [WRITING, AGENT_TURNS, `${"d".repeat(24)}.json`],
    [AGENT_TURNS, WRITING, `${randomUUID()}.tmp`],
    [".lervo/state/knowledge/instruction-capture", WRITING, `${randomUUID()}.tmp`],
  ])(
    "removes nothing through a link at %s, and still cleans %s",
    async (linked, other, leftBehind) => {
      const root = await repository();
      const outside = await repository();
      const now = new Date();
      const names = ["photo.jpg", `${randomUUID()}.tmp`, `${"e".repeat(24)}.json`];
      await mkdir(resolve(outside, "agent-turns"));
      for (const directory of [outside, resolve(outside, "agent-turns")])
        for (const name of names) {
          await writeFile(resolve(directory, name), "mine");
          await age(resolve(directory, name), now);
        }
      await mkdir(resolve(root, other), { recursive: true });
      await writeFile(resolve(root, other, leftBehind), "{}");
      await age(resolve(root, other, leftBehind), now);
      await mkdir(resolve(root, linked, ".."), { recursive: true });
      await symlink(outside, resolve(root, linked));
      const cleanups: Record<string, typeof pruneExpiredAgentTurns> = {
        [AGENT_TURNS]: pruneExpiredAgentTurns,
        [WRITING]: pruneLeftPrivateWrites,
      };
      await cleanups[other]!(root, now);
      await expect(
        cleanups[linked === WRITING ? WRITING : AGENT_TURNS]!(root, now),
      ).rejects.toMatchObject({ code: "private_state_directory_invalid" });
      // A session's own turn is written, or removed, beside the same check.
      const turn = {
        repositoryRoot: root,
        provider: "claude",
        providerSessionId: "s",
        now,
      } as const;
      for (const agentTurn of linked === WRITING ? [] : ["words", null])
        await expect(recordPrecedingAgentTurn({ ...turn, agentTurn })).rejects.toMatchObject({
          code: "private_state_directory_invalid",
        });
      expect(await readdir(resolve(root, other))).toEqual([]);
      for (const directory of [outside, resolve(outside, "agent-turns")])
        expect((await readdir(directory)).filter((name) => name !== "agent-turns").sort()).toEqual(
          [...names].sort(),
        );
    },
  );

  it("evicts the oldest slots over the bound and no file of another name", async () => {
    const root = await repository();
    const now = new Date();
    const slots = resolve(root, AGENT_TURNS);
    await mkdir(slots, { recursive: true });
    const slot = (index: number) => `${index.toString(16).padStart(24, "0")}.json`;
    for (let index = 0; index < 18; index += 1) {
      await writeFile(resolve(slots, slot(index)), "{}");
      await age(resolve(slots, slot(index)), now, DAY_MS - index * 1_000);
    }
    await writeFile(resolve(slots, "note.txt"), "mine");
    await age(resolve(slots, "note.txt"), now, 2 * DAY_MS);
    await recordPrecedingAgentTurn({
      repositoryRoot: root,
      provider: "claude",
      providerSessionId: "s",
      agentTurn: "words",
      now,
    });
    const names = await readdir(slots);
    expect(names).toHaveLength(17);
    expect(names).toContain("note.txt");
    for (const gone of [0, 1, 2]) expect(names).not.toContain(slot(gone));
  });
});

// pli_ed23bc96: a store with a writer of its own leaves drafts no cleanup knows of.
describe("the stores that write through it", () => {
  const at = "2026-12-20T09:00:00.000Z";
  const TRIAL = "trial-20261220-aaaaaaaa";
  const stores = [
    {
      store: "send-backs",
      write: (root: string) =>
        updateSendBackRecord(
          root,
          { provider: "claude", providerSessionId: "session-1" },
          () => ({
            record: {
              provider: "claude",
              transcriptPath: null,
              checkedTo: 0,
              unchecked: { stretches: 0, bytes: 0 },
              sendBacks: [],
              updatedAt: at,
            },
            result: undefined,
          }),
          { waitMs: 5_000 },
        ),
    },
    {
      store: "lesson comparison",
      write: (root: string) =>
        writeLessonComparisonTrial(root, { id: TRIAL, startedAt: at, endsAt: at }),
    },
    {
      store: RESIDENT_CYCLE_STATE_PATH,
      write: (root: string) =>
        writeResidentCycleState(root, {
          schemaVersion: 1,
          fingerprint: null,
          lastCycleAt: at,
          lastResult: "failed",
          idleStreak: 0,
          nextReconcileAt: null,
        }),
    },
  ];

  it.each(stores)("$store drafts nowhere else", async ({ write }) => {
    const root = await repository();
    await write(root);
    expect(await readdir(resolve(root, WRITING))).toEqual([]);
    // Without the shared place there is nowhere left to draft, so the write is refused.
    await rm(resolve(root, WRITING), { recursive: true });
    await writeFile(resolve(root, WRITING), "");
    await expect(write(root)).rejects.toThrow("private_state_directory_invalid");
  });
});
