// Where literal texts occur in the files of one commit, for the texts a scope's proposal expects in
// governed work (rule lifecycle, "Deriving scope").
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { KnowledgeRuleScopeTextMatch } from "@lervo/repository-knowledge";

const run = promisify(execFile);
const OUTPUT_BYTES = 64 * 1024 * 1024;
/** `git grep` ends with this code when nothing matched, which is an answer and not a failure. */
const NOTHING_MATCHED = 1;
/** `<commit>:<path>\0<count>\n`, where a path may hold a line break. */
const COUNTED_FILE = /([^\0]+)\0(\d+)\n/gu;

/** Finds each text in the files; a search that fails rejects, never reads as nothing found. */
export type KnowledgeRuleScopeTextSearch = (
  texts: readonly string[],
) => Promise<KnowledgeRuleScopeTextMatch[]>;

async function search(
  root: string,
  commit: string,
  text: string,
): Promise<KnowledgeRuleScopeTextMatch[]> {
  let output: string;
  try {
    ({ stdout: output } = await run(
      "git",
      // `--no-color`: a user whose Git colors all output would get color codes in the names.
      ["-C", root, "grep", "--no-color", "-F", "-I", "-c", "-z", "--full-name", "-e", text, commit],
      { encoding: "utf8", maxBuffer: OUTPUT_BYTES },
    ));
  } catch (error) {
    if ((error as { code?: unknown }).code === NOTHING_MATCHED) return [];
    throw error;
  }
  const matches = [...output.matchAll(COUNTED_FILE)];
  const read = matches.reduce((total, [entry]) => total + entry.length, 0);
  if (read !== output.length || matches.some(([entry]) => !entry.startsWith(`${commit}:`)))
    throw new Error("Git printed a search result Lervo cannot read.");
  return matches.map(([, name = "", lines]) => ({
    text,
    path: name.slice(commit.length + 1),
    lines: Number(lines),
  }));
}

/**
 * The search over one commit's files. A text is searched once per commit: a proposal whose check
 * keeps being deferred asks again each cycle. Texts are searched one after another, so background
 * work takes one Git process at a time.
 */
export function knowledgeRuleScopeTextSearchAt(
  root: string,
  commit: string,
): KnowledgeRuleScopeTextSearch {
  const known = new Map<string, KnowledgeRuleScopeTextMatch[]>();
  return async (texts) => {
    const matches: KnowledgeRuleScopeTextMatch[] = [];
    for (const text of texts) {
      const found = known.get(text) ?? (await search(root, commit, text));
      known.set(text, found);
      matches.push(...found);
    }
    return matches;
  };
}
