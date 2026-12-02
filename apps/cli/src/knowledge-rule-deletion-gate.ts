// An owner rule changes only by the owner's words: intake states one, and
// `lervo knowledge instruction retire` takes one out of force. Adding, changing, or deleting its
// generated file and committing does the same without them, so the commit gate holds an AI
// session's commit that does. Lervo's own rule commits skip the hook, and its other commits clear
// the AI session's variables; a person committing in a plain terminal acts as the owner.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "@lervo/repository-knowledge";

import { PROVIDER_SESSION_VARIABLES } from "./terminal-open-turns.js";

const execute = promisify(execFile);
const RULE_FILE = /^docs\/instructions\/generated\/(rule_[a-f0-9]{24})\.md$/u;

/** Whether the command runs in an AI's session: an agent's, or any provider's. */
function aiSession(environment: NodeJS.ProcessEnv): boolean {
  return (
    (environment.LERVO_AGENT_ID ?? "") !== "" ||
    PROVIDER_SESSION_VARIABLES.some(([, variable]) => (environment[variable] ?? "") !== "")
  );
}

/**
 * The reason to hold a commit that adds, changes, or deletes owner rules without the owner's
 * words, or null to let it run. A rule moved out of its folder counts as deleted.
 */
export async function heldOwnerRuleDeletion(
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!aiSession(environment)) return null;
  const inside = async (directory: string, args: string[]) =>
    (await execute("git", ["-C", directory, ...args], { env: environment })).stdout;
  const top = (await inside(workingDirectory, ["rev-parse", "--show-toplevel"])).trim();
  const git = (args: string[]) => inside(top, args);
  const staged = await git([
    "diff",
    "--cached",
    "--name-only",
    "--diff-filter=ADM",
    "--no-renames",
    "--",
    GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  ]);
  const changed = staged.split("\n").flatMap((path) => RULE_FILE.exec(path.trim())?.[1] ?? []);
  const touched = await notFromMerge(git, changed);
  if (touched.length === 0) return null;
  const paths = touched.map((ruleId) => `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${ruleId}.md`);
  return [
    `Lervo held this commit: it changes owner rule ${touched.join(", ")} without the owner's words.`,
    `An owner rule is stated with lervo knowledge instruction intake, quoting the owner, and retired with lervo knowledge instruction retire <rule-id> --provider <codex|claude> --owner-words "<the owner's sentence>".`,
    `To leave the rule as it was: git restore --staged --worktree --source=HEAD -- ${paths.join(" ")}`,
  ].join("\n");
}

/**
 * The rules among `ruleIds` whose staged bytes are not those of a commit being merged or picked:
 * concluding a merge of a branch that holds a rule Lervo applied takes that rule as it is, and is
 * no change of the session's own. A revert is no such commit, so it is held like any change.
 */
async function notFromMerge(
  git: (args: string[]) => Promise<string>,
  ruleIds: readonly string[],
): Promise<string[]> {
  if (ruleIds.length === 0) return [];
  const blob = (spec: string) =>
    git(["rev-parse", "-q", "--verify", spec]).then(
      (out) => out.trim(),
      () => "",
    );
  const sides: string[] = [];
  for (const side of ["MERGE_HEAD", "CHERRY_PICK_HEAD"])
    if ((await blob(side)) !== "") sides.push(side);
  const own: string[] = [];
  for (const ruleId of ruleIds) {
    const path = `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${ruleId}.md`;
    const staged = await blob(`:${path}`);
    let taken = false;
    for (const side of sides) if ((await blob(`${side}:${path}`)) === staged) taken = true;
    if (!taken) own.push(ruleId);
  }
  return own;
}
