// ADR-0956: what a session's hooks say of the commands Lervo ended because of the memory they took.
// The command itself only shows its agent that it was killed, so without this the agent runs it
// again.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { providerSessionDigest } from "./hosted-session-events.js";
import {
  OutgrownCommands,
  outgrownCommandsDirectory,
  type OutgrownNote,
} from "./outgrown-commands.js";

/** The fixed code an agent and the owner can look the end up by. */
const CODE = "command_outgrew_memory";
const GIBIBYTE = 1024 ** 3;

export interface OutgrownCommandLines {
  readonly text: string;
  /** Settles the notes, once the answer that carried them is out. */
  shown(): Promise<void>;
}

const gibibytes = (bytes: number): string => `${(bytes / GIBIBYTE).toFixed(1)} GiB`;

function line({ program, bytes, limitBytes, ended, reportedAt }: OutgrownNote): string {
  // The name comes from the process table, so it is quoted as data.
  const took = `at ${reportedAt} ${JSON.stringify(program)}, counted with everything its command started, held ${gibibytes(bytes)}; one command may take ${gibibytes(limitBytes)} on this computer.`;
  return ended
    ? `- ${took}`
    : `- ${took} Some of its processes still ran after they were killed; look for them before you start more.`;
}

const textOf = (notes: readonly OutgrownNote[]): string =>
  [
    `Lervo ended a command of this session because of the memory it took (${CODE}):`,
    ...notes.map(line),
    "The command did not fail by itself, and Lervo stopped nothing else. Run unchanged, it ends the same way: have it work on less at a time, or bound what it loads.",
  ].join("\n");

/**
 * What the session's agent, or the subagent that calls, has not read of its ended commands; null
 * for nothing, or when `room` does not hold it, which leaves it for the next call. Notes that do
 * not read say nothing here and stop no call.
 */
export async function outgrownCommandLines(
  session: {
    readonly provider: TerminalIntegrationProvider;
    readonly providerSessionId: string;
    readonly subagentId?: string | undefined;
  },
  environment: NodeJS.ProcessEnv,
  room: number = Number.POSITIVE_INFINITY,
): Promise<OutgrownCommandLines | null> {
  const digest = providerSessionDigest(session.provider, session.providerSessionId);
  const commands = new OutgrownCommands(outgrownCommandsDirectory(environment));
  const notes = await commands.unread(digest, session.subagentId).catch(() => []);
  if (notes.length === 0) return null;
  const text = textOf(notes);
  if (text.length > room) return null;
  const ids = notes.map(({ id }) => id);
  return {
    text,
    // One that cannot be settled is told once more, which is better than never.
    shown: () => commands.settle(digest, ids, session.subagentId).catch(() => undefined),
  };
}
