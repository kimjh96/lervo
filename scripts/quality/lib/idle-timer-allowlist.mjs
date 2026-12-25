// The idle timer allowlist's file and what a change to it names. It imports nothing, so a CI job
// that installs no dependency can read the allowlist too.

export const IDLE_TIMER_ALLOWLIST = "scripts/quality/idle-timer-allowlist.json";

/** The entries of an allowlist text grouped by their path, or null when the text is no allowlist. */
function parsed(text) {
  try {
    const allowlist = JSON.parse(text);
    if (!Array.isArray(allowlist?.entries)) return null;
    const byPath = new Map();
    for (const entry of allowlist.entries) {
      if (typeof entry?.path !== "string" || entry.path === "") return null;
      byPath.set(entry.path, [...(byPath.get(entry.path) ?? []), JSON.stringify(entry)]);
    }
    return { byPath, rest: JSON.stringify({ ...allowlist, entries: null }) };
  } catch {
    return null;
  }
}

/**
 * The source paths whose entries differ between two allowlist texts. Null when the difference can
 * reach other paths: a field beside `entries` changed, such as the folders in `scope`, an entry
 * names no path, or either text is not an allowlist.
 */
export function changedIdleTimerPaths(before, after) {
  const [old, now] = [parsed(before), parsed(after)];
  if (old === null || now === null || old.rest !== now.rest) return null;
  return [...new Set([...old.byPath.keys(), ...now.byPath.keys()])].filter(
    (path) => old.byPath.get(path)?.join("\n") !== now.byPath.get(path)?.join("\n"),
  );
}
