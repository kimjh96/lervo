import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { KNOWLEDGE_FOREGROUND_YIELD, type BesideCyclesPurpose } from "./foreground-share.js";
import { admissionDirectory, openAdmissionDatabase } from "./provider-admission-database.js";
import { admissionRelease } from "./provider-admission-release.js";
import {
  admissionRequests,
  keptProviderPause,
  pruneStaleRequests,
} from "./provider-admission-requests.js";

/**
 * ADR-0973: admits a call of the work that runs beside full cycles only into a gap: while no other
 * background call runs on the host, of a cycle or of this kind. Its row has a key of its own, one for
 * each purpose of a repository (ADR-1065), and no other caller counts it, so it never makes a
 * turn's or a cycle's call wait. A refused call leaves no waiting row and takes no share; a pause
 * holds it like any other call.
 */
export async function acquireBesideCyclesAdmission(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  purpose: BesideCyclesPurpose;
  directory?: string | undefined;
  now: number;
}) {
  const directory = admissionDirectory(input.directory);
  const requestHash = sha256(`${input.purpose}\0${resolve(input.repositoryRoot)}`);
  const nonce = randomUUID();
  const db = await openAdmissionDatabase(directory);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (keptProviderPause(db, input.provider, input.now).holds)
        throw new KnowledgeConvergenceRuntimeError("knowledge_provider_paused");
      pruneStaleRequests(db, input.now);
      if (admissionRequests(db).some((row) => row.nonce !== null))
        throw new KnowledgeConvergenceRuntimeError(KNOWLEDGE_FOREGROUND_YIELD);
      db.prepare(
        `INSERT INTO requests(repository_hash,owner_pid,requested_at,last_seen_at,provider,purpose,nonce,acquired_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        requestHash,
        process.pid,
        input.now,
        input.now,
        input.provider,
        input.purpose,
        nonce,
        input.now,
        input.now + 10 * 60_000,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
  return {
    observationHash: sha256(
      JSON.stringify({ requestHash, nonce, mode: input.purpose, acquiredAt: input.now }),
    ),
    release: admissionRelease({
      directory,
      repositoryHash: requestHash,
      nonce,
      grant: null,
      reprobe: null,
    }),
  };
}
