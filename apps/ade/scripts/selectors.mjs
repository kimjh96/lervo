// Reading CSS selector text for the ADE's stylesheet checks (check-pressed, check-settings,
// check-motion): seeing only its top level, splitting a selector list or a selector only outside
// brackets, parentheses, and quotes, naming its simple selectors and the classes of its subject, and
// weighing it as the cascade does.

/**
 * `text` with what brackets, parentheses, and quotes hold blanked, so a pattern sees only the top
 * level. A backslash escapes the character after it, as in `"\""` or `.a\:b`, so that character
 * opens or closes nothing.
 */
export function topLevel(text) {
  let depth = 0;
  let quote;
  let escaped = false;
  let out = "";
  for (const char of text) {
    if (escaped || char === "\\") {
      escaped = !escaped;
      out += quote !== undefined || depth > 0 ? "_" : char;
    } else if (quote !== undefined) {
      if (char === quote) quote = undefined;
      out += quote === undefined ? char : "_";
    } else if (char === '"' || char === "'") {
      quote = char;
      out += char;
    } else {
      if (char === ")" || char === "]") depth -= 1;
      out += depth > 0 ? "_" : char;
      if (char === "(" || char === "[") depth += 1;
    }
  }
  return out;
}

/**
 * `text` split where `separator` matches a character outside brackets, parentheses, and quotes,
 * so `:not(:disabled, [aria-pressed="true"])` stays whole. A backslash escapes the character after
 * it, so `content: "\""` ends where its own quote does.
 */
export function splitOutside(text, separator) {
  const parts = [""];
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (const character of text) {
    if (escaped || character === "\\") escaped = !escaped;
    else if (quote !== null) {
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'") quote = character;
    else if (character === "(" || character === "[") depth += 1;
    else if (character === ")" || character === "]") depth -= 1;
    else if (depth === 0 && separator.test(character)) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += character;
  }
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** The simple selectors of a compound, as `.button`, `[data-x="a"]`, `:not(:disabled)`, or `select`. */
const SIMPLE =
  /\.[\w-]+|#[\w-]+|\[(?:[^\]"']|"[^"]*"|'[^']*')*\]|::?[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?|[a-z][\w-]*|\*/gu;

/** Every simple selector of a selector, across its compounds. */
export const simplesOf = (selector) =>
  splitOutside(selector, /[\s>+~]/u).flatMap((compound) => compound.match(SIMPLE) ?? []);

/** The selectors inside a functional pseudo-class, as the two inside `:not(:disabled, .a)`. */
export const argumentsOf = (simple) =>
  splitOutside(simple.slice(simple.indexOf("(") + 1, -1), /,/u);

/** The last compound of a selector, the element it styles: `.a[data-x="y z"]` in `.menu > .a[data-x="y z"]`. */
export const subjectOf = (selector) => splitOutside(selector, /[\s>+~]/u).at(-1) ?? "";

/** A pseudo-class that matches what any of its selectors matches, so their subjects are its own. */
const MATCHES_ANY = /^:(?:-(?:webkit|moz)-)?(?:is|where|matches|any)\(/iu;

/** The classes a compound names, with the subjects' classes of an `:is()` or `:where()` in it. */
export function classesOf(compound) {
  return (compound.match(SIMPLE) ?? []).flatMap((simple) => {
    if (simple.startsWith(".")) return [simple.slice(1)];
    if (MATCHES_ANY.test(simple))
      return argumentsOf(simple).flatMap((argument) => classesOf(subjectOf(argument)));
    return [];
  });
}

const ZERO = [0, 0, 0];
/** How far `a` outranks `b` in the cascade: positive, zero, or negative. */
export const outranks = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const larger = (a, b) => (outranks(a, b) >= 0 ? a : b);

/** One simple selector's weight: `:where()` weighs nothing, and `:not()`, `:is()`, and `:has()` weigh their heaviest argument. */
function weightOf(simple) {
  if (simple.startsWith("#")) return [1, 0, 0];
  if (simple.startsWith("::")) return [0, 0, 1];
  if (simple.startsWith(":where(")) return ZERO;
  if (/^:(?:not|is|has)\(/u.test(simple))
    return argumentsOf(simple).map(specificity).reduce(larger, ZERO);
  if (/^[.[:]/u.test(simple)) return [0, 1, 0];
  return simple === "*" ? ZERO : [0, 0, 1];
}

/** A selector's specificity, as `[ids, classes, types]`. */
export function specificity(selector) {
  return simplesOf(selector)
    .map(weightOf)
    .reduce((sum, weight) => sum.map((count, index) => count + weight[index]), ZERO);
}
