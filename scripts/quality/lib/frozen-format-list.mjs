// The frozen-list block of `.prettierignore`, read from its text (migration.md "Prettier"). It
// imports nothing, so a CI job that installs no dependency can read the list too.

export const PRETTIER_IGNORE = ".prettierignore";
/** The line that opens the Lervo-managed block the knowledge store cleanup writes. */
export const FROZEN_LIST_BEGIN = "# lervo:begin knowledge-format-frozen schema=2";
// Schema 2 may record a path's content hash on the comment line above it; schema 1 records none.
const frozenBegins = [FROZEN_LIST_BEGIN, "# lervo:begin knowledge-format-frozen schema=1"];
const frozenEnd = "# lervo:end knowledge-format-frozen";
const frozenHash = /^# (sha256:[a-f0-9]{64})$/u;
/**
 * An ignore line that names one path from the root, not a pattern that can match others. A pattern
 * character after a backslash stands for itself, as in the `\[lang\]` of a route's path.
 */
const literalLine = /^\/(?:[^*?[\]!\\]|\\.)*(?:[^*?[\]!\\/\s]|\\.)$/u;

function blockOf(text) {
  const lines = text.split("\n");
  const begin = lines.findIndex((line) => frozenBegins.includes(line));
  const end = lines.indexOf(frozenEnd);
  return begin < 0 || end < begin ? null : { lines, begin, end };
}

/** The block's ignore lines as written, each with the hash above it or null; null without a block. */
function frozenLinesIn(text) {
  const block = blockOf(text);
  if (block === null) return null;
  const listed = [];
  let hash = null;
  for (const line of block.lines.slice(block.begin + 1, block.end)) {
    const recorded = frozenHash.exec(line);
    if (recorded !== null) hash = recorded[1];
    else if (line !== "" && !line.startsWith("#")) {
      listed.push({ line, contentHash: hash });
      hash = null;
    } else hash = null;
  }
  return listed;
}

const pathOf = (line) => line.replace(/^\//u, "").replace(/\\(.)/gu, "$1");

/**
 * The entries a `.prettierignore` text's frozen-list block lists, `{ path, contentHash }` with the
 * schema 2 hash above the path or null, or null when it has no block.
 */
export function frozenFormatEntriesIn(text) {
  return (
    frozenLinesIn(text)?.map(({ line, contentHash }) => ({ path: pathOf(line), contentHash })) ??
    null
  );
}

/** The paths a `.prettierignore` text's frozen-list block lists, or null when it has none. */
export function frozenFormatPathsIn(text) {
  return frozenFormatEntriesIn(text)?.map((entry) => entry.path) ?? null;
}

/**
 * A `.prettierignore` text without its frozen-list entries, so two versions that differ only in
 * the list compare equal: shrinking the list changes the format of the paths it releases only.
 */
export function formatIgnoreOutsideFrozenList(text) {
  const block = blockOf(text);
  if (block === null) return text;
  return [...block.lines.slice(0, block.begin), ...block.lines.slice(block.end)].join("\n");
}

/**
 * The paths whose frozen-list entry differs between two `.prettierignore` texts: added, removed, or
 * with another hash. Null when the difference can reach other paths: a line outside the block
 * changed, or a changed entry is a pattern rather than one path.
 */
export function changedFrozenPaths(before, after) {
  if (formatIgnoreOutsideFrozenList(before) !== formatIgnoreOutsideFrozenList(after)) return null;
  const keysOf = (text) =>
    new Map(
      (frozenLinesIn(text) ?? []).map((entry) => [`${entry.contentHash} ${entry.line}`, entry]),
    );
  const [old, now] = [keysOf(before), keysOf(after)];
  const changed = [
    ...[...old].filter(([key]) => !now.has(key)),
    ...[...now].filter(([key]) => !old.has(key)),
  ].map(([, { line }]) => line);
  if (!changed.every((line) => literalLine.test(line))) return null;
  return [...new Set(changed.map(pathOf))];
}
