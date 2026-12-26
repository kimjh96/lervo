/**
 * The arguments of a `lervo work` call in tests that are about something other than where work
 * comes from: new work says `--from none`, as ADR-0993 requires, unless the call names its origin.
 */
export function withOrigin(args: readonly string[]): string[] {
  const makes = args[0] === "assign" && args.includes("--title");
  return makes && !args.includes("--from") ? [...args, "--from", "none"] : [...args];
}
