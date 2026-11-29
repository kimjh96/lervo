// ADR-0685: `lervo upgrade` names every live resident that keeps running another CLI version, in
// its plan and its receipt. It reports them and never restarts or stops one. The list stays out of
// the plan itself, so a resident starting or ending never changes the plan ID.
import { describeStaleCliResident } from "./cli-resident-attention.js";
import { observeCliResidents, type CliResidentObservation } from "./cli-resident-inspection.js";

export type ObserveCliResidents = () => Promise<CliResidentObservation>;

export async function withCliResidents<T extends object>(
  result: T,
  observe: ObserveCliResidents = observeCliResidents,
): Promise<T & { cliResidents: CliResidentObservation }> {
  return { ...result, cliResidents: await observe() };
}

/** The text lines for the observation; none when every recorded resident runs the installed CLI. */
export function cliResidentLines(observation: CliResidentObservation): string[] {
  if (observation.status === "unavailable")
    return ["residents: unknown; the resident records could not be read"];
  const lines = observation.stale.map(
    (resident) =>
      `resident: ${describeStaleCliResident(resident)}; restart it when you choose (lervo application attention)`,
  );
  if (observation.unknownCount > 0)
    lines.push(
      observation.installedVersion === null
        ? `residents: ${observation.unknownCount} unknown; the installed CLI version could not be read`
        : `residents: ${observation.unknownCount} unknown; their records could not be judged`,
    );
  return lines;
}

/** Appends the resident lines to a formatted plan or receipt, which ends with a newline. */
export function withCliResidentText(text: string, observation: CliResidentObservation): string {
  const lines = cliResidentLines(observation);
  return lines.length === 0 ? text : `${text}${lines.join("\n")}\n`;
}
