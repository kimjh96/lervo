// An agent's answer as evidence about a paused provider (ADR-1082). It never clears the pause: the
// agent may use another account, so it only brings the native re-probe forward.
import {
  admissionDirectory,
  openAdmissionDatabase as database,
} from "./provider-admission-database.js";
import { readKnowledgeProviderPauseStates } from "./provider-admission-inspection.js";
import { providerPauseRefusedAt } from "./provider-pause-backoff.js";
import { sqliteRow } from "./sqlite-row.js";

/**
 * Notes that a turn on `provider` ended as it should. Only a pause with no known end keeps it, and
 * only the first answer after each refusal, so a host with no such pause is read and never written.
 * It runs at a turn's end, so it waits for no lock: a busy store throws, and the next turn that ends
 * says the same. Returns whether the pause took it.
 */
export async function recordKnowledgeProviderAnswer(input: {
  provider: "codex" | "claude";
  answeredAt: Date;
  directory?: string;
}): Promise<boolean> {
  const directory = admissionDirectory(input.directory);
  const states = await readKnowledgeProviderPauseStates({ directory });
  const state = states.find(({ provider }) => provider === input.provider);
  if (state === undefined || !state.paused || state.resetAt !== null) return false;
  const answeredAt = input.answeredAt.getTime();
  const db = await database(directory, 0);
  try {
    db.exec("BEGIN IMMEDIATE");
    const pause = sqliteRow(
      db
        .prepare("SELECT * FROM provider_pauses WHERE provider = ? AND reset_at IS NULL")
        .get(input.provider),
    );
    const refusedAt = pause === undefined ? Infinity : providerPauseRefusedAt(pause);
    const taken = answeredAt > refusedAt && Number(pause?.answered_at ?? 0) <= refusedAt;
    if (taken)
      db.prepare("UPDATE provider_pauses SET answered_at = ? WHERE provider = ?").run(
        answeredAt,
        input.provider,
      );
    db.exec("COMMIT");
    return taken;
  } finally {
    db.close();
  }
}
