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
