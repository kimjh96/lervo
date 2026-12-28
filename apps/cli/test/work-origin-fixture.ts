import { runWorkCommand } from "../src/work-command.js";
import { io } from "./agent-session-fixture.js";

/** Where a project keeps the owner's messages, one file for each. */
export const KEPT_MESSAGES = ".lervo/state/knowledge/instruction-capture/owner-turns";

/** The `none` a refusal gives beside the owner's messages near the work (ADR-1057). */
export const noneShown = (refusal: string): string | undefined =>
  /--from (none:[0-9a-f]{8}) /u.exec(refusal)?.[1];

/**
 * The arguments of a `lervo work` call in tests that are about something other than where work
 * comes from: new work names no message, as ADR-0993 requires, unless the call names its origin.
 * The same call without `--from` gives nothing and shows the `none` that is taken (ADR-1057).
 */
export async function withOrigin(
  args: readonly string[],
  root: string,
  environment: NodeJS.ProcessEnv,
): Promise<string[]> {
  const makes = args[0] === "assign" && args.includes("--title");
  if (!makes || args.includes("--from")) return [...args];
  const asked = io(root);
  await runWorkCommand([...args, "--json"], asked.value, environment);
  return [...args, "--from", noneShown(asked.stdout.join("")) ?? "none"];
}
