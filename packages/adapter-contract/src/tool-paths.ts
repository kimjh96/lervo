// The path a tool call's own path field names, for a rule that keeps agents out of a directory
// (ADR-0808): read from the structured field, never from command text.
import { isAbsolute, resolve } from "node:path";

/** The absolute path `value` names, written absolute or from `~`, else null. */
export function namedPath(value: string, home: string): string | null {
  const expanded = /^~(?=\/|$)/u.test(value) ? `${home}${value.slice(1)}` : value;
  return isAbsolute(expanded) ? resolve(expanded) : null;
}
