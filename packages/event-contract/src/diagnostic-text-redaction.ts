import { isSensitivePayloadKey } from "./redaction.js";

/** The default bound for a diagnostic digest kept in local logs and receipts. */
export const MAXIMUM_DIAGNOSTIC_TEXT_LENGTH = 512;

const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu;
const URL_USER_INFO = /\b([a-z][a-z0-9+.-]{1,31}:\/\/)[^\s/@]+@/giu;
const AUTHORIZATION_SCHEME = /\b(bearer|basic|token)(\s+)[A-Za-z0-9._~+/=-]{8,}/giu;
/** A name and what sets it apart from its value; the name may stand in quotes, also escaped ones. */
const KEY = /\b([A-Za-z][A-Za-z0-9_.-]{1,63})(?:\\?["'])?\s*(?:=>|:=|[=:]{1,3})\s*/gu;
/** The same where a value is expected, behind what may open that value. */
const KEY_AS_VALUE = new RegExp(`[\\\\"'{[(]*${KEY.source}`, "uy");
/**
 * The value after a name: a quoted one to its closing quote and what is joined to it, or to the end
 * of its line when the text was cut before that quote, and any other to the next space or separator.
 */
const VALUE =
  /(?:\\"[^\n]*?(?:\\"|(?=\n)|$)|"(?:\\.|[^"\\\n])*(?:"|(?=\n)|\\?$)|'(?:\\.|[^'\\\n])*(?:'|(?=\n)|\\?$))[^\s,;&)\]}]*|[^\s,;&]+/uy;
const KNOWN_TOKEN =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/gu;
const OPAQUE_RUN = /[A-Za-z0-9+/_-]{40,}={0,2}/gu;
/**
 * One word of a path or a name: letters in one case, with a capital only where a word starts, and at
 * most two digits after it; or a short number. Generated secrets mix digits and cases inside a word.
 */
const WORD = /^(?:[A-Z]?[a-z]+(?:[A-Z][a-z]+)*\d{0,2}|[A-Z]+|\d{1,8})$/u;
const LONGEST_WORD = 32;
/** Every path and name has one; groups of digits or of capitals, as a recovery key has, do not. */
const LOWER_CASE_WORD = /[a-z]{3}/u;
const GIT_OBJECT_OR_DIGEST = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
/** Diagnostic text must not carry terminal controls. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/gu;

/** Whether a long run is words joined by `/`, `_`, or `-`, as a repository path or a rule's name is. */
function madeOfWords(run: string): boolean {
  return (
    LOWER_CASE_WORD.test(run) &&
    run
      .split(/[/_-]/u)
      .every((part) => part === "" || (part.length <= LONGEST_WORD && WORD.test(part)))
  );
}

/** Where the text that `pattern`, a sticky one, matches at `start` ends; `start` when it does not. */
function endAt(pattern: RegExp, text: string, start: number): number {
  pattern.lastIndex = start;
  return pattern.test(text) ? pattern.lastIndex : start;
}

/**
 * Where the value that starts at `start` ends. A sensitive name in its place, as in
 * `secrets: token: …`, takes its own value along; any other word there is the value itself, also
 * one that ends in `=` as padded base64 does.
 */
function valueEnd(text: string, start: number): number {
  const value = new RegExp(VALUE);
  const keyAsValue = new RegExp(KEY_AS_VALUE);
  let last = start;
  keyAsValue.lastIndex = start;
  for (let inner = keyAsValue.exec(text); inner !== null; inner = keyAsValue.exec(text)) {
    if (!isSensitivePayloadKey(inner[1]!)) break;
    last = keyAsValue.lastIndex;
  }
  return Math.max(endAt(value, text, start), endAt(value, text, last));
}

/**
 * Redacts the value of every sensitive name. The text after any other name is read for names again,
 * so `Error: password=…` and `{"stderr": "token: …"}` do not hide one behind the first.
 */
function redactNamedValues(text: string): string {
  const key = new RegExp(KEY);
  let redacted = "";
  let kept = 0;
  for (let match = key.exec(text); match !== null; match = key.exec(text)) {
    if (!isSensitivePayloadKey(match[1]!)) continue;
    const end = valueEnd(text, key.lastIndex);
    if (end === key.lastIndex) continue;
    redacted += `${text.slice(kept, key.lastIndex)}[redacted]`;
    kept = end;
    key.lastIndex = end;
  }
  return redacted + text.slice(kept);
}

/**
 * Redacts credential-shaped substrings from bounded diagnostic text such as Git or SSH stderr.
 * The result is one line of at most `maximumLength` characters. It is meant for local logs and
 * receipts only; canonical events never carry diagnostic text.
 */
export function redactDiagnosticText(
  value: string,
  maximumLength = MAXIMUM_DIAGNOSTIC_TEXT_LENGTH,
): string {
  if (!Number.isSafeInteger(maximumLength) || maximumLength < 16) {
    throw new RangeError("The diagnostic text bound must be an integer of at least 16.");
  }
  const redacted = redactNamedValues(
    value
      .replace(PRIVATE_KEY_BLOCK, "[redacted:private_key]")
      .replace(URL_USER_INFO, "$1[redacted]@")
      .replace(AUTHORIZATION_SCHEME, "$1$2[redacted]"),
  )
    .replace(KNOWN_TOKEN, "[redacted:token]")
    .replace(OPAQUE_RUN, (match) =>
      GIT_OBJECT_OR_DIGEST.test(match) || madeOfWords(match) ? match : "[redacted:opaque]",
    )
    .replace(CONTROL, " ")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" | ");
  return redacted.length <= maximumLength ? redacted : `${redacted.slice(0, maximumLength - 1)}…`;
}
