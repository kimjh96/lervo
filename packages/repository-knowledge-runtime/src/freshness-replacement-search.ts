// Where a deleted connected path's role may have moved: tracked definitions of the symbols the
// document attached to it, and tracked files with the same basename (ADR-0463).
import { freshnessGitOrEmpty } from "./freshness-git-evidence.js";

export const FRESHNESS_MAXIMUM_REPLACEMENTS = 8;

const definitionPattern = (symbol: string) =>
  new RegExp(
    `\\b(?:class|def|function|interface|type|const|let|var|struct|enum|trait|fn)\\s+${symbol.replace(/[$.]/gu, "\\$&")}\\b`,
    "u",
  );

/** Definitions of `symbols` at HEAD in files `isEvidence` admits, as `line: text`, in symbol order. */
export async function freshnessSymbolReplacements(
  root: string,
  symbols: readonly string[],
  isEvidence: (path: string) => boolean,
): Promise<Array<{ path: string; line: string }>> {
  const hits: Array<{ path: string; line: string }> = [];
  for (const symbol of symbols) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(symbol)) continue;
    const output = await freshnessGitOrEmpty(root, [
      // Git would print a path outside ASCII quoted, as a name no file has.
      ...["-c", "core.quotePath=false"],
      "grep",
      "-n",
      "-I",
      "-w",
      "-F",
      "-e",
      symbol,
      "HEAD",
      "--",
    ]);
    const definition = definitionPattern(symbol);
    for (const raw of output.split("\n")) {
      const match = /^HEAD:([^:]+):(\d+):(.*)$/u.exec(raw);
      if (match === null || !definition.test(match[3]!) || !isEvidence(match[1]!)) continue;
      hits.push({ path: match[1]!, line: `${match[2]}: ${match[3]!.trim()}` });
      if (hits.length >= FRESHNESS_MAXIMUM_REPLACEMENTS) return hits;
    }
  }
  return hits;
}

/** Tracked files other than `path` that share its basename and that `isEvidence` admits. */
export async function freshnessBasenameReplacements(
  root: string,
  path: string,
  isEvidence: (path: string) => boolean,
): Promise<string[]> {
  const name = path.split("/").at(-1)!;
  if (!/\.[A-Za-z0-9]{1,10}$/u.test(name)) return [];
  const output = await freshnessGitOrEmpty(root, ["ls-files", "-z", "--", `*/${name}`, name]);
  return output
    .split("\0")
    .filter((candidate) => candidate !== "" && candidate !== path && isEvidence(candidate))
    .slice(0, FRESHNESS_MAXIMUM_REPLACEMENTS);
}
