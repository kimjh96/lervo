import { createInterface } from "node:readline/promises";

/**
 * Asks a person at an interactive terminal. `null` means no person can be asked: stdin or stdout
 * is not a terminal, as in an agent's tool call, a script, or a pipe. An environment variable never
 * stands in for that check, because a session can run without the variables Lervo knows.
 */
export type TerminalConfirmation = (question: string) => Promise<boolean | null>;

export const terminalConfirmation: TerminalConfirmation = async (question) => {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) return null;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await terminal.question(question)).trim().toLowerCase() === "yes";
  } finally {
    terminal.close();
  }
};
