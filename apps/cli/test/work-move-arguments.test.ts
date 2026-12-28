import { describe, expect, it } from "vitest";

import {
  parseWorkArguments,
  splitProgram,
  WorkUsageError,
  type WorkAction,
} from "../src/work-command-arguments.js";
import { checkMoveArguments } from "../src/work-move-arguments.js";

const AGENT = `agt_${"a".repeat(24)}`;
const ITEM = `pli_${"b".repeat(24)}`;
const NOW = new Date("2026-12-28T00:00:00.000Z");

function check(line: string): void {
  const { head, program } = splitProgram(line.split(" "));
  const { values, positionals } = parseWorkArguments(head);
  checkMoveArguments(positionals[0] as WorkAction, positionals[1], values, program, NOW);
}

describe("what a move of lervo work needs of its own line (ADR-1032)", () => {
  it.each([
    ["assign", "--to is an agent's ID"],
    [`assign --to ${AGENT} --in x`, "--in is a conversation's ID."],
    [`assign ${ITEM} --to ${AGENT} --title t`, "drop --title."],
    [`assign --to ${AGENT} --done-when d`, "--title"],
    [`assign --to ${AGENT} --title t`, "--done-when"],
    [`assign --to ${AGENT} --title t --done-when d --parent x`, "take the ID of work."],
    [`assign --to ${AGENT} --title t --done-when d --after x`, "take the ID of work."],
    [`assign --to ${AGENT} --title t --done-when d --from x`, "--from"],
    ["return", "Name the work with <item-id>."],
    ["drop", "Name the work with <item-id>."],
    ["done --approve --rule-kept x", "take an owner rule ID"],
    ["done --rule-kept x", "go with --approve or --problem."],
    ["done --branch b", "--branch says where --commit is."],
    [`return ${ITEM} --branch b`, "--branch says where --commit is."],
    ["done -- true", "done takes no program after --."],
    ["wait", "Give one of"],
    ["wait --for x", "--for names a record"],
    ["installed", "installed takes"],
    ["tested", "tested takes the program"],
  ])("refuses %s", (line, message) => {
    expect(() => check(line)).toThrow(WorkUsageError);
    expect(() => check(line)).toThrow(message);
  });

  it.each([
    "list",
    "done --learned none",
    "wait --until 2026-12-28T01:00:00Z",
    `wait --for ${ITEM}`,
    "tested -- true",
    `drop ${ITEM}`,
    `assign ${ITEM} --to ${AGENT}`,
    `assign --to ${AGENT} --title t --done-when d --from none`,
  ])("takes %s, whatever the records say", (line) => {
    expect(() => check(line)).not.toThrow();
  });
});
