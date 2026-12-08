// The keyframes the shared motion stylesheet defines once, and the stylesheets that copy one.
import { readSheet } from "./stylesheet-read.mjs";

/** The stylesheet that defines the shared keyframes (ADE motion, "Performance"). */
export const SHARED_MOTION = "packages/ui/src/motion.css";

const KEYFRAMES = /@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/gu;

/**
 * What a keyframe draws, whatever it is named and whichever number it moves: stops read as
 * percentages, every custom property a stop sets reads as one, and case and spaces go. A local
 * breath on `--dot-wave` is then the shared `lervo-breathe` on `--lervo-breath`.
 */
function drawn(body) {
  return body
    .replaceAll(/--[\w-]+(?=\s*:)/gu, "--*")
    .toLowerCase()
    .replaceAll(/\s+/gu, "")
    .replaceAll(/(^|[},])from(?=[{,])/gu, "$10%")
    .replaceAll(/(^|[},])to(?=[{,])/gu, "$1100%")
    .replaceAll(";}", "}");
}

/** The shared keyframes by what they draw. */
export function sharedKeyframes(motionCss) {
  const shared = new Map();
  for (const [, name, body] of readSheet(motionCss).source.matchAll(KEYFRAMES))
    shared.set(drawn(body), name);
  return shared;
}

/**
 * Keyframes in `file` that draw what a shared one does. A stylesheet names the shared keyframe
 * instead, so one loop has one definition (ADE motion, "Performance"): the status line's dot
 * copied the shared breath after R3 had named it once (Mira, pli_53b6240c).
 */
export function sharedKeyframeCopies(css, file, shared) {
  if (file === SHARED_MOTION) return [];
  const copies = [];
  for (const [, name, body] of readSheet(css).source.matchAll(KEYFRAMES)) {
    const original = shared.get(drawn(body));
    if (original)
      copies.push(
        `${file}: @keyframes ${name} copies the shared ${original}; name global(${original})`,
      );
  }
  return copies;
}
