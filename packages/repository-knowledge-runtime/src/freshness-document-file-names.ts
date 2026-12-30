// Which of a folder's files a document names (ADR-1134).
import type { DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

/** What `git diff --name-status` tells of one changed file, or a file with no status that stands. */
export interface FreshnessChangedFile {
  status: string;
  path: string;
  renamedTo: string | null;
}

/** `text` as its words in lower case, with a space around each: "readHistory.ts" is " read history ts ". */
const spokenWords = (text: string): string =>
  ` ${text
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .join(" ")} `;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const isOneWord = (name: string) => !spokenWords(name).trim().includes(" ");
const withoutExtension = (name: string) => name.replace(/(?<=.)\..*$/u, "");

/** The files that have each name, a moved one under both of its names. */
function filesByName(
  files: readonly FreshnessChangedFile[],
  named: (path: string) => string = nameOf,
): Map<string, FreshnessChangedFile[]> {
  const holders = new Map<string, FreshnessChangedFile[]>();
  for (const file of files)
    for (const name of new Set([named(file.path), named(file.renamedTo ?? file.path)])) {
      const held = holders.get(name);
      if (held === undefined) holders.set(name, [file]);
      else held.push(file);
    }
  return holders;
}

/**
 * Whether `text` writes the name of a file at `path`, or says the two or more words of that name in
 * order ("the history reader" for `history-reader.mjs`). One word is no name.
 */
export function fileNamesIn(text: string): (path: string) => boolean {
  const words = spokenWords(text);
  const each = new Set(words.trim().split(" "));
  // Most names of a large folder have a word the text lacks, which is cheap to see.
  const says = (name: string) => {
    const spoken = spokenWords(name);
    return (
      spoken
        .trim()
        .split(" ")
        .every((word) => each.has(word)) && words.includes(spoken)
    );
  };
  return (path) => {
    const name = nameOf(path);
    return says(name) || (!isOneWord(withoutExtension(name)) && says(withoutExtension(name)));
  };
}

export interface DocumentFileNames {
  /**
   * Whether the document speaks of one of `files`: it links it, writes its name, or says the two or
   * more words of its name in order ("the history reader" for `history-reader.mjs`). One word is no
   * name. A name that several of `files` share, such as `main.tsx`, points to one of them only when
   * it is written with folders that no other has (`host/main.tsx`).
   */
  speaksOf(files: readonly FreshnessChangedFile[]): (file: FreshnessChangedFile) => boolean;
  /**
   * The names the document writes, each with every one of `files` that has it: a name it writes,
   * and one word in backticks that is the name of a file without its extension (`queue` for
   * `queue.ts`). The files the document points to by their folder come first.
   */
  named(files: readonly FreshnessChangedFile[]): Map<string, FreshnessChangedFile[]>;
}

export function documentFileNames(
  finding: DocumentFreshnessFindingV1,
  documentText: string,
): DocumentFileNames {
  const linked = new Set(finding.references.map((reference) => reference.target));
  const saysName = fileNamesIn(documentText);
  const words = spokenWords(documentText);
  const quoted = new Set([...documentText.matchAll(/`([^`\n]+)`/gu)].map(([, span]) => span!));
  const endsWith = (path: string, end: string) => `/${path}`.endsWith(`/${end}`);
  const writtenWithItsFolder = (path: string, sharing: readonly FreshnessChangedFile[]) => {
    const names = path.split("/");
    return names.slice(0, -1).some((_, start) => {
      const end = names.slice(start).join("/");
      return (
        words.includes(spokenWords(end)) &&
        sharing.filter((file) => endsWith(file.path, end) || endsWith(file.renamedTo ?? "", end))
          .length === 1
      );
    });
  };
  const speaksOf = (files: readonly FreshnessChangedFile[]) => {
    const holders = filesByName(files);
    const speaksOfPath = (path: string) => {
      if (linked.has(path)) return true;
      const sharing = holders.get(nameOf(path)) ?? [];
      return sharing.length > 1 ? writtenWithItsFolder(path, sharing) : saysName(path);
    };
    return ({ path, renamedTo }: FreshnessChangedFile) =>
      speaksOfPath(path) || (renamedTo !== null && speaksOfPath(renamedTo));
  };
  return {
    speaksOf,
    named(files) {
      const names = new Map([...filesByName(files)].filter(([name]) => saysName(name)));
      const told = new Set([...names.values()].flat());
      for (const [word, sharing] of filesByName(files, (path) => withoutExtension(nameOf(path)))) {
        const others = sharing.filter((file) => !told.has(file));
        if (quoted.has(word) && isOneWord(word) && others.length > 0) names.set(word, others);
      }
      const isMeant = speaksOf([...new Set([...names.values()].flat())]);
      return new Map(
        [...names].map(([name, sharing]) => [
          name,
          [...sharing.filter(isMeant), ...sharing.filter((file) => !isMeant(file))],
        ]),
      );
    },
  };
}
