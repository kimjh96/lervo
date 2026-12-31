import { privateTerminalSkillTurns } from "./terminal-skill-private.js";
import { resolve } from "node:path";
import type { ProjectStorage } from "@lervo/project-storage";
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";
import { latestEventHash } from "@lervo/storage-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";
import {
  readTerminalSkillUsageCursor,
  writeTerminalSkillUsageCursor,
} from "./terminal-skill-usage-cursor.js";
import type { InstalledTerminalSkill } from "./terminal-installed-skills.js";
import {
  projectTerminalSkillTallies,
  type TerminalSkillUsageProjection,
} from "./terminal-skill-projection.js";
import {
  emptyTerminalSkillUsageTally,
  forgetBeforeTerminalSkillWindow,
  TERMINAL_SKILL_USAGE_EVENT_TYPES,
  tallyTerminalSkillUsage,
  type TerminalSkillUsageTally,
} from "./terminal-skill-usage-tally.js";

export const TERMINAL_SKILL_USAGE_PATH = ".lervo/state/knowledge/terminal-skills/usage.json";

export async function readTerminalSkillUsage(
  root: string,
): Promise<TerminalSkillUsageProjection | null> {
  const result = await readPrivateJsonFile(
    resolve(root, TERMINAL_SKILL_USAGE_PATH),
    2 * 1024 * 1024,
  );
  if (result.status !== "read") return null;
  const value = result.value as TerminalSkillUsageProjection | null;
  return value?.schemaVersion === 1 &&
    Number.isFinite(Date.parse(value.projectedAt)) &&
    Array.isArray(value.skills) &&
    value.skills.length <= 1024
    ? value
    : null;
}

const EVENT_PAGE = 1000;

/** The invocations of turns kept privately, except those whose events the log has by now. */
async function privateInvocations(
  storage: ProjectStorage,
  now: Date,
): Promise<TerminalSkillUsageTally> {
  const tally = emptyTerminalSkillUsageTally();
  const turns = await privateTerminalSkillTurns(storage.paths.repositoryRoot, now);
  tallyTerminalSkillUsage(
    tally,
    turns
      .flatMap((turn) => turn.events)
      .filter(
        (event) =>
          event.type === "terminal.skill.observed" && storage.events.get(event.eventId) === null,
      ),
  );
  return tally;
}

/**
 * One current bounded projection. ADR-0597: it is skipped while its inputs (event head, UTC day,
 * installed skills) are unchanged. The events it already counted stay counted by the hour, so a
 * refresh reads only the skill events recorded since the last one, however many the window holds.
 * `force` projects again after this cycle retained private turns, which append no event.
 */
export async function refreshTerminalSkillUsage(
  storage: ProjectStorage,
  skills: InstalledTerminalSkill[],
  now: Date,
  options: { force?: boolean } = {},
): Promise<void> {
  const root = storage.paths.repositoryRoot;
  const sourceKey = sha256(
    canonicalJson({
      head: latestEventHash(storage.events),
      day: now.toISOString().slice(0, 10),
      skills,
    }),
  );
  const cursor = await readTerminalSkillUsageCursor(root, storage.events);
  if (
    options.force !== true &&
    cursor?.sourceKey === sourceKey &&
    (await readTerminalSkillUsage(root)) !== null
  )
    return;
  const tally = cursor?.tally ?? emptyTerminalSkillUsageTally();
  let last = cursor?.last ?? null;
  while (true) {
    // ADR-0554: a typed read costs only the skill events, never the length of history.
    const batch = storage.events.list({
      afterSeq: last?.seq ?? 0,
      limit: EVENT_PAGE,
      types: [...TERMINAL_SKILL_USAGE_EVENT_TYPES],
    });
    const newest = batch.at(-1);
    if (newest === undefined) break;
    tallyTerminalSkillUsage(tally, batch);
    last = { seq: newest.seq, eventId: newest.eventId };
  }
  forgetBeforeTerminalSkillWindow(tally, now);
  await writePrivateJsonFile(
    resolve(root, TERMINAL_SKILL_USAGE_PATH),
    projectTerminalSkillTallies({
      skills,
      recorded: tally,
      privately: await privateInvocations(storage, now),
      now,
    }),
  );
  await writeTerminalSkillUsageCursor(root, { sourceKey, last, tally });
}
