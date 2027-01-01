// The units of the recorded verification results (ADR-1199), kept beside the carried execution
// window so a citation is answered without reading every completion and its CAS original again.
import type { DatabaseSync } from "node:sqlite";

import type { EventEnvelope } from "@lervo/schemas";
import { visitEventsOfTypes, type EventStore } from "@lervo/storage-contract";

import { isUnverifiableEvidence } from "./evidence-read-errors.js";
import { evidenceUnitDerivation, evidenceUnitOf } from "./evidence-unit.js";
import { type CarriedWindowHead, windowHeadStands } from "./execution-evidence-window.js";
import { openWindow, windowMissed } from "./execution-evidence-window-file.js";
import { sha256 } from "./integrity.js";
import type { CitedUnits } from "./scan-unit-lookup.js";
import { supplementalSourceMalformed } from "./supplemental-evidence-source.js";
import { COMPLETED_TYPES, completedId, MAX_RESULTS } from "./verification-completions.js";
import {
  MAX_TOTAL_RESULT_BYTES,
  type VerificationResultReads,
  verifiedCompletion,
} from "./verification-result-reading.js";

/** The latest completion of one verification, and its result's unit once it was verified. */
interface KeptCompletion {
  verificationId: string;
  seq: number;
  eventId: string;
  completionDigest: string;
  verified: { bytes: number; unitId: string; unitVersionId: string } | null;
}

/** The event the kept rows were read through, and the code and project their units were made for. */
type KeptThrough = CarriedWindowHead & { derivation: string };

/** What the last ask left: the event it read through, and the newest completions, newest first. */
interface KeptCompletions {
  through: KeptThrough | null;
  newest: KeptCompletion[];
  /** The digest of a verification's completions, also of one older than the newest. */
  digestOf(verificationId: string): string | undefined;
}

interface HeldInput extends VerificationResultReads {
  root: string;
  projectId: string;
  events: Pick<EventStore, "latest" | "list" | "get">;
  asked: CitedUnits;
  /** The policy's limit, past which a whole collection refuses a result. */
  maximumFileBytes: number;
}

/**
 * Of what is asked, the units of the results that `collectVerificationResultSources` returns. Only
 * the completions recorded since the last ask are read and verified, and each result that a hit
 * names is verified again. `must_collect` when the history holds anything a whole collection would
 * refuse, so that collection reports it, or when another connection keeps the lock. Other failures
 * throw.
 */
export async function heldByVerificationResults(
  input: HeldInput,
): Promise<CitedUnits | "must_collect"> {
  let db: DatabaseSync | undefined;
  try {
    db = openWindow(input.root);
    return await heldWith(db, input);
  } catch (error) {
    if (windowMissed(error) || isUnverifiableEvidence(error)) return "must_collect";
    throw error;
  } finally {
    db?.close();
  }
}

async function heldWith(db: DatabaseSync, input: HeldInput): Promise<CitedUnits | "must_collect"> {
  const held: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
  const head = input.events.latest();
  if (head === null) return held;
  const derivation = evidenceUnitDerivation(input.projectId);
  const kept = readKept(db, derivation, head, input.events);
  const appended = completionsSince(kept, head, input.events);
  if (appended === "must_collect") return appended;
  const newest = [
    ...[...appended.values()].reverse(),
    ...kept.newest.filter(({ verificationId }) => !appended.has(verificationId)),
  ].slice(0, MAX_RESULTS);
  const window = await verifiedWindow(newest, input);
  if (window === "must_collect") return window;
  if (appended.size > 0 || kept.through === null)
    record(db, { derivation, head, was: kept.through, appended: [...appended.values()] });
  for (const completion of window) {
    const { unitId, unitVersionId } = completion.verified!;
    const citesUnit = input.asked.unitIds.has(unitId);
    const citesVersion = input.asked.versionIds.has(unitVersionId);
    if (!citesUnit && !citesVersion) continue;
    const again = await verifiedUnit(completion, input, MAX_TOTAL_RESULT_BYTES);
    if (again === "must_collect" || again === "beyond_window") return "must_collect";
    if (again.unitId !== unitId || again.unitVersionId !== unitVersionId) return "must_collect";
    if (citesUnit) held.unitIds.add(unitId);
    if (citesVersion) held.versionIds.add(unitVersionId);
  }
  return held;
}

/** The newest results within the byte window, each verified now or by an earlier ask. */
async function verifiedWindow(
  newest: readonly KeptCompletion[],
  input: HeldInput,
): Promise<KeptCompletion[] | "must_collect"> {
  const window: KeptCompletion[] = [];
  let room = MAX_TOTAL_RESULT_BYTES;
  for (const completion of newest) {
    if (completion.verified === null) {
      const unit = await verifiedUnit(completion, input, room);
      if (unit === "must_collect") return unit;
      if (unit === "beyond_window") break;
      completion.verified = unit;
    }
    if (completion.verified.bytes > room) break;
    if (completion.verified.bytes > input.maximumFileBytes) return "must_collect";
    room -= completion.verified.bytes;
    window.push(completion);
  }
  return window;
}

