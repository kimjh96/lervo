// Whether a process of this host still works on a provider session, whoever started it (ADR-0821).
import { readHostProcessTable, type ReadProcessTable } from "./host-process-observation.js";

/**
 * Whether any process names `sessionId` in its command line, as a provider does the session it
 * runs. It also finds one no session host claims: a provider that outlived a killed session host,
 * or one a terminal resumed. A process that only mentions the session counts too, since a wrong yes
 * only delays a removal. Rejects when the process table cannot be read, or does not list this
 * process and so is not whole.
 */
export async function processNamesSession(
  sessionId: string,
  read: ReadProcessTable = readHostProcessTable,
): Promise<boolean> {
  const lines = (await read()).split("\n");
  if (!lines.some((line) => Number.parseInt(line, 10) === process.pid))
    throw new Error("The process table does not list this process.");
  return lines.some((line) => line.includes(sessionId));
}
