/**
 * The arguments of a `lervo work` call in tests that are about something other than what it says
 * beside its change: a result or a fix with a commit says `--learned none`, as ADR-0726 requires, and
 * a change that may call another agent says a message, unless the call says these itself.
 */
export function withLearned(args: readonly string[]): string[] {
  const [action] = args;
  const says = (...options: string[]) => options.some((option) => args.includes(option));
  const due =
    says("--commit") &&
    ((action === "done" && !says("--approve", "--problem")) || action === "return");
  const silent =
    ["assign", "done", "drop", "return"].includes(action ?? "") &&
    !says("--message", "--problem", "--answer", "--reason");
  return [
    ...args,
    ...(due && !says("--learned") ? ["--learned", "none"] : []),
    ...(silent ? ["--message", "What this change is about."] : []),
  ];
}
