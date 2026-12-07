// The stylesheet check for the OS settings every surface honors (ADE craft rules, 4 and 19; ADE
// motion, principle 9). The tokens own both fallbacks: reduced transparency turns every glass token
// opaque and reduced motion makes every moving duration instant, so a surface honors them by
// building its glass and its motion from those tokens alone.
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { interfaceFiles } from "./interface-sources.mjs";
import { readTokens } from "./token-file.mjs";

/** The one glass a floating surface draws. */
const GLASS = "blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate))";
/** The blur of the window behind a dialog or the image viewer, a layer with no fill of its own. */
const BACKDROP = "blur(var(--glass-backdrop-blur)) saturate(var(--glass-overlay-saturate))";
/** A glass tint is mixed only by the window tint's or a veil's strength. */
const TINT_STRENGTH = /calc\(var\(--glass-(?:tint-opacity|veil-[a-z]+)\)\s*\*\s*100%\)/u;
/** The properties a control's color change moves, which reduced motion keeps. */
const COLOR_PROPERTIES = new Set(["color", "background-color", "border-color", "opacity"]);
const DURATION = /var\(--motion-duration-([a-z-]+)\)/gu;

const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//gu, "");

/** The text between the brace that opens at `start` and the brace that closes it. */
function block(source, start) {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}" && --depth === 0) return source.slice(start + 1, index);
  }
  return source.slice(start + 1);
}

/** The bodies of the `@media` blocks whose query matches `query`, and the source without them. */
function mediaBlocks(source, query) {
  const bodies = [];
  let rest = source;
  for (;;) {
    const match = query.exec(rest);
    if (match === null) return { bodies, rest };
    const open = rest.indexOf("{", match.index);
    const body = block(rest, open);
    bodies.push(body);
    rest = rest.slice(0, match.index) + rest.slice(open + body.length + 2);
  }
}

const keyframesRemoved = (source) =>
  source.replaceAll(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gu, "");

/** `text` with what brackets, parentheses, and quotes hold blanked, so a pattern sees only the top level. */
function topLevel(text) {
  let depth = 0;
  let quote;
  let out = "";
  for (const char of text) {
    if (quote !== undefined) {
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

/** `text` split at each match of the global `separator` outside brackets, parentheses, and quotes. */
function splitOutside(text, separator) {
  const parts = [];
  let start = 0;
  for (const match of topLevel(text).matchAll(separator)) {
    parts.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  return [...parts, text.slice(start)];
}

const rules = (source) =>
  [...source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map(([, selector, body]) => ({
    selectors: splitOutside(selector, /,/gu)
      .map((part) => part.trim().replaceAll(/\s+/gu, " "))
      .filter((part) => part.length > 0),
    body,
  }));

const declarations = (body, property) =>
  [...body.matchAll(new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;}]+)`, "gmu"))].map((match) =>
    match[1].trim().replaceAll(/\s+/gu, " "),
  );

/** The fills the tokens turn opaque under reduced transparency. */
const FLOATING_FILLS = new Set([
  "var(--color-surface-floating)",
  "var(--color-surface-floating-card)",
]);

/**
 * Reduced transparency (ADE craft rules, 4): a stylesheet never handles the setting itself, every
 * backdrop blur is the overlay glass or a modal's backdrop, a blurred surface's fill is the floating
 * surface, and a glass tint is mixed only by a token's strength, so the tokens' fallback reaches
 * every glass layer. A surface never takes the backdrop's blur, whose radius averages what lies
 * behind into one flat fill, so the surface would read opaque (ADE craft rules, 1).
 */
export function transparencyViolations(css, file) {
  const violations = [];
  const source = withoutComments(css);
  if (/prefers-reduced-transparency/u.test(source))
    violations.push(
      `${file}: handles reduced transparency itself; the glass tokens turn opaque on their own`,
    );
  for (const { selectors, body } of rules(keyframesRemoved(source))) {
    const blurs = declarations(body, "backdrop-filter");
    const fills = [...declarations(body, "background"), ...declarations(body, "background-color")];
    for (const value of blurs)
      if (value !== "none" && value !== GLASS && value !== BACKDROP)
        violations.push(`${file}: ${selectors.join(", ")} blurs with something other than glass`);
    if (blurs.includes(BACKDROP) && fills.length > 0)
      violations.push(
        `${file}: ${selectors.join(", ")} puts the backdrop's blur under a surface; a surface takes the overlay glass`,
      );
    if (blurs.some((value) => value !== "none"))
      for (const fill of fills)
        // Only the floating surfaces themselves, the glass and the floating card, turn opaque; a
        // mix of them, or any other fill, stays translucent under reduced transparency. A veil
        // mixes the tint by a glass token.
        if (!FLOATING_FILLS.has(fill) && !fill.includes("--glass-tint-color"))
          violations.push(`${file}: ${selectors.join(", ")} fills glass with ${fill}`);
  }
  for (const mix of source.matchAll(/var\(--glass-tint-color\)([^,]*)/gu))
    if (!TINT_STRENGTH.test(mix[1]))
      violations.push(`${file}: mixes the glass tint by a strength that is not a glass token`);
  return violations;
}

const listItems = (value) => value.split(/,(?![^(]*\))/u).map((part) => part.trim());
const EASINGS = /^(?:ease(?:-in|-out|-in-out)?|linear|step-start|step-end|normal|allow-discrete)$/u;

/** One item of a `transition` shorthand: the property it names (`all` when it names none) and its duration. */
function shorthandItem(item) {
  const words = item.split(/\s+(?![^(]*\))/u);
  const property = words.find((word) => /^[a-z-]+$/u.test(word) && !EASINGS.test(word)) ?? "all";
  const duration = words.find((word) => /^var\(--motion-duration-|^[\d.]+m?s$/u.test(word));
  return { property, duration: duration?.match(/--motion-duration-([a-z-]+)/u)?.[1] ?? duration };
}

/**
 * The transition lists one rule sets, in declaration order, so a later longhand overrides the
 * shorthand and a later shorthand resets both. Each is undefined when the rule leaves it to others.
 */
function transitionLists(body) {
  let names;
  let durations;
  for (const [, name, value] of body.matchAll(
    /(?:^|[;{\s])(transition(?:-property|-duration)?)\s*:\s*([^;}]+)/gmu,
  )) {
    const items = listItems(value.trim().replaceAll(/\s+/gu, " "));
    if (name === "transition") {
      const parsed = items.map(shorthandItem);
      names = parsed.map((item) => item.property);
      durations = parsed.map((item) => item.duration);
    } else if (name === "transition-property") names = items;
    else durations = items.map((item) => item.match(/--motion-duration-([a-z-]+)/u)?.[1] ?? item);
  }
  return { names, durations };
}

/**
 * The compound a selector styles: its element, its classes, and its pseudo-element. An `:is()` or
 * `:where()` that holds one compound is part of it; one that holds a list or a combinator, and every
 * `:not()` and `:has()`, names nothing the element must carry.
 */
function subject(selector) {
  const last = splitOutside(selector, /\s*[>+~]\s*|\s+/gu).at(-1);
  const bare = topLevel(
    last
      .replaceAll(/:(?:not|has)\([^)]*\)/gu, "")
      .replaceAll(/:(?:is|where)\(([^)]*)\)/gu, (_, inner) =>
        /[\s,>+~]/u.test(inner) ? "" : inner,
      ),
  );
  return {
    element: bare.match(/^[a-z][\w-]*/u)?.[0],
    classes: new Set([...bare.matchAll(/\.([\w-]+)/gu)].map((match) => match[1])),
    pseudo: bare.match(/::[a-z-]+/u)?.[0],
  };
}

