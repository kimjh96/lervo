// An owner rule leaves force only by the owner's words (`lervo knowledge instruction retire`).
// Deleting its generated file and committing does the same without them, so the commit gate holds
// an AI session's commit that deletes one. Lervo's own commits carry its `@lervo.invalid` identity;
// a person committing in a plain terminal acts as the owner. Both run as before.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "@lervo/repository-knowledge";

import { PROVIDER_SESSION_VARIABLES } from "./terminal-open-turns.js";

const execute = promisify(execFile);
const RULE_FILE = /^docs\/instructions\/generated\/(rule_[a-f0-9]{24})\.md$/u;
const LERVO_IDENTITY = /@lervo\.invalid>/u;

/** Whether the command runs in an AI's session: an agent's, or any provider's. */
function aiSession(environment: NodeJS.ProcessEnv): boolean {
  return (
    (environment.LERVO_AGENT_ID ?? "") !== "" ||
    PROVIDER_SESSION_VARIABLES.some(([, variable]) => (environment[variable] ?? "") !== "")
  );
}

/**
 * The reason to hold a commit that deletes owner rules without the owner's words, or null to let
 * it run. A rule moved out of its folder counts as deleted.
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
    "--diff-filter=D",
    "--no-renames",
    "--",
    GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  ]);
  const deleted = staged.split("\n").flatMap((path) => RULE_FILE.exec(path.trim())?.[1] ?? []);
  if (deleted.length === 0) return null;
  if (LERVO_IDENTITY.test(await git(["var", "GIT_COMMITTER_IDENT"]).catch(() => ""))) return null;
  const paths = deleted.map((ruleId) => `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${ruleId}.md`);
  return [
    `Lervo held this commit: it deletes owner rule ${deleted.join(", ")} without the owner's words.`,
    `An owner rule is retired only by the owner's words: lervo knowledge instruction retire <rule-id> --provider <codex|claude> --owner-words "<the owner's sentence>".`,
    `To keep the rule, restore it: git restore --staged --worktree ${paths.join(" ")}`,
  ].join("\n");
}
