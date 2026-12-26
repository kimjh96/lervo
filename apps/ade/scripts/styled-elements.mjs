// The elements a selector styles, for the checks that ask what one element is given: each part's
// subject with its classes, its attributes, and its pseudo-element.

/** A selector list's parts, split on the commas that no parentheses hold, at any depth. */
function outerParts(selector) {
  const parts = [""];
  let depth = 0;
  for (const character of selector) {
    if (character === "(") depth += 1;
    if (character === ")") depth = Math.max(0, depth - 1);
    if (character === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += character;
  }
  return parts;
}

/**
 * A selector with what its pseudo-classes hold left out, at any depth, innermost first:
 * `.menu:where(:focus, :not(.x))` reads `.menu:where`, so a focus they hold is never read as the
 * surface's own.
 */
function emptied(part) {
  let flat = part;
  for (let previous = ""; previous !== flat;) {
    previous = flat;
    flat = flat.replaceAll(/\([^()]*\)/gu, "");
  }
  return flat;
}

/**
 * The element each part of a selector styles, read from its last compound with what its pseudo-
 * classes hold left out: its classes and its attributes, each with its value or `null`. `.menu[data-open]`, `.menu:hover`, and `.menu::before`
 * style the menu; `.menu .row` styles the row.
 */
export function subjects(selector) {
  return outerParts(selector).map((part) => {
    const flat = emptied(part);
    const last =
      flat
        .trim()
        .split(/\s*[\s>+~]\s*/u)
        .at(-1) ?? "";
    const classes = [...last.matchAll(/\.([\w-]+)/gu)].map(([, name]) => name);
    const attributes = new Map(
      [...last.matchAll(/\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/gu)].map(([, name, value]) => [
        name,
        value ?? null,
      ]),
    );
    return { part: part.trim(), last, classes, attributes };
  });
}
