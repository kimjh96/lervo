// What a stylesheet's keyframes and animations do to an opacity: which keyframes fade in, which fade
// out, and which animation a rule runs. The motion rules for glass read it (ADE motion, principle 13).

/** Fades that start from nothing: the shared arrivals, and keyframes whose start sets opacity. */
const SHARED_FADE_INS = new Set(["lervo-appear", "lervo-arrive"]);

export const KEYFRAMES = /@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/gu;

/**
 * The properties that move an opacity when a keyframe sets them: opacity itself, the registered
 * numbers an opacity is made of (`parts`), and every number an opacity in `source` reads. A fade
 * made of a number fades the element as much as one made of opacity (Orin, 2026-12-07).
 */
export function opacityMovers(source, parts) {
  const movers = new Set(["opacity", ...parts]);
  for (const [, value] of source.matchAll(/(?:^|[;{\s])opacity\s*:\s*([^;{}]+)/gu))
    for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/gu)) movers.add(name);
  return movers;
}

/** A CSS percentage token: a sign, digits with or without a fraction, and an exponent. */
const PERCENT = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)%$/iu;

/**
 * The offsets of a keyframe selector list, in percent: `from` is 0 and `to` is 100, in any case,
 * and a percentage in any form CSS reads, such as `1e2%`. A stop this still cannot read is NaN, and
 * every check counts it against the keyframes; `TO` and `1e2%` once read as NaN and let a glass
 * close by its opacity (Orin, 2026-12-07).
 */
function stopOffsets(stops) {
  return stops.split(",").map((stop) => {
    const text = stop.trim().toLowerCase();
    if (text === "from") return 0;
    if (text === "to") return 100;
    const percent = PERCENT.exec(text);
    return percent === null ? Number.NaN : Number(percent[1]);
  });
}

/**
 * The offsets at which the keyframe `body` sets one of `movers`. Stops are read as numbers, so
 * `0.0%` is the start and `50%` is neither end; matching their text let both pass (Orin,
 * 2026-12-07).
 */
function moverOffsets(body, movers) {
  const offsets = [];
  for (const [, stops, declarations] of body.matchAll(/([^{}]*)\{([^{}]*)\}/gu))
    for (const [, property] of declarations.matchAll(/(--[\w-]+|[a-z-]+)\s*:/gu))
      if (movers.has(property)) {
        offsets.push(...stopOffsets(stops));
        break;
      }
  return offsets;
}

/**
 * Keyframes that fade in: the shared arrivals, and keyframes that set an opacity before their end.
 * A stop this cannot read counts as one before the end, so it fails rather than passes.
 */
export function fadeInKeyframes(source, movers) {
  const names = new Set(SHARED_FADE_INS);
  for (const [, name, body] of source.matchAll(KEYFRAMES))
    if (moverOffsets(body, movers).some((offset) => !(offset >= 100))) names.add(name);
  return names;
}

/**
 * The animation a rule's body runs: the value of its last `animation` or `animation-name`, since
 * the later declaration wins and the shorthand sets the name too, unless an earlier one is
 * `!important`. Reading the first let a later `animation-name: out` close glass by its opacity,
 * and a flattened body joins the declarations on both sides of a nested rule; a later
 * `--menu-animation: none` hid the closing that ran (Bora, pli_cb5beead).
 */
export function animationOf(body) {
  const values = [...body.matchAll(/(?<![\w-])animation(?:-name)?\s*:\s*([^;]+)/gu)].map(
    ([, value]) => value.trim(),
  );
  const important = values.filter((value) => /!\s*important$/iu.test(value));
  return (important.length > 0 ? important : values).at(-1)?.replace(/\s*!\s*important$/iu, "");
}

/**
 * Keyframes that end faded out: the shared leaving, and keyframes that set an opacity at their end.
 * A stop this cannot read counts as the end, so it fails rather than passes, as for a fade in.
 */
export function fadeOutKeyframes(source, movers) {
  const names = new Set(["lervo-leave"]);
  for (const [, name, body] of source.matchAll(KEYFRAMES))
    if (moverOffsets(body, movers).some((offset) => !(offset < 100))) names.add(name);
  return names;
}
