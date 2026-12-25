import { expect } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import { caller, io } from "./agent-session-fixture.js";

/** The `return` and `drop` commands a text shows an agent, each as it stands between backticks. */
const GUIDED = /`(lervo work (?:return|drop)\b[^`]*)`/gu;

/**
 * Types every `return` and `drop` command of a text as an agent would, with its placeholders filled
 * in, and expects none to be refused for naming no work (pli_928069bd).
 */
export async function expectGuidedReturnsNameTheirWork(
  text: string,
  root: string,
  agentId: string,
): Promise<void> {
  const commands = [...text.matchAll(GUIDED)].map((match) => match[1]!);
  expect(commands).not.toEqual([]);
  for (const command of commands) {
    const typed = command
      .replace("<item-id>", `pli_${"e".repeat(24)}`)
      .replace("<text>", "words")
      .split(" ")
      .slice(2);
    const session = io(root);
    await runWorkCommand(typed, session.value, caller(agentId));
    const answer = [...session.stdout, ...session.stderr].join("");
    expect(answer, command).not.toContain("Name the work with <item-id>");
  }
}
