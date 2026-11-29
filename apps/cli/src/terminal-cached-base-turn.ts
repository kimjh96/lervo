// ADR-0645 and ADR-0669: what a hook needs to know about the cached base, kept apart from the
// server's writer.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { resolve } from "node:path";

import { terminalHookRuntimeStorePath } from "@lervo/repository-knowledge";
import {
  terminalBaseDeliveryReasons,
  type TerminalContextBaseDeliveredEventPayload,
} from "@lervo/schemas";

/** The directory beside the context socket that holds cached answers and their markers. */
export const TERMINAL_CACHED_BASE_DIRECTORY = "base";

/** The 16 hex digits the launcher names a cached-base file or marker by. */
export function terminalCachedBaseNameDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** The host's cached-base directory, beside the context socket. */
export function terminalCachedBaseDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(terminalHookRuntimeStorePath(environment), TERMINAL_CACHED_BASE_DIRECTORY);
}

/**
 * Whether the launcher answered this session's latest prompt from the cached base after `since`,
 * the time its latest prepared context was recorded. Such a turn prepared nothing, so its Stop
 * must not take the earlier turn's context for its own.
 */
export async function answeredFromCachedBaseSince(
  providerSessionId: string,
  since: number,
  directory: string = terminalCachedBaseDirectory(),
): Promise<boolean> {
  try {
    return (
      (await lstat(resolve(directory, `${terminalCachedBaseNameDigest(providerSessionId)}.turn`)))
        .mtimeMs > since
    );
  } catch {
    return false;
  }
}

/** What launcher version 9 wrote when it answered the session's latest prompt from the cache. */
export interface CachedBaseTurn {
  /** When the launcher delivered the base: the turn file's modification time. */
  deliveredAtMs: number;
  /** What the launcher wrote: absent from an older launcher's empty file, or malformed. */
  delivery: {
    reason: TerminalContextBaseDeliveredEventPayload["reason"];
    ageMilliseconds: number;
    contentDigest: string;
  } | null;
}

const MAXIMUM_TURN_FILE_BYTES = 256;
const MAXIMUM_CACHE_AGE_MS = 30 * 60_000;

/**
 * The session's turn file, or null when it is missing, unsafe, or not a private regular file. Only
 * the reason, the cache age, and the digest of the printed bytes are read from it.
 */
export async function readCachedBaseTurn(
  providerSessionId: string,
  directory: string = terminalCachedBaseDirectory(),
): Promise<CachedBaseTurn | null> {
  const path = resolve(directory, `${terminalCachedBaseNameDigest(providerSessionId)}.turn`);
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.mode & 0o077) return null;
    const deliveredAtMs = Math.trunc(stat.mtimeMs);
    if (stat.size === 0 || stat.size > MAXIMUM_TURN_FILE_BYTES)
      return { deliveredAtMs, delivery: null };
    let value: { reason?: unknown; age?: unknown; digest?: unknown };
    try {
      value = JSON.parse(
        (await handle.readFile({ encoding: "utf8" })).slice(0, MAXIMUM_TURN_FILE_BYTES),
      ) as typeof value;
    } catch {
      // The launcher writes the file in place, so a hook can read it half written: the delivery
      // still happened, only what it wrote is unknown.
      return { deliveredAtMs, delivery: null };
    }
    if (value === null || typeof value !== "object") return { deliveredAtMs, delivery: null };
    const reason = terminalBaseDeliveryReasons.find((known) => known === value.reason);
    const age = value.age;
    const valid =
      reason !== undefined &&
      Number.isSafeInteger(age) &&
      (age as number) >= 0 &&
      (age as number) <= MAXIMUM_CACHE_AGE_MS &&
      typeof value.digest === "string" &&
      /^sha256:[a-f0-9]{64}$/u.test(value.digest);
    return {
      deliveredAtMs,
      delivery: valid
        ? { reason, ageMilliseconds: age as number, contentDigest: value.digest as string }
        : null,
    };
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}
