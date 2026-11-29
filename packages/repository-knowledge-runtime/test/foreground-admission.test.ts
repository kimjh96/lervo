import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  FOREGROUND_TURN_ACTIVITY_WINDOW_MS,
  foregroundWorkPending,
  observeForegroundTurns,
} from "../src/foreground-admission.js";
import { MAXIMUM_ACTIVITY_DIRECTORY_ENTRIES } from "../src/transcript-activity.js";

const now = new Date("2026-11-29T09:00:00.000Z");
const minutes = (count: number) => new Date(now.getTime() - count * 60_000);

async function repository(): Promise<{ root: string; markers: string }> {
  const root = await mkdtemp(join(tmpdir(), "lervo-foreground-"));
  const markers = join(root, ".lervo", "state", "terminal-integration", "open-turns");
  await mkdir(markers, { recursive: true });
  return { root, markers };
}

/** Writes one session's marker; its transcript, when given, was last written at `wroteAt`. */
async function marker(
  input: { root: string; markers: string },
  session: string,
  openedAt: Date,
  wroteAt?: Date,
): Promise<void> {
  const hex = createHash("sha256").update(session).digest("hex");
  const transcript = join(input.root, `${session}.jsonl`);
  if (wroteAt !== undefined) {
    await writeFile(transcript, "{}\n");
    await utimes(transcript, wroteAt, wroteAt);
  }
  await writeFile(
    join(input.markers, `ses_${hex}.json`),
    JSON.stringify({
      provider: "claude",
      providerSessionDigest: `sha256:${hex}`,
      providerTurnDigest: null,
      contextEventId: `evt_${hex.slice(0, 16)}`,
      openedAt: openedAt.toISOString(),
      ...(wroteAt === undefined ? {} : { transcriptAbsent: transcript }),
    }),
  );
}

it("counts a turn whose transcript moved within the window as running", async () => {
  const input = await repository();
  await marker(input, "working", minutes(90), minutes(1));
  await expect(observeForegroundTurns(input.root, now)).resolves.toEqual({
    coverage: "complete",
    running: 1,
    idle: 0,
  });
  await expect(foregroundWorkPending(input.root, () => now)()).resolves.toBe(true);
});

it("does not let an open turn whose transcript stopped moving block background work", async () => {
  const input = await repository();
  const window = FOREGROUND_TURN_ACTIVITY_WINDOW_MS / 60_000;
  await marker(input, "interrupted", minutes(55), minutes(window + 1));
  await marker(input, "no-transcript", minutes(window + 1));
  await expect(observeForegroundTurns(input.root, now)).resolves.toEqual({
    coverage: "complete",
    running: 0,
    idle: 2,
  });
  await expect(foregroundWorkPending(input.root, () => now)()).resolves.toBe(false);
});

