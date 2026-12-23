import { execFile } from "@lervo/bounded-process";

import type { RepositoryReading, RepositoryReadProbe } from "./host-follow-rollback-hold.js";
import { STARTUP_EFFECTS_VARIABLE } from "./startup-effects.js";

const readTimeoutMilliseconds = 60_000;
const maximumOutputBytes = 1024 * 1024;

/** `event-contract` starts a refusal with its code: `event_writer_schema_newer: <message>`. */
const refusalPattern = /^([a-z][a-z0-9_]{0,95}): /u;
/** The code a CLI answers with for a folder that holds no Lervo store. */
const absentStoreCode = "not_initialized";

function readingOf(exitCode: unknown, stdout: string, stderr: string): RepositoryReading {
  if (exitCode === 0) {
    try {
      const status = JSON.parse(stdout) as {
        coordinate?: { selectedEventSchemaVersion?: unknown };
      };
      if (typeof status?.coordinate?.selectedEventSchemaVersion === "number")
        return { kind: "readable" };
    } catch {
      // An answer in another form proves nothing about the repository.
    }
    return { kind: "unanswered" };
  }
  const code = exitCode === 1 ? refusalPattern.exec(stderr)?.[1] : undefined;
  if (code === undefined) return { kind: "unanswered" };
  return code === absentStoreCode ? { kind: "absent" } : { kind: "refused", code };
}

/**
 * Runs `event-contract status` of one CLI install, which reads the repository's selected record
 * format with that install's own reader. Asking the install itself keeps no list here of what
 * each release reads.
 */
export function createRepositoryReadProbe(
  environment: NodeJS.ProcessEnv,
  timeoutMilliseconds = readTimeoutMilliseconds,
): RepositoryReadProbe {
  return (executable, repositoryRoot, signal) =>
    new Promise((resolvePromise) => {
      execFile(
        executable,
        ["event-contract", "status", "--root", repositoryRoot, "--json"],
        {
          env: { ...environment, [STARTUP_EFFECTS_VARIABLE]: "skip" },
          encoding: "utf8",
          maxBuffer: maximumOutputBytes,
          timeout: timeoutMilliseconds,
          ...(signal === undefined ? {} : { signal }),
        },
        (error, stdout, stderr) =>
          resolvePromise(readingOf(error === null ? 0 : error.code, stdout, stderr)),
      );
    });
}
