// The provider session a command really runs under (ADR-0700): the nearest process above it whose
// arguments name a session Lervo launched. The environment can say otherwise, so it is not asked.
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { readHostedLaunchRecords } from "./hosted-launch-records.js";

const execute = promisify(execFile);
/** How many processes above a command are looked at: shells and a provider, with room. */
const MAXIMUM_ANCESTORS = 16;
const PS_TIMEOUT_MS = 2_000;
const MAXIMUM_OUTPUT_BYTES = 4 * 1024 * 1024;

export async function executingSession(
  recordsPath: string,
  processId: number,
): Promise<{ provider: string; sessionId: string } | null> {
  const sessions = new Map(
    (await readHostedLaunchRecords(recordsPath)).map(({ sessionId, provider }) => [
      sessionId,
      provider,
    ]),
  );
  for (let pid = processId, seen = 0; pid > 1 && seen < MAXIMUM_ANCESTORS; seen += 1) {
    const { stdout } = await execute("ps", ["-ww", "-o", "ppid=,args=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: PS_TIMEOUT_MS,
      maxBuffer: MAXIMUM_OUTPUT_BYTES,
    });
    const match = /^\s*(\d+)\s([\s\S]*)$/u.exec(stdout);
    if (match === null) return null;
    const words = new Set(match[2]!.split(/[\s=]+/u));
    for (const [sessionId, provider] of sessions)
      if (words.has(sessionId)) return { provider, sessionId };
    pid = Number(match[1]);
  }
  return null;
}
