// The custom properties the interface hands down, and the refusal of every other. WebKit keeps each
// computed style under the set of custom properties its element inherits, and it makes a new set each
// time it styles some elements that declare one. Everything inside such an element is then kept anew,
// and the WebKit of macOS 26.5.1 has no limit on what it keeps: a window's memory grew with each change of
// conversation (ADE performance, "Memory"). A property registered with `inherits: false` stays on
// its element and leaves that set alone.
//
// Not seen: a property a component names through a constant, writes with `setAttribute("style", …)`,
// gives to `setProperty` in backticks, or casts to more than one word, as in
// `["--x" as keyof CSSProperties]`; one whose value is an empty block; and a name with letters other
// than English ones. A list that only reads such names is refused like one that writes them.

import { declarations } from "./declarations.mjs";
import { splitOutside } from "./selectors.mjs";
import { readSheet } from "./stylesheet-read.mjs";

/** The properties handed down on purpose, each by an element a window or a view has only a few of. */
const HANDED_DOWN = new Map([
  ["--window-tint", "the page's own, read by the window's layers"],
  ["--overlay-origin", "where a popover, a menu, or a dock's card opens from"],
  ["--motion-rise", "a view's still arrival"],
  ["--motion-scale", "the first view's and a docked card's still arrival"],
  ["--glass-corner", "a floating surface's corner, read by its glass and its cap"],
  ["--field-bleed-start", "a field's room at its card's edge"],
  ["--field-bleed-end", "a field's room at its card's edge"],
  ["--first-line", "the sidebar notice's first line"],
  ["--first-line-inset", "the sidebar notice's first line"],
]);

const PROPERTY = /@property\s+(--[\w-]+)\s*\{([^}]*)\}/gu;
/**
 * A custom property's name as a component writes it: in quotes as a key or an argument, or in
 * backticks as a computed key. Prose in a comment puts a command's option in backticks too.
 */
const WRITTEN =
  /["'](--[\w-]+)["'](?:\s+as\s+\w+)?\]?\s*(?::|,)|\[`(--[\w-]+)`(?:\s+as\s+\w+)?\]\s*:/gu;
/**
 * A rule that styles only pseudo-elements hands nothing down, since they hold no elements. A state
 * may follow the pseudo-element, and `:before` and `:after` are its old spellings.
 */
const onPseudoElement = (selector) =>
  /(?:::[\w-]+(?:\([^)]*\))?|:(?:before|after))(?::[\w-]+)*$/u.test(selector);

/** The custom properties that `sheets` register as staying on their own element. */
export function ownProperties(sheets) {
  const own = new Set();
  for (const sheet of sheets)
    for (const [, name, body] of readSheet(sheet).source.matchAll(PROPERTY))
      if (declarations(body).some(([key, value]) => key === "inherits" && value === "false"))
        own.add(name);
  return own;
}

const refusal = (file, where, name) =>
  `${file}: ${where} hands ${name} down to all it holds; register it with inherits: false and declare it on the part that reads it`;

/** Each custom property a stylesheet declares on an element that hands it down, unless named above. */
export function handedDownViolations(css, file, own) {
  const { source: read, unread } = readSheet(css);
  const violations = unread.map((reason) => `${file}: could not be read: ${reason}`);
  const source = read.replaceAll(PROPERTY, "");
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    if (splitOutside(selector, /,/u).every(onPseudoElement)) continue;
    for (const [name] of declarations(body))
      if (name.startsWith("--") && !own.has(name) && !HANDED_DOWN.has(name))
        violations.push(refusal(file, selector.trim().replaceAll(/\s+/gu, " "), name));
  }
  return violations;
}

/** Each custom property a component writes on its element that hands it down, unless named above. */
export function handedDownInScript(source, file, own) {
  const names = [...source.matchAll(WRITTEN)].map(([, quoted, computed]) => quoted ?? computed);
  return [...new Set(names)]
    .filter((name) => !own.has(name) && !HANDED_DOWN.has(name))
    .map((name) => refusal(file, "a style", name));
}
