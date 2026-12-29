// Compares two texts of a JSON list whose entries each name one path, such as the idle timer
// allowlist. It imports nothing, so a CI job that installs no dependency can compare a list too.

/** The entries under `field` grouped by their path, or null when the text is no such list. */
function parsed(text, field) {
  try {
    const list = JSON.parse(text);
    if (!Array.isArray(list?.[field])) return null;
    const byPath = new Map();
    for (const entry of list[field]) {
      if (typeof entry?.path !== "string" || entry.path === "") return null;
      byPath.set(entry.path, [...(byPath.get(entry.path) ?? []), JSON.stringify(entry)]);
    }
    return { byPath, rest: JSON.stringify({ ...list, [field]: null }) };
  } catch {
    return null;
  }
}

/**
 * The paths whose entries under `field` differ between two texts of a list. Null when the
 * difference can reach other paths: a field beside `field` changed, an entry names no path, or
 * either text is not such a list.
 */
export function changedEntryPaths(before, after, field) {
  const [old, now] = [parsed(before, field), parsed(after, field)];
  if (old === null || now === null || old.rest !== now.rest) return null;
  return [...new Set([...old.byPath.keys(), ...now.byPath.keys()])].filter(
    (path) => old.byPath.get(path)?.join("\n") !== now.byPath.get(path)?.join("\n"),
  );
}
