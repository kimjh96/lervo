/**
 * The arguments of a `lervo work` call in tests that are about something other than lessons: a
 * result or a fix with a commit says `--learned none`, as ADR-0726 requires, unless the call says
 * what was learned itself.
 */
export function withLearned(args: readonly string[]): string[] {
  const [action] = args;
  const verdict = args.includes("--approve") || args.includes("--problem");
  const due = args.includes("--commit") && ((action === "done" && !verdict) || action === "return");
  return due && !args.includes("--learned") ? [...args, "--learned", "none"] : [...args];
}
