// What the pre-tool hook notes of the checkouts a turn reaches, and what the turn's end reads back.
import { execFileSync } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, expect, it } from "vitest";

import { terminalProviderSessionDigest } from "../src/terminal-event-coordinates.js";
import type { TerminalKnowledgeCall } from "../src/terminal-knowledge-trigger.js";
import {
  firstReachedAt,
  noteReachedCheckouts,
  reachedCheckouts,
  setReachedCheckoutsAside,
} from "../src/terminal-turn-reached-checkouts.js";

const bases: string[] = [];
afterEach(async () => {
  await Promise.all(bases.splice(0).map((base) => rm(base, { recursive: true, force: true })));
});

const DIGEST = terminalProviderSessionDigest("claude", "session");
const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));

/** A repository, its linked worktree, and another repository, with the notes of one session. */
async function repositories() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lervo-reached-")));
  bases.push(base);
  const git = (root: string, ...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@e.invalid", ...args]);
  const [main, side, other] = ["main", "side", "other"].map((name) => join(base, name)) as [
    string,
    string,
    string,
  ];
  for (const root of [main, other]) {
    await mkdir(root);
    git(root, "init", "-q", "-b", "main");
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_reached_checkouts" }));
    // A checkout with its event store is one its linked worktrees record into.
    await (await openProjectStorage(root)).close();
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "base");
  }
  git(main, "worktree", "add", "-q", "-b", "side", side);
  const notes = join(main, ".lervo/state/terminal-integration/turn-reached");
  return {
    main,
    side,
    other,
    notes,
    note: (second: number, ...calls: TerminalKnowledgeCall[]) =>
      noteReachedCheckouts({
        provider: "claude",
        providerSessionId: "session",
        workingDirectory: main,
        calls,
        now: at(second),
      }),
    read: (turn: { from: number; until?: number }) =>
      reachedCheckouts({
        evidenceRoot: main,
        providerSessionDigest: DIGEST,
        turnStartedAt: at(turn.from),
        ...(turn.until === undefined ? {} : { until: at(turn.until) }),
        except: [main],
      }),
  };
}

const write = (...paths: string[]): TerminalKnowledgeCall => ({ kind: "write", paths });

it("notes a file named in a folder not made yet, once, from the turn's first call there", async () => {
  const { side, notes, note, read } = await repositories();
  await note(1, { kind: "write", paths: [side], possible: true });
  await note(2, write(join(side, "new/deep/a.ts")));
  await note(3, write(join(side, "new/deep/a.ts")));
  expect(await read({ from: 0 })).toEqual([
    { root: side, since: at(1), written: new Set(["new/deep/a.ts"]), committed: false },
  ]);
  const [file] = await readdir(notes);
  // The working checkout, the one reached, and the file: the repeated call adds nothing.
  expect((await readFile(join(notes, file!), "utf8")).trim().split("\n")).toHaveLength(3);
});

it("notes where an action runs, and nothing for a read or another repository", async () => {
  const { side, other, note, read } = await repositories();
  await note(1, { kind: "read", paths: [join(side, "a.ts")] });
  await note(1, write(join(other, "a.ts")));
  expect(await read({ from: 0 })).toEqual([]);
  await note(2, { kind: "action", action: "commit", directory: side });
  expect(await read({ from: 0 })).toEqual([
    { root: side, since: at(2), written: new Set(), committed: true },
  ]);
});

it("tells a checkout a call was to commit in from one it only passed", async () => {
  const { main, side, note } = await repositories();
  const committedIn = async () =>
    (
      await reachedCheckouts({
        evidenceRoot: main,
        providerSessionDigest: DIGEST,
        turnStartedAt: at(0),
        except: [],
      })
    ).map(({ root, since, committed }) => ({ root, since, committed }));
  await note(1, { kind: "write", paths: [side], possible: true });
  await note(2, { kind: "action", action: "push", directory: side });
  expect(await committedIn()).toEqual([
    { root: main, since: at(1), committed: false },
    { root: side, since: at(1), committed: false },
  ]);
  await note(3, { kind: "action", action: "commit", directory: side });
  expect(await committedIn()).toEqual([
    { root: main, since: at(1), committed: false },
    { root: side, since: at(1), committed: true },
  ]);
  await note(4, { kind: "action", action: "commit" });
  expect((await committedIn())[0]).toEqual({ root: main, since: at(1), committed: true });
});

