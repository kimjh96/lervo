// The custom properties the interface hands down, and the refusal of every other. WebKit keeps each
// computed style under the set of custom properties its element inherits, and it makes a new set each
// time it styles some elements that declare one. Everything inside such an element is then kept anew,
// and the WebKit of macOS 26.5.1 has no limit on what it keeps: a window's memory grew with each change of
// conversation (ADE performance, "Memory"). A property registered with `inherits: false` stays on
// its element and leaves that set alone.

import { declarations } from "./declarations.mjs";
import { readSheet } from "./stylesheet-read.mjs";

/** The properties handed down on purpose, each by an element a window or a view has only a few of. */
const HANDED_DOWN = new Map([
  ["--window-tint", "the page's own, read by the window's layers"],
  ["--overlay-origin", "where a popover, a menu, or a dock's card opens from"],
  ["--motion-rise", "the first view's still arrival"],
  ["--motion-scale", "the first view's still arrival"],
  ["--glass-corner", "a floating surface's corner, read by its glass and its cap"],
  ["--field-bleed-start", "a field's room at its card's edge"],
  ["--field-bleed-end", "a field's room at its card's edge"],
  ["--first-line", "the sidebar notice's first line"],
  ["--first-line-inset", "the sidebar notice's first line"],
]);

const PROPERTY = /@property\s+(--[\w-]+)\s*\{([^}]*)\}/gu;
/** A rule that styles only pseudo-elements hands nothing down, since they hold no elements. */
const onPseudoElement = (selector) => /::[\w-]+(?:\([^)]*\))?$/u.test(selector.trim());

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
    if (selector.split(",").every(onPseudoElement)) continue;
    for (const [name] of declarations(body))
      if (name.startsWith("--") && !own.has(name) && !HANDED_DOWN.has(name))
        violations.push(refusal(file, selector.trim().replaceAll(/\s+/gu, " "), name));
  }
  return violations;
}

/** Each custom property a component writes on its element that hands it down, unless named above. */
export function handedDownInScript(source, file, own) {
  const names = [...source.matchAll(/["'](--[\w-]+)["']\]?\s*(?::|,)/gu)].map(([, name]) => name);
  return [...new Set(names)]
    .filter((name) => !own.has(name) && !HANDED_DOWN.has(name))
    .map((name) => refusal(file, "a style", name));
}