/**
 * Whether two selectors may style one element, so their transition lists combine in the cascade: two
 * compounds that share a class (a state rule such as `:hover`, `[data-shown]`, or a hovered ancestor,
 * or two modifiers such as `.c.x` and `.c.y`) style one element unless they name different elements.
 */
function sameElement(a, b) {
  const x = subject(a);
  const y = subject(b);
  if (x.pseudo !== y.pseudo) return false;
  if (x.element !== undefined && y.element !== undefined && x.element !== y.element) return false;
  if (x.classes.size === 0 || y.classes.size === 0)
    return x.element !== undefined && x.element === y.element;
  return [...x.classes].some((name) => y.classes.has(name));
}

/**
 * A selector's specificity as one number to compare: ids, then classes, attributes, and
 * pseudo-classes, then elements and pseudo-elements. `:where()` adds nothing, and `:not()`, `:is()`,
 * and `:has()` add what they hold. An attribute's value adds nothing, whatever it spells.
 */
function specificity(selector) {
  const plain = topLevel(
    selector.replaceAll(/:where\([^)]*\)/gu, "").replaceAll(/:(?:not|is|has)\(([^)]*)\)/gu, " $1"),
  );
  const count = (pattern) => plain.match(pattern)?.length ?? 0;
  return (
    count(/#[\w-]+/gu) * 10_000 +
    count(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/gu) * 100 +
    count(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/gu)
  );
}

/** Whether `rule`'s declarations win over `other`'s on some element both style. */
const winsSomewhere = (rule, other) =>
  rule.selectors.some((a) =>
    other.selectors.some((b) => {
      if (!sameElement(a, b)) return false;
      const [mine, theirs] = [specificity(a), specificity(b)];
      return mine > theirs || (mine === theirs && rule.order > other.order);
    }),
  );

/**
 * The properties a rule moves on the color duration. CSS pairs `transition-property` with
 * `transition-duration` by position, repeating the durations, and an element takes each list from
 * whichever rule sets it last, so a rule that sets one list combines with the other list of every
 * rule that styles the same element; a rule that sets durations where no rule names properties
 * moves `all`. A rule that sets both lists lends one only where this rule's own list wins over
 * its, because wherever that rule wins it replaces this rule's list too.
 */
