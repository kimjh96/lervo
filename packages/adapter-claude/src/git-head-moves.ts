// Where a `git switch` or `git checkout` moves `HEAD` (Lervo ADE coordination, "Branch claims"):
// read from the words alone, so a push later in the same command is judged from where it runs.
// Whether a checkout's word is a branch, a commit, or a path is Git's to say, in the CLI.
import type { HostedHeadDestination } from "@lervo/adapter-contract";

/** Options that create or reset the branch their value names. */
const CREATES = new Set(["--create", "--force-create", "--orphan"]);
const CREATES_SHORT = { checkout: "bB", switch: "cC" } as const;
/** Options that restore paths and move nothing. */
const RESTORES_PATHS = new Set(["--patch", "--pathspec-from-file"]);

/** `@{-2}` and further back: the branch or commit of a switch before the last one. */
const EARLIER_SWITCH = /^@\{-\d+\}$/u;

/** Whether the shell would expand `word` before Git sees it. */
export const expands = (word: string) => /[$`]/u.test(word) || word.startsWith("~");

interface SwitchWords {
  /** The branch a creating option names; undefined without one. */
  created: string | undefined;
  detach: boolean;
  track: boolean;
  /** Whether the words restore paths, so `HEAD` stays. */
  paths: boolean;
  operands: string[];
}

function switchWords(
  subcommand: "switch" | "checkout",
  arguments_: readonly string[],
): SwitchWords {
  const read: SwitchWords = {
    created: undefined,
    detach: false,
    track: false,
    paths: false,
    operands: [],
  };
  for (let at = 0; at < arguments_.length; at += 1) {
    const word = arguments_[at]!;
    if (word === "--") {
      read.paths ||= at + 1 < arguments_.length;
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      read.operands.push(word);
      continue;
    }
    if (word.startsWith("--")) {
      const equals = word.indexOf("=");
      const name = equals === -1 ? word : word.slice(0, equals);
      if (CREATES.has(name))
        read.created = equals === -1 ? arguments_[(at += 1)] : word.slice(equals + 1);
      else if (name === "--detach") read.detach = true;
      else if (name === "--track") read.track = true;
      else if (RESTORES_PATHS.has(name)) read.paths = true;
      else if (word === "--conflict") at += 1;
      continue;
    }
    // Short options cluster; a creating one takes the rest of the word or the next as its value.
    for (let letter = 1; letter < word.length; letter += 1) {
      const option = word[letter]!;
      if (CREATES_SHORT[subcommand].includes(option)) {
        read.created = word.slice(letter + 1) || arguments_[(at += 1)];
        break;
      }
      if (option === "d") read.detach = true;
      else if (option === "t") read.track = true;
      else if (option === "p") read.paths = true;
    }
  }
  return read;
}

const readable = (word: string) => (expands(word) ? null : word);

/**
 * Where the subcommand's words move `HEAD`, or null when they move nothing: no operand, paths to
 * restore, or another subcommand.
 */
export function headDestination(
  subcommand: string,
  arguments_: readonly string[],
): HostedHeadDestination | null {
  if (subcommand !== "switch" && subcommand !== "checkout") return null;
  const { created, detach, track, paths, operands } = switchWords(subcommand, arguments_);
  const [operand] = operands;
  if (created !== undefined)
    return expands(created)
      ? { kind: "unread" }
      : { kind: "branch", name: created, start: readable(operand ?? "HEAD") };
  if (paths || operands.length > 1) return null;
  if (detach) return { kind: "detached", start: readable(operand ?? "HEAD") };
  if (operand === undefined) return null;
  if (expands(operand)) return { kind: "unread" };
  if (operand === "-" || operand === "@{-1}") return { kind: "previous" };
  // An older switch's branch depends on the switches before it, which the words do not tell.
  if (EARLIER_SWITCH.test(operand)) return { kind: "unread" };
  if (track) {
    // `--track origin/x` creates `x`: the start point's name after its remote.
    const name = operand.replace(/^(?:refs\/)?remotes\//u, "").replace(/^[^/]*\//u, "");
    return { kind: "branch", name, start: operand };
  }
  return subcommand === "switch"
    ? { kind: "branch", name: operand, start: operand }
    : { kind: "start", start: operand };
}
