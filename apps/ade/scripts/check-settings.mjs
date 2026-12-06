// The stylesheet check for the OS settings every surface honors (ADE craft rules, 4 and 19; ADE
// motion, principle 9). The tokens own both fallbacks: reduced transparency turns every glass token
// opaque and reduced motion makes every moving duration instant, so a surface honors them by
// building its glass and its motion from those tokens alone.
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

import { readTokens } from "./token-file.mjs";

/** The one glass a floating surface draws. */
const GLASS = "blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate))";
/** The blur of the window behind a dialog or the image viewer, a layer with no fill of its own. */
const BACKDROP = "blur(var(--glass-backdrop-blur)) saturate(var(--glass-overlay-saturate))";
/** A glass tint is mixed only by the window tint's or a veil's strength. */
const TINT_STRENGTH = /calc\(var\(--glass-(?:tint-opacity|veil-[a-z]+)\)\s*\*\s*100%\)/u;
/** The properties a control's color change moves, which reduced motion keeps. */
const CONTROL_COLORS = new Set(["color", "background-color", "border-color", "opacity"]);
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

const rules = (source) =>
  [...source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map(([, selector, body]) => ({
    selectors: selector
      .split(",")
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

/**
 * Reduced motion (ADE motion, principle 9): every duration that moves something is one the tokens
 * make instant; the control color duration moves only a control's colors; and a loop, whose
 * duration stays, is stopped by its own selector under reduced motion.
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
  for (const { selectors, body } of rules(keyframesRemoved(rest))) {
    const where = `${file}: ${selectors.join(", ")}`;
    for (const value of declarations(body, "transition"))
      for (const part of value.split(/,(?![^(]*\))/u)) {
        const name = part.trim().split(/\s+/u)[0];
        if (part.includes("--motion-duration-color") && !CONTROL_COLORS.has(name))
          violations.push(`${where} moves ${name} on the control color duration`);
      }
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

async function* files(directory, extension) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") yield* files(path, extension);
    } else if (extension.test(entry.name)) yield path;
  }
}

/** Every violation in the interface's stylesheets and scripts. */
export async function checkSettings(root) {
  const tokens = await readTokens(root, "settings");
  const instant = instantDurations(tokens);
  const violations = [];
  for await (const path of files(join(root, "src"), /\.css$/u)) {
    const css = await readFile(path, "utf8");
    const file = relative(root, path);
    violations.push(
      ...transparencyViolations(css, file),
      ...motionSettingViolations(css, file, instant),
    );
  }
  for await (const path of files(join(root, "src"), /\.tsx?$/u))
    violations.push(
      ...scriptViolations(await readFile(path, "utf8"), relative(root, path), instant),
    );
  return violations;
}
