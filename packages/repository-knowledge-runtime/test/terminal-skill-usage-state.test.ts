import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { EventDraftV7 } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import type { EventEnvelope } from "@lervo/schemas";
import { afterEach, beforeEach, expect, it } from "vitest";

import { retainPrivateTerminalSkillTurn } from "../src/terminal-skill-private.js";
import { projectTerminalSkillUsage } from "../src/terminal-skill-projection.js";
import { TERMINAL_SKILL_USAGE_CURSOR_PATH } from "../src/terminal-skill-usage-cursor.js";
import {
  readTerminalSkillUsage,
  refreshTerminalSkillUsage,
} from "../src/terminal-skill-usage-state.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date("2026-11-20T12:00:00.000Z");
const skills = [
  { skillId: "deploy", path: ".agents/skills/deploy/SKILL.md", contentHash: sha256("skill") },
];
let root: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-skill-usage-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** An in-memory log of skill events that records the sequence each read started after. */
function storage() {
  const log: EventEnvelope[] = [];
  const reads: number[] = [];
  const append = (
    eventId: string,
    observedAt: number,
    { type, ...payload }: Record<string, string> = {
      type: "terminal.skill.observed",
      skillId: "deploy",
      path: skills[0]!.path,
    },
  ) =>
    log.push({
      eventId,
      seq: log.length + 1,
      eventHash: `sha256:${String(log.length + 1).padStart(64, "0")}`,
      type,
      payload: { ...payload, observedAt: new Date(observedAt).toISOString() },
    } as unknown as EventEnvelope);
  const events = {
    list: (options: { afterSeq?: number; limit?: number; types?: string[] } = {}) => {
      const afterSeq = options.afterSeq ?? 0;
      reads.push(afterSeq);
      return log
        .filter((event) => event.seq > afterSeq && options.types?.includes(event.type) !== false)
        .slice(0, options.limit ?? 100);
    },
    get: (eventId: string) => log.find((event) => event.eventId === eventId) ?? null,
    latest: () => log.at(-1) ?? null,
    latestHash: () => log.at(-1)?.eventHash ?? null,
  };
  return {
    log,
    reads,
    append,
    storage: { paths: { repositoryRoot: root }, events } as unknown as ProjectStorage,
  };
}

/** The usage a refresh leaves, without the time it was made. */
async function usage() {
  const { projectedAt: _, ...rest } = (await readTerminalSkillUsage(root))!;
  return rest;
}

it("reads nothing while its inputs are unchanged, then only the events recorded since", async () => {
  const s = storage();
  s.append("evt_skill_old_0001", NOW.getTime() - 40 * DAY);
  s.append("evt_skill_old_0002", NOW.getTime() - 35 * DAY);
  s.append("evt_skill_new_0003", NOW.getTime() - DAY);
  await refreshTerminalSkillUsage(s.storage, skills, NOW);
  expect(s.reads[0]).toBe(0);
  expect((await usage()).skills[0]).toMatchObject({ observedInvocationCount: 1 });
  expect((await readTerminalSkillUsage(root))!.projectedAt).toBe(NOW.toISOString());

  // Unchanged head, day and catalog: no read at all (ADR-0597).
  const before = s.reads.length;
  await refreshTerminalSkillUsage(s.storage, skills, NOW);
  expect(s.reads).toHaveLength(before);

  s.append("evt_skill_new_0004", NOW.getTime());
  await refreshTerminalSkillUsage(s.storage, skills, NOW);
  expect(s.reads.slice(before)).toEqual([3, 4]);
  expect((await usage()).skills[0]).toMatchObject({
    observedInvocationCount: 2,
    evidenceEventIds: ["evt_skill_new_0003", "evt_skill_new_0004"],
  });

  // A forced refresh projects again with the head unchanged, and counts no event twice.
  const forced = s.reads.length;
  await refreshTerminalSkillUsage(s.storage, skills, NOW, { force: true });
  expect(s.reads.slice(forced)).toEqual([4]);
  expect((await usage()).skills[0]).toMatchObject({ observedInvocationCount: 2 });
});

/** What a log holds in turns: invocations at two paths, assessed turns, and an unrelated event. */
const KINDS: Record<string, string>[] = [
  { type: "terminal.skill.observed", skillId: "deploy", path: skills[0]!.path },
  { type: "terminal.skill.observed", skillId: "deploy", path: ".agents/skills/moved/SKILL.md" },
  { type: "terminal.skill.turn_assessed", skillTelemetry: "observed", provider: "claude" },
  { type: "terminal.skill.turn_assessed", skillTelemetry: "observed", provider: "codex" },
  { type: "terminal.skill.turn_assessed", skillTelemetry: "unavailable", provider: "claude" },
  { type: "terminal.skill.turn_assessed", skillTelemetry: "truncated", provider: "claude" },
  { type: "terminal.skill.turn_assessed", skillTelemetry: "unknown", provider: "claude" },
  { type: "terminal.turn.observed" },
];

