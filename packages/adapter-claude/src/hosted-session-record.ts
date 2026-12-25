// What Claude Code keeps of a session on disk: where it lies, how large it is, and its removal
// (ADR-0821). What a transcript says is read in `hosted-transcript.ts`.
import { lstat, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/** A session as Claude Code files it: its ID and the directory it works in. */
type FiledSession = { readonly sessionId: string; readonly workingDirectory: string };

/**
 * Where Claude Code keeps a session's transcript: `projects/<directory>/<session>.jsonl` under
 * its configuration directory, where `<directory>` is the working directory with every character
 * other than a letter or a digit replaced by `-`.
 */
export function claudeTranscriptPath(
  session: FiledSession,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const configuration = environment.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const directory = session.workingDirectory.replaceAll(/[^A-Za-z0-9]/gu, "-");
  return join(configuration, "projects", directory, `${session.sessionId}.jsonl`);
}

/**
 * The size of Claude Code's transcript of the session in `workingDirectory`, or null when it keeps
 * none. Claude Code writes one once the session's first message arrives, and `--resume` of a
 * session without one ends at once with "No conversation found". A failure other than a missing
 * file is thrown, so an unreadable transcript is never taken for an absent one.
 */
export async function claudeTranscriptBytes(
  session: FiledSession,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number | null> {
  try {
    return (await stat(claudeTranscriptPath(session, environment))).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * What Claude Code keeps of the session: its transcript, and the directory beside it named by the
 * session ID, which holds its subagents' transcripts and the tool results it kept apart.
 */
function claudeSessionPlaces(
  session: FiledSession,
  environment: NodeJS.ProcessEnv,
): { readonly transcript: string; readonly directory: string } {
  const { sessionId } = session;
  // The directory is removed whole, so it must be the session's own and never a parent of it.
  if (
    sessionId === "" ||
    sessionId === "." ||
    sessionId === ".." ||
    basename(sessionId) !== sessionId
  )
    throw new Error(`Lervo could not find the session record of ${JSON.stringify(sessionId)}.`);
  const transcript = claudeTranscriptPath(session, environment);
  return { transcript, directory: join(dirname(transcript), sessionId) };
}

/**
 * Whether Claude Code keeps a transcript or a directory of the session. Its own cleanup removes only
 * the transcript, so the directory may stand alone. A failure other than a missing path is thrown.
 */
export async function claudeKeepsSessionRecord(
  session: FiledSession,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const { transcript, directory } = claudeSessionPlaces(session, environment);
  return (await stands(transcript)) || (await stands(directory));
}

async function stands(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Removes Claude Code's record of the session: its transcript and its directory. Either already
 * gone is no failure. The transcript goes last, so a removal that stops part way leaves the record
 * to be found and removed again.
 */
export async function removeClaudeTranscript(
  session: FiledSession,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const { transcript, directory } = claudeSessionPlaces(session, environment);
  await rm(directory, { recursive: true, force: true });
  await rm(transcript, { force: true });
}