it("tells when any session first reached a checkout, and fails on notes it cannot read", async () => {
  const { main, side, notes, note } = await repositories();
  expect(await firstReachedAt(main, side)).toBeNull();
  await note(3, write(join(side, "a.ts")));
  await noteReachedCheckouts({
    provider: "claude",
    providerSessionId: "another",
    workingDirectory: main,
    calls: [write(join(side, "b.ts"))],
    now: at(2),
  });
  expect(await firstReachedAt(main, side)).toEqual(at(2));
  const another = terminalProviderSessionDigest("claude", "another").slice("sha256:".length);
  await writeFile(join(notes, `ses_${another}.jsonl`), "{\n");
  await expect(firstReachedAt(main, side)).rejects.toMatchObject({ code: "reached_notes_damaged" });
});

it("keeps the ended turn's notes apart from those of the next one", async () => {
  const { main, side, note, read } = await repositories();
  await note(1, write(join(side, "a.ts")));
  await setReachedCheckoutsAside(main, DIGEST, at(5));
  // The same file again: the next turn's own call, not one already noted.
  await note(6, write(join(side, "a.ts"), join(side, "b.ts")));
  expect(await read({ from: 0, until: 5 })).toEqual([
    { root: side, since: at(1), written: new Set(["a.ts"]), committed: false },
  ]);
  expect(await read({ from: 5 })).toEqual([
    { root: side, since: at(6), written: new Set(["a.ts", "b.ts"]), committed: false },
  ]);
});

it("still names the checkout when the notes are full, so its change is not read as none", async () => {
  const { main, side, notes, note, read } = await repositories();
  await note(1, { kind: "action", action: "commit" });
  const [file] = await readdir(notes);
  const long = { at: at(1).toISOString(), checkout: main, written: "x".repeat(1024 * 1024) };
  await writeFile(join(notes, file!), `${JSON.stringify(long)}\n`);
  await note(2, write(join(side, "a.ts")));
  expect(await read({ from: 0 })).toEqual([
    { root: side, since: at(2), written: new Set(), committed: false },
  ]);
});

it.each([
  ["a line cut short", '{"at":"2026-'],
  ["a line that is no note", '{"checkout":"side"}\n'],
])("throws after %s, whatever is noted next", async (_, damage) => {
  const { side, notes, note, read } = await repositories();
  await note(1, { kind: "action", action: "commit" });
  const [file] = await readdir(notes);
  await appendFile(join(notes, file!), damage);
  await expect(read({ from: 0 })).rejects.toThrow("Damaged reached-checkout notes");
  await note(2, write(join(side, "a.ts")));
  await expect(read({ from: 0 })).rejects.toThrow("Damaged reached-checkout notes");
});

it("throws for damage in the ended turn's notes alone, though the next turn's are whole", async () => {
  const { main, side, notes, note, read } = await repositories();
  await note(1, { kind: "action", action: "commit" });
  const [file] = await readdir(notes);
  await appendFile(join(notes, file!), '{"at":"2026-');
  await setReachedCheckoutsAside(main, DIGEST, at(5));
  await note(6, write(join(side, "a.ts")));
  expect(await readdir(notes)).toHaveLength(2);
  await expect(read({ from: 0, until: 5 })).rejects.toThrow("Damaged reached-checkout notes");
});

it("starts a new line after one that only lacks its end, so both notes are read", async () => {
  const { side, notes, note, read } = await repositories();
  await note(1, write(join(side, "a.ts")));
  const [name] = await readdir(notes);
  const file = join(notes, name!);
  await writeFile(file, (await readFile(file, "utf8")).trimEnd());
  await note(2, write(join(side, "b.ts")));
  expect(await read({ from: 0 })).toEqual([
    { root: side, since: at(1), written: new Set(["a.ts", "b.ts"]), committed: false },
  ]);
});

it("throws when the notes are there and cannot be read", async () => {
  const { notes, note, read } = await repositories();
  await note(1, { kind: "action", action: "commit" });
  await rm(notes, { recursive: true });
  await writeFile(notes, "not a directory");
  await expect(read({ from: 0 })).rejects.toThrow("Unsafe terminal integration directory");
});

it("throws when the session's own file is there and cannot be opened", async () => {
  const { notes, note, read } = await repositories();
  await note(1, { kind: "action", action: "commit" });
  const [name] = await readdir(notes);
  const file = join(notes, name!);
  await rename(file, `${file}.moved`);
  // A link is refused, since what it leads to is not the hook's own file.
  await symlink(`${file}.moved`, file);
  await expect(read({ from: 0 })).rejects.toMatchObject({ code: "ELOOP" });
});
