/**
 * The reviews and comments a `gh api` call posts (ADR-0696 part 2): a POST to a pull request's
 * issue comments (`repos/{owner}/{repo}/issues/N/comments`), its reviews (`pulls/N/reviews`), or
 * its review comments and their replies (`pulls/N/comments`). `gh api` posts when it is told the
 * method, or when it sends fields or input without one. Anything else, or an option this reader
 * does not know, is not read.
 */
import type { ShellWord } from "./shell-simple-commands.js";

export interface GhApiComment {
  readonly repository: string;
  readonly number: number;
}

const VALUE_OPTIONS = new Set([
  ...["-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input"],
  ...["-q", "--jq", "-t", "--template", "--hostname", "--cache", "-p", "--preview"],
]);
const FLAG_OPTIONS = new Set(["--paginate", "--silent", "-i", "--include", "--verbose", "--slurp"]);
/** Options that send a body, which makes a call without a method a POST. */
const BODY_OPTIONS = new Set(["-f", "--raw-field", "-F", "--field", "--input"]);
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const ENDPOINT =
  /^\/?repos\/([^/]+)\/([^/]+)\/(?:issues\/(\d{1,7})\/comments|pulls\/(\d{1,7})\/(?:reviews|comments(?:\/\d+\/replies)?))$/u;

/** A `gh api` call's method, as `gh` decides it, and its operands; null at an unknown option. */
function apiCall(
  words: readonly ShellWord[],
): { method: string; operands: readonly ShellWord[] } | null {
  let method: string | null = null;
  let body = false;
  const operands: ShellWord[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (!word.text.startsWith("-") || word.text === "-") {
      operands.push(word);
      continue;
    }
    const equals = word.text.indexOf("=");
    const name = equals === -1 ? word.text : word.text.slice(0, equals);
    if (VALUE_OPTIONS.has(name)) {
      const value =
        equals === -1 ? words[(at += 1)] : { text: word.text.slice(equals + 1), dynamic: false };
      if (value === undefined) return null;
      if (name === "-X" || name === "--method") {
        if (value.dynamic) return null;
        method = value.text.toUpperCase();
      }
      if (BODY_OPTIONS.has(name)) body = true;
    } else if (!FLAG_OPTIONS.has(name) || equals !== -1) return null;
  }
  return { method: method ?? (body ? "POST" : "GET"), operands };
}

/** Whether a `gh api` call, from the words after `api`, only reads: a GET with no body. */
export function ghApiReadsOnly(words: readonly ShellWord[]): boolean {
  return apiCall(words)?.method === "GET";
}

/**
 * The comment a `gh api` call posts, from the words after `api`, or null. `{owner}` and `{repo}`
 * are the checkout's repository, as `gh` fills them.
 */
export function ghApiComment(
  words: readonly ShellWord[],
  checkout: string | null,
): GhApiComment | null {
  const call = apiCall(words);
  if (call === null || call.method !== "POST") return null;
  const endpoint = call.operands.length === 1 ? call.operands[0]! : null;
  if (endpoint === null || endpoint.dynamic) return null;
  const match = ENDPOINT.exec(endpoint.text);
  if (match === null) return null;
  const owner = match[1] === "{owner}" ? checkout?.split("/")[0] : match[1];
  const repo = match[2] === "{repo}" ? checkout?.split("/")[1] : match[2];
  const repository = `${owner}/${repo}`;
  if (owner === undefined || repo === undefined || !REPOSITORY.test(repository)) return null;
  return { repository, number: Number(match[3] ?? match[4]) };
}
