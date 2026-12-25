// Whether a shell command changes a Lervo work record (ADR-0928). `lervo work` has one subcommand
// that only reads, `list`; every other one records what an agent decided about its work. Rule
// delivery keeps its own, narrower set of consequential actions, so this adds no rule to a call.
import { shellCommandWords, shellStatements } from "./shell-statements.js";

const READS_WORK = "list";

/** Whether one of the command's own statements runs a `lervo work` command that is not a read. */
export function shellRecordsWork(command: string): boolean {
  return shellStatements(command).some((statement) => {
    const [program, noun, verb] = shellCommandWords(statement.words);
    return program === "lervo" && noun === "work" && verb !== undefined && verb !== READS_WORK;
  });
}
