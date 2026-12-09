// A stylesheet as the ADE's stylesheet checks read it (ADE motion, "Verification"): its rules as CSS
// resolves them, in one text that a check can match by pattern. Matching the written text let a
// nested `&[data-closing]`, a property after a nested rule, `[data-closing="x"]`, and
// `@keyframes "d"` close a glass by its opacity unseen (Orin, pli_cb33fefb), as matching only the
// lowercase form once let `@KEYFRAMES` do (Orin, 2026-12-07).
import postcss from "postcss";

/** A name character an escape may stand for; others stay escaped, so no escape closes a block. */
const NAME_CHARACTER = /^[\w-]$/u;

/** `text` with each escape that stands for a name character written as that character. */
function unescaped(text) {
  return text.replaceAll(/\\(?:([\da-f]{1,6})[ \t\n]?|([^\n\da-f]))/giu, (escape, hex, plain) => {
    const character = plain ?? String.fromCodePoint(Number.parseInt(hex, 16));
    return NAME_CHARACTER.test(character) ? character : escape;
  });
}

/**
 * `text` without its comments, which CSS reads as nothing; a quote or an escape keeps what it holds.
 * PostCSS leaves a comment in a selector where dropping it would join two tokens, so
 * `[data-closing/**\/]` read as no closing mark (Orin, pli_cb33fefb).
 */
const uncommented = (text) =>
  text.replaceAll(
    /(\\[^])|("(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*')|\/\*[^]*?\*\//gu,
    (_, escape, quoted) => escape ?? quoted ?? "",
  );

/** A selector without comments and with an attribute's spaces gone, so `[ data-closing = "x" ]` reads as written tight. */
const tight = (selector) =>
  unescaped(uncommented(selector)).replaceAll(
    /\[\s*([^\]]*?)\s*\]/gu,
    (_, inner) => `[${inner.replace(/\s*([~|^$*]?=)\s*/u, "$1")}]`,
  );

/**
 * The selectors of a rule nested in rules with `parents`: `&` stands for each parent, and a
 * selector without one is a descendant of each, as CSS nesting reads them.
 */
const resolve = (parents, own) =>
  parents === null
    ? own.map(tight)
    : own.flatMap((child) =>
        parents.map((parent) =>
          child.includes("&") ? tight(child).replaceAll("&", parent) : `${parent} ${tight(child)}`,
        ),
      );

/** Keyframes hold stops, not rules nested in a selector. */
const KEYFRAMES = /keyframes$/iu;

/** A character a value may hold that would open or close a block, or end a declaration, as an escape. */
const SEPARATOR_ESCAPE = { "{": "\\7b ", "}": "\\7d ", ";": "\\3b " };

/**
 * A declaration as one line, its escapes read. postcss keeps a custom property's balanced braces,
 * semicolons included, as its value, so a value's braces and a custom property's semicolons are
 * written as escapes: no check reads them as a rule's body or a declaration's end (pli_de1dcdb3).
 */
const declaration = (node) => {
  const property = unescaped(node.prop);
  const separators = property.startsWith("--") ? /[{};]/gu : /[{}]/gu;
  const value = unescaped(node.value).replaceAll(
    separators,
    (separator) => SEPARATOR_ESCAPE[separator],
  );
  return `${property}: ${value}${node.important ? " !important" : ""};`;
};

/** An at-rule as one line, its body flat; a keyframe name written as a string reads as a name. */
function atRule(node, selectors) {
  const name = unescaped(node.name);
  const keyframes = KEYFRAMES.test(name);
  const raw = unescaped(node.params);
  const params = keyframes ? raw.replace(/^(["'])(.*)\1$/u, "$2") : raw;
  if (node.nodes === undefined) return `@${name} ${params};`;
  return `@${name} ${params} { ${flat(node.nodes, keyframes ? null : selectors).join(" ")} }`;
}

/**
 * `nodes` written flat: the declarations of a rule in one block under its full selectors, whether
 * written before or after a nested rule, then every rule and at-rule inside it on its own.
 */
function flat(nodes, selectors) {
  const own = [];
  const inner = [];
  for (const node of nodes) {
    if (node.type === "decl") own.push(declaration(node));
    else if (node.type === "rule")
      inner.push(...flat(node.nodes, resolve(selectors, node.selectors)));
    else if (node.type === "atrule") inner.push(atRule(node, selectors));
  }
  if (own.length === 0) return inner;
  const body = own.join(" ");
  return [selectors === null ? body : `${selectors.join(", ")} { ${body} }`, ...inner];
}

const VENDOR = String.raw`(?:-(?:webkit|moz|ms|o)-)?`;
const AT_NAME = new RegExp(String.raw`@${VENDOR}([a-z][\w-]*)`, "giu");
const PROPERTY = new RegExp(String.raw`([{;]\s*)${VENDOR}([a-z][\w-]*)(?=\s*:)`, "giu");
const FUNCTION = /(?<![\w-])([a-z][\w-]*)\(/giu;

/**
 * A stylesheet as every check reads it, with the reasons it could not read it (`unread`): a check
 * that cannot read a stylesheet names it rather than passing what it skipped.
 *
 * Its rules stand flat, as `flat` writes them, without comments, and every value as written. The
 * names CSS reads in any case are then written in one: at-rule, property, and function names are
 * lowercase and lose a vendor prefix, so `@-webkit-keyframes`, `OPACITY`, and `BLUR(` are what they
 * draw; custom properties, classes, and keyframe names keep their case, which CSS reads.
 */
export function readSheet(css) {
  let root;
  try {
    root = postcss.parse(css);
  } catch (error) {
    return { source: "", unread: [error.reason ?? String(error)] };
  }
  const source = flat(root.nodes, null)
    .join("\n")
    .replaceAll(AT_NAME, (_, name) => `@${name.toLowerCase()}`)
    .replaceAll(PROPERTY, (_, before, name) => `${before}${name.toLowerCase()}`)
    .replaceAll(FUNCTION, (_, name) => `${name.toLowerCase()}(`);
  return { source, unread: [] };
}