it("counts as a projection from every event does while the window moves on", async () => {
  const s = storage();
  const step = 7 * HOUR + 60_000;
  let events = 0;
  for (let at = NOW.getTime() - 45 * DAY; at <= NOW.getTime() + 45 * DAY; at += step) {
    s.append(`evt_skill_${String(events).padStart(6, "0")}`, at, KINDS[events++ % KINDS.length]);
    if (events % 5 !== 0) continue;
    const now = new Date(at + HOUR / 2);
    await refreshTerminalSkillUsage(s.storage, skills, now);
    const { projectedAt: _, ...whole } = projectTerminalSkillUsage({ skills, events: s.log, now });
    expect(await usage()).toEqual(whole);
  }
  // 30 days hold about 102 of the 308 events, one in eight of each kind, so the oldest left.
  const kept = await usage();
  for (const count of [
    kept.skills[0]!.observedInvocationCount,
    kept.observedTurnCount,
    kept.unavailableTurnCount,
    kept.truncatedTurnCount,
    kept.unknownTurnCount / 2,
  ])
    expect([12, 13]).toContain(Math.round(count));
  // The cursor keeps the hours of the window alone, so it does not grow with the log.
  const cursor = JSON.parse(
    await readFile(resolve(root, TERMINAL_SKILL_USAGE_CURSOR_PATH), "utf8"),
  );
  const hours = Object.keys(cursor.tally.skills[0].hours).map(Number);
  expect(Math.min(...hours)).toBeGreaterThanOrEqual(Date.parse((await usage()).windowStart));
  // With nothing new, the window still moves on and empties.
  const later = new Date(NOW.getTime() + 80 * DAY);
  await refreshTerminalSkillUsage(s.storage, skills, later);
  expect((await usage()).skills[0]).toMatchObject({
    observedInvocationCount: 0,
    evidenceEventIds: [],
  });
});

it("counts a turn kept on this host until the log has its events", async () => {
  const s = storage();
  s.append("evt_skill_log_0001", NOW.getTime() - DAY);
  const observedAt = new Date(NOW.getTime() - HOUR).toISOString();
  const kept = "evt_skill_kept_0002";
  await retainPrivateTerminalSkillTurn(
    root,
    {
      contextEventId: "evt_context_0002",
      observedAt,
      events: [
        {
          eventId: kept,
          type: "terminal.skill.observed",
          payload: {
            providerSessionDigest: sha256("session"),
            providerTurnDigest: null,
            observedAt,
            provider: "claude",
            source: "provider_transcript",
            ...skills[0]!,
          },
        } as unknown as EventDraftV7,
      ],
    },
    NOW,
  );
  await refreshTerminalSkillUsage(s.storage, skills, NOW, { force: true });
  expect((await usage()).skills[0]).toMatchObject({
    observedInvocationCount: 2,
    evidenceEventIds: [kept, "evt_skill_log_0001"],
  });
  s.append(kept, Date.parse(observedAt));
  await refreshTerminalSkillUsage(s.storage, skills, NOW, { force: true });
  expect((await usage()).skills[0]).toMatchObject({ observedInvocationCount: 2 });
});

it.each([
  ["cannot be parsed", () => "{"],
  [
    "is of an earlier version",
    (text: string) => text.replace('"schemaVersion": 2', '"schemaVersion": 1'),
  ],
  [
    "holds counts that are no numbers",
    (text: string) => text.replace(/("\d{13}": )1/u, '$1"many"'),
  ],
])("reads the whole log again when the cursor %s", async (_, damage) => {
  const s = storage();
  s.append("evt_skill_new_0001", NOW.getTime() - DAY);
  await refreshTerminalSkillUsage(s.storage, skills, NOW);
  const path = resolve(root, TERMINAL_SKILL_USAGE_CURSOR_PATH);
  const text = await readFile(path, "utf8");
  expect(damage(text)).not.toBe(text);
  await writeFile(path, damage(text));
  s.reads.length = 0;
  await refreshTerminalSkillUsage(s.storage, skills, NOW);
  expect(s.reads[0]).toBe(0);
  expect((await usage()).skills[0]).toMatchObject({ observedInvocationCount: 1 });
});

it("reads the whole log again when the cursor's last event is not in this log", async () => {
  const first = storage();
  first.append("evt_skill_old_0001", NOW.getTime() - 40 * DAY);
  first.append("evt_skill_new_0002", NOW.getTime() - DAY);
  await refreshTerminalSkillUsage(first.storage, skills, NOW);
  // A replaced event store under the same checkout: the last event read names none there.
  const second = storage();
  second.append("evt_skill_other_001", NOW.getTime() - DAY);
  await refreshTerminalSkillUsage(second.storage, skills, NOW);
  expect(second.reads[0]).toBe(0);
  expect((await usage()).skills[0]).toMatchObject({ observedInvocationCount: 1 });
});
