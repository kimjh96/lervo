// ADR-0919: the text a session start left out for space, kept where the session can read it. One
// owner-only file per session, replaced at each start and removed by a start that left out nothing.
import { lstat, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import type { StartSection } from "./session-start-sections.js";
import { terminalIntegrationDirectory } from "./terminal-integration-directory.js";

const DIRECTORY = "session-start";
const NAME = /^[a-f0-9]{32}\.md$/u;
/** A file this old belongs to a session that has not started since. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** The session whose start is kept, under the repository's evidence root. */
export interface OmittedStartSession {
  readonly evidenceRoot: string;
  readonly provider: string;
  readonly providerSessionId: string;
}

function nameOf(session: OmittedStartSession): string {
  const key = sha256(`${session.provider}\0${session.providerSessionId}`);
  return `${key.slice("sha256:".length, "sha256:".length + 32)}.md`;
}

export function omittedStartPath(session: OmittedStartSession): string {
  return resolve(
    session.evidenceRoot,
    ".lervo/state/terminal-integration",
    DIRECTORY,
    nameOf(session),
  );
}

/** Keeps what this start left out; with nothing left out, no file of the session stays. */
export async function keepOmittedStart(
  session: OmittedStartSession,
  omitted: readonly StartSection[],
  now: Date,
): Promise<void> {
  const keep = omitted.length > 0;
  const directory = await terminalIntegrationDirectory(session.evidenceRoot, DIRECTORY, keep);
  const path = resolve(directory, nameOf(session));
  if (!keep) {
    await rm(path, { force: true });
    return;
  }
  await writePrivateTextFile(
    path,
    `${omitted.map((section) => `## ${section.name}\n\n${section.text}`).join("\n\n")}\n`,
  );
  await removeOldStarts(directory, now);
}

async function removeOldStarts(directory: string, now: Date): Promise<void> {
  for (const name of await readdir(directory)) {
    if (!NAME.test(name)) continue;
    const path = resolve(directory, name);
    const stats = await lstat(path).catch(() => null);
    if (stats !== null && now.getTime() - stats.mtimeMs > RETENTION_MS)
      await rm(path, { force: true });
  }
}