function colorDurationProperties(rule, all) {
  if (rule.names === undefined && rule.durations === undefined) return [];
  const own = rule.names !== undefined ? "names" : "durations";
  const lenders = all.filter(
    (other) =>
      other !== rule &&
      (other[own] === undefined || winsSomewhere(rule, other)) &&
      rule.selectors.some((a) => other.selectors.some((b) => sameElement(a, b))),
  );
  const borrowed = (key) => lenders.map((other) => other[key]).filter((list) => list !== undefined);
  const propertyLists = rule.names !== undefined ? [rule.names] : borrowed("names");
  const durationLists = rule.durations !== undefined ? [rule.durations] : borrowed("durations");
  const moved = new Set();
  for (const properties of propertyLists.length > 0 ? propertyLists : [["all"]])
    for (const durations of durationLists)
      properties.forEach((property, index) => {
        if (durations[index % durations.length] === "color" && !COLOR_PROPERTIES.has(property))
          moved.add(property);
      });
  return [...moved];
}

/**
 * Reduced motion (ADE motion, principle 9): every duration that moves something is one the tokens
 * make instant; the color duration moves only color properties and opacity, a control's or a
 * status's; and a loop, whose duration stays, is stopped by its own selector under reduced motion.
 */
export function motionSettingViolations(css, file, instant) {
  const violations = [];
  const { bodies, rest } = mediaBlocks(
    withoutComments(css),
    /@media[^{]*prefers-reduced-motion:\s*reduce[^{]*/u,
  );
  const stopped = new Set(
    bodies.flatMap((body) =>
      rules(body)
        .filter(({ body: inner }) => /animation(?:-name)?\s*:\s*none/u.test(inner))
        .flatMap(({ selectors }) => selectors),
    ),
  );
  const all = rules(keyframesRemoved(rest)).map((rule, order) => ({
    ...rule,
    ...transitionLists(rule.body),
    order,
  }));
  for (const rule of all) {
    const { selectors, body } = rule;
    const where = `${file}: ${selectors.join(", ")}`;
    for (const name of colorDurationProperties(rule, all))
      violations.push(`${where} moves ${name} on the color duration`);
    for (const value of [
      ...declarations(body, "animation"),
      ...declarations(body, "animation-duration"),
      ...declarations(body, "transition"),
      ...declarations(body, "transition-duration"),
    ])
      for (const [, name] of value.matchAll(DURATION)) {
        if (name === "color" || instant.has(name)) continue;
        if (!/\binfinite\b/u.test(body))
          violations.push(`${where} moves over ${name}, which reduced motion keeps`);
        else if (!selectors.every((selector) => stopped.has(selector)))
          violations.push(`${where} loops on without a stop under reduced motion`);
      }
  }
  return violations;
}

/** The durations that reduced motion makes instant, from the token file. */
export function instantDurations(tokens) {
  return new Set(
    Object.entries(tokens.motion.duration)
      .filter(([, token]) => token.$extensions?.["dev.lervo.reducedMotion"] === "0ms")
      .map(([name]) => name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)),
  );
}

/** The delay each `setTimeout` call waits, as written: its last argument, parentheses balanced. */
function timerDelays(source) {
  const delays = [];
  for (const call of source.matchAll(/\bsetTimeout\(/gu)) {
    let depth = 1;
    let start = call.index + call[0].length;
    let index = start;
    for (; index < source.length && depth > 0; index += 1) {
      const character = source[index];
      if (character === "(" || character === "{" || character === "[") depth += 1;
      else if (character === ")" || character === "}" || character === "]") depth -= 1;
      else if (character === "," && depth === 1) start = index + 1;
    }
    delays.push(source.slice(start, index - 1).trim());
  }
  return delays;
}

/**
 * Reduced motion in script (ADE motion, principle 9): a timer never waits out a moving duration
 * read straight from the tokens, which reduced motion does not shorten in script, so it goes
 * through `leavingMs` or `enteringMs`; and a file that animates from script asks `reducedMotion`
 * first. On 2026-12-04 a view change held a hidden copy of the old view for 200 ms under reduced
 * motion this way.
 */
export function scriptViolations(source, file, instant) {
  const violations = [];
  const camel = [...instant].map((name) =>
    name.replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase()),
  );
  const moving = new RegExp(`^motion\\.(?:${camel.join("|")})Ms$`, "u");
  if (timerDelays(source).some((delay) => moving.test(delay)))
    violations.push(`${file}: a timer waits out a moving duration that reduced motion keeps`);
  if (/\.animate\(/u.test(source) && !/\b(?:reducedMotion|prefersReducedMotion)\(/u.test(source))
    violations.push(`${file}: animates from script without asking for reduced motion`);
  return violations;
}

/** Every violation in the interface's stylesheets and scripts. */
export async function checkSettings(root) {
  const tokens = await readTokens(root, "settings");
  const instant = instantDurations(tokens);
  const violations = [];
  for await (const path of interfaceFiles(root, /\.css$/u)) {
    const css = await readFile(path, "utf8");
    const file = relative(root, path);
    violations.push(
      ...transparencyViolations(css, file),
      ...motionSettingViolations(css, file, instant),
    );
  }
  for await (const path of interfaceFiles(root, /\.tsx?$/u))
    violations.push(
      ...scriptViolations(await readFile(path, "utf8"), relative(root, path), instant),
    );
  return violations;
}
