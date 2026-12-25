// The function length baseline's file and what a change to it names. It imports nothing, so a CI job
// that installs no dependency can read the baseline too.

export const FUNCTION_LENGTH_BASELINE = "scripts/quality/function-length-baseline.json";

function parsed(text) {
  try {
    const baseline = JSON.parse(text);
    const functions = baseline?.functions;
    if (typeof functions !== "object" || functions === null || Array.isArray(functions))
      return null;
    return { functions, rest: JSON.stringify({ ...baseline, functions: null }) };
  } catch {
    return null;
  }
}

/**
 * The source paths whose function entries, keyed `path:Owner.name`, differ between two baseline
 * texts. Null when the difference can reach other paths: a field beside `functions` changed, a key
 * names no path, or either text is not a baseline.
 */
export function changedFunctionLengthPaths(before, after) {
  const [old, now] = [parsed(before), parsed(after)];
  if (old === null || now === null || old.rest !== now.rest) return null;
  const paths = new Set();
  for (const key of new Set([...Object.keys(old.functions), ...Object.keys(now.functions)])) {
    if (old.functions[key] === now.functions[key]) continue;
    const end = key.indexOf(":");
    if (end <= 0) return null;
    paths.add(key.slice(0, end));
  }
  return [...paths];
}
