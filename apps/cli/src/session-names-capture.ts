// Brings a session's kept names up to its transcript's end (ADR-1095). It runs in the full CLI,
// detached, once per compaction: the names it writes are those used before the stretch of the
// conversation that the next compaction still sees in full. It reads only what came since the last
// time, through the provider's own transcript boundary.
import { claudeOwnWords } from "@lervo/adapter-claude";
import { openProviderTranscript } from "@lervo/repository-knowledge-runtime";

import {
  namesIn,
  readSessionNames,
  sessionNamesDirectory,
  withNamesUsed,
  writeSessionNames,
} from "./session-names.js";

/** The most one reading takes from a transcript, such as the first one of a long session. */
export const NAMES_READ_BYTES = 64 * 1024 * 1024;
const NEWLINE = 10;

/** The names on the transcript's whole lines from `offset` on, oldest first, and where they end. */
async function namesFrom(
  path: string,
  offset: number,
): Promise<{ readonly used: string[]; readonly offset: number }> {
  const handle = await openProviderTranscript("claude", path);
  try {
    const { size } = await handle.stat();
    // A transcript shorter than what was read is another file under the same name.
    const known = offset <= size ? offset : 0;
    const start = Math.max(known, size - NAMES_READ_BYTES);
    const used: string[] = [];
    let end = start;
    // Bytes of a line whose end is not read yet; a first line cut by the bound does not parse.
    let rest: Buffer[] = [];
    if (start < size)
      for await (const chunk of handle.createReadStream({
        start,
        end: size - 1,
        autoClose: false,
      }) as AsyncIterable<Buffer>) {
        let from = 0;
        for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, from)) {
          const line = Buffer.concat([...rest, chunk.subarray(from, at)]);
          for (const text of claudeOwnWords(line.toString("utf8"))) used.push(...namesIn(text));
          end += line.length + 1;
          rest = [];
          from = at + 1;
        }
        rest.push(chunk.subarray(from));
      }
    return { used, offset: end };
  } finally {
    await handle.close();
  }
}

/** Adds the names the session used since the last time; a transcript that does not read throws. */
export async function keepSessionNames(input: {
  readonly sessionId: string;
  readonly transcriptPath: string;
  readonly directory?: string;
}): Promise<void> {
  const directory = input.directory ?? sessionNamesDirectory();
  const at = new Date().toISOString();
  const found = await readSessionNames(input.sessionId, directory);
  // A damaged file is written anew from the transcript, which holds what it held.
  const earlier = found.status === "read" ? found.kept : { offset: 0, names: [] };
  const read = await namesFrom(input.transcriptPath, earlier.offset);
  const names = withNamesUsed(earlier.names, read.used);
  await writeSessionNames(
    input.sessionId,
    { schemaVersion: 1, at, offset: read.offset, names },
    directory,
  );
}