async function verifiedUnit(
  completion: KeptCompletion,
  input: HeldInput,
  room: number,
): Promise<NonNullable<KeptCompletion["verified"]> | "beyond_window" | "must_collect"> {
  const event = input.events.get(completion.eventId);
  if (event === null) return "must_collect";
  const source = await verifiedCompletion(event, input, room, "omit");
  if (source === "beyond_window") return source;
  if (supplementalSourceMalformed(source)) return "must_collect";
  const { unitId, unitVersionId } = evidenceUnitOf(input.projectId, source);
  return { bytes: Buffer.byteLength(source.content), unitId, unitVersionId };
}

/**
 * The latest completion of each verification completed since the last ask, oldest first. Every
 * completion of one verification must agree; whether an older disagreement matters depends on what
 * the whole window selects, so a whole collection decides it.
 */
function completionsSince(
  kept: KeptCompletions,
  head: EventEnvelope,
  events: HeldInput["events"],
): Map<string, KeptCompletion> | "must_collect" {
  const appended = new Map<string, KeptCompletion>();
  let agree = true;
  visitEventsOfTypes({
    events,
    types: COMPLETED_TYPES,
    afterSeq: kept.through?.seq ?? 0,
    throughSeq: head.seq,
    visit: (event) => {
      const verificationId = completedId(event);
      const completionDigest = sha256(JSON.stringify(event.payload));
      const before =
        appended.get(verificationId)?.completionDigest ?? kept.digestOf(verificationId);
      if (before !== undefined && before !== completionDigest) agree = false;
      // Re-inserting keeps the map ordered by each verification's latest completion.
      appended.delete(verificationId);
      appended.set(verificationId, {
        verificationId,
        seq: event.seq,
        eventId: event.eventId,
        completionDigest,
        verified: null,
      });
    },
  });
  return agree ? appended : "must_collect";
}

interface KeptRow {
  verification_id: string;
  seq: number;
  event_id: string;
  completion_digest: string;
  bytes: number | null;
  unit_id: string | null;
  unit_version_id: string | null;
}

function readThrough(db: DatabaseSync): KeptThrough | null {
  const row = db.prepare("SELECT * FROM verification_units_header WHERE id = 1").get() as
    | { derivation: string; through_seq: number; through_event_id: string; through_hash: string }
    | undefined;
  return row === undefined
    ? null
    : {
        derivation: row.derivation,
        seq: Number(row.through_seq),
        eventId: row.through_event_id,
        eventHash: row.through_hash,
      };
}

/** What an earlier ask kept for this derivation, when the store still holds the event it names. */
function readKept(
  db: DatabaseSync,
  derivation: string,
  head: EventEnvelope,
  events: HeldInput["events"],
): KeptCompletions {
  db.exec("BEGIN");
  try {
    const through = readThrough(db);
    if (
      through === null ||
      through.derivation !== derivation ||
      !windowHeadStands(events, through, head)
    )
      return { through: null, newest: [], digestOf: () => undefined };
    const rows = db
      .prepare("SELECT * FROM verification_units ORDER BY seq DESC LIMIT ?")
      .all(MAX_RESULTS) as unknown as KeptRow[];
    const digest = db.prepare(
      "SELECT completion_digest FROM verification_units WHERE verification_id = ?",
    );
    return {
      through,
      newest: rows.map(keptCompletion),
      digestOf: (verificationId) =>
        (digest.get(verificationId) as Pick<KeptRow, "completion_digest"> | undefined)
          ?.completion_digest,
    };
  } finally {
    db.exec("ROLLBACK");
  }
}

const keptCompletion = (row: KeptRow): KeptCompletion => ({
  verificationId: row.verification_id,
  seq: Number(row.seq),
  eventId: row.event_id,
  completionDigest: row.completion_digest,
  verified:
    row.bytes === null || row.unit_id === null || row.unit_version_id === null
      ? null
      : { bytes: Number(row.bytes), unitId: row.unit_id, unitVersionId: row.unit_version_id },
});

interface KeptChange {
  derivation: string;
  head: EventEnvelope;
  was: KeptThrough | null;
  appended: readonly KeptCompletion[];
}

/**
 * Records what was read through `head`, unless another ask moved the rows since `was` was read;
 * that one recorded them. `was` null replaces whatever is there.
 */
function record(db: DatabaseSync, change: KeptChange): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    applyKept(db, change);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  db.exec("COMMIT");
}

function applyKept(db: DatabaseSync, { derivation, head, was, appended }: KeptChange): void {
  if (was === null) db.exec("DELETE FROM verification_units");
  else {
    const now = readThrough(db);
    if (now?.eventHash !== was.eventHash || now.derivation !== was.derivation) return;
  }
  const upsert = db.prepare(
    `INSERT OR REPLACE INTO verification_units
       (verification_id, seq, event_id, completion_digest, bytes, unit_id, unit_version_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const { verificationId, seq, eventId, completionDigest, verified } of appended)
    upsert.run(
      verificationId,
      seq,
      eventId,
      completionDigest,
      verified?.bytes ?? null,
      verified?.unitId ?? null,
      verified?.unitVersionId ?? null,
    );
  db.prepare(
    `INSERT OR REPLACE INTO verification_units_header
       (id, derivation, through_seq, through_event_id, through_hash) VALUES (1, ?, ?, ?, ?)`,
  ).run(derivation, head.seq, head.eventId, head.eventHash);
}