/** A subagent's transcript beside the session's, last written at `wroteAt` (Claude's layout). */
async function sidechain(
  root: string,
  session: string,
  wroteAt: Date,
  name = "agent-a",
): Promise<void> {
  const directory = join(root, session, "subagents");
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${name}.jsonl`);
  await writeFile(path, "{}\n");
  await utimes(path, wroteAt, wroteAt);
}

it("counts a turn whose subagent writes while its own transcript stays still as running", async () => {
  const input = await repository();
  const window = FOREGROUND_TURN_ACTIVITY_WINDOW_MS / 60_000;
  await marker(input, "delegating", minutes(50), minutes(window + 20));
  await sidechain(input.root, "delegating", minutes(1));
  await expect(observeForegroundTurns(input.root, now)).resolves.toEqual({
    coverage: "complete",
    running: 1,
    idle: 0,
  });
});

it("lets a turn whose subagents also went still count as idle", async () => {
  const input = await repository();
  const window = FOREGROUND_TURN_ACTIVITY_WINDOW_MS / 60_000;
  await marker(input, "finished", minutes(50), minutes(window + 20));
  await sidechain(input.root, "finished", minutes(window + 5));
  await expect(foregroundWorkPending(input.root, () => now)()).resolves.toBe(false);
});

/** Fills a session's subagent directory past the bound, so these tests write 4,097 files. */
async function crowdedSidechains(root: string, session: string, wroteAt: Date): Promise<string> {
  const directory = join(root, session, "subagents");
  await mkdir(directory, { recursive: true });
  for (let index = 0; index <= MAXIMUM_ACTIVITY_DIRECTORY_ENTRIES; index++) {
    const path = join(directory, `agent-${index}.jsonl`);
    await writeFile(path, "");
    await utimes(path, wroteAt, wroteAt);
  }
  return directory;
}

it("dates a session with more subagent files than it reads by its directory", async () => {
  const input = await repository();
  const window = FOREGROUND_TURN_ACTIVITY_WINDOW_MS / 60_000;
  await marker(input, "crowded", minutes(50), minutes(window + 20));
  const directory = await crowdedSidechains(input.root, "crowded", minutes(window + 5));
  // A subagent file created a minute ago moved the directory.
  await utimes(directory, minutes(1), minutes(1));
  await expect(foregroundWorkPending(input.root, () => now)()).resolves.toBe(true);
}, 30_000);

it("lets a turn whose crowded subagent directory holds only old files count as idle", async () => {
  const input = await repository();
  const window = FOREGROUND_TURN_ACTIVITY_WINDOW_MS / 60_000;
  await marker(input, "waiting", minutes(50), minutes(window + 20));
  const directory = await crowdedSidechains(input.root, "waiting", minutes(window + 5));
  await utimes(directory, minutes(window + 5), minutes(window + 5));
  await expect(observeForegroundTurns(input.root, now)).resolves.toEqual({
    coverage: "complete",
    running: 0,
    idle: 1,
  });
}, 30_000);

it("dates a turn without a transcript by its prompt", async () => {
  const input = await repository();
  await marker(input, "just-prompted", minutes(2));
  await expect(foregroundWorkPending(input.root, () => now)()).resolves.toBe(true);
});

it("ignores an expired turn even while its transcript moves", async () => {
  const input = await repository();
  await marker(input, "expired", minutes(7 * 60), minutes(0));
  await expect(foregroundWorkPending(input.root, () => now)()).resolves.toBe(false);
});

it("finds no foreground work in a repository without markers", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-foreground-"));
  await expect(observeForegroundTurns(root, now)).resolves.toEqual({
    coverage: "complete",
    running: 0,
    idle: 0,
  });
  await expect(foregroundWorkPending(root, () => now)()).resolves.toBe(false);
});

it("counts unreadable markers as foreground work, never as an idle host", async () => {
  const malformed = await repository();
  await writeFile(join(malformed.markers, `ses_${"a".repeat(64)}.json`), "{");
  await expect(observeForegroundTurns(malformed.root, now)).resolves.toEqual({
    coverage: "unreadable",
  });
  await expect(foregroundWorkPending(malformed.root, () => now)()).resolves.toBe(true);

  const foreign = await repository();
  await writeFile(join(foreign.markers, "notes.txt"), "");
  await expect(observeForegroundTurns(foreign.root, now)).resolves.toEqual({
    coverage: "unreadable",
  });

  const linked = await mkdtemp(join(tmpdir(), "lervo-foreground-"));
  const target = await repository();
  await mkdir(join(linked, ".lervo", "state", "terminal-integration"), { recursive: true });
  await symlink(
    target.markers,
    join(linked, ".lervo", "state", "terminal-integration", "open-turns"),
  );
  await expect(observeForegroundTurns(linked, now)).resolves.toEqual({ coverage: "unreadable" });
});

it("reads markers without removing or rewriting any", async () => {
  const input = await repository();
  await marker(input, "expired", minutes(30 * 60));
  await marker(input, "idle", minutes(40));
  const before = await readdir(input.markers);
  await observeForegroundTurns(input.root, now);
  await expect(readdir(input.markers)).resolves.toEqual(before);
});
