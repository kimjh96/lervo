// The surface check (ADE craft rules, 1 and 2): every surface that floats over the window comes
// from the shared components in `src/ui`, and no surface on the window glass is a drawn box.
//
// A floating surface built in a feature's own stylesheet drifted from the rule as each was built:
// two working-line lists went opaque, and three popovers each carried their own placement and
// dismissal (surface audit, pli_e4f080ee). So only the shared components may hold a floating
// material, stand fixed over the window, or lift an element into the body; a feature composes them.
// A line drawn all around a surface reads as a box, where the window's surfaces part by fill and
// light (owner, 2026-12-06), so no surface draws one.
import { access, readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

/** The shared components' directory: the only one that may build a floating surface. */
export const SHARED = "src/ui/";

/**
 * The stylesheets outside the shared components that stand fixed over the window by design, each
 * with why: the launch view covers the window before the app mounts (ADE design system, "Layers").
 */
const FIXED = new Set(["src/app/launch.css"]);

/** A floating surface's material: its fill, its blur, or a floating layer's shadow. */
const FLOATING_MATERIAL =
  /--color-surface-floating(?:-card)?\b|backdrop-filter\s*:\s*(?!none)|--shadow-(?:menu|window|floating-card)\b/u;

/** A border on every side in a color that shows: `0`, `none`, and `transparent` draw nothing. */
const BOX =
  /(?:^|;)\s*border\s*:(?![^;]*\btransparent\b)\s*(?!0\b|none\b)[^;]*\b(?:solid|dashed|dotted|double)\b/u;

const rules = (css) =>
  [...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map(
    ([, selector, body]) => ({ selector: selector.trim().replaceAll(/\s+/gu, " "), body }),
  );

const shared = (file) => file.startsWith(SHARED);

/** The violations in one stylesheet. */
export function stylesheetViolations(css, file) {
  const violations = [];
  for (const { selector, body } of rules(css)) {
    if (!shared(file) && FLOATING_MATERIAL.test(body))
      violations.push(
        `${file}: ${selector} builds a floating surface outside ${SHARED}; compose a shared component`,
      );
    if (!shared(file) && !FIXED.has(file) && /position\s*:\s*fixed/u.test(body))
      violations.push(
        `${file}: ${selector} stands over the window outside ${SHARED}; compose a shared component`,
      );
    if (BOX.test(body))
      violations.push(
        `${file}: ${selector} draws a box; part it from the window by fill and light (ADE craft rules, 2)`,
      );
  }
  return violations;
}

/** The violations in one script: a portal into the body is a floating surface's own. */
export function scriptViolations(source, file) {
  return !shared(file) && /\bcreatePortal\s*\(/u.test(source)
    ? [`${file}: lifts an element into the body outside ${SHARED}; compose a shared component`]
    : [];
}

async function* files(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") yield* files(path);
    } else yield path;
  }
}

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Every violation in the interface's sources. */
export async function checkSurfaces(root) {
  const violations = [];
  // A path that names nothing would let every file pass, as when the design system moves.
  for (const named of [SHARED, ...FIXED])
    if (!(await exists(join(root, named))))
      violations.push(`${named}: named by the surface check but missing; move the check with it`);
  for await (const path of files(join(root, "src"))) {
    const file = relative(root, path);
    if (file.endsWith(".css"))
      violations.push(...stylesheetViolations(await readFile(path, "utf8"), file));
    else if (/\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file))
      violations.push(...scriptViolations(await readFile(path, "utf8"), file));
  }
  return violations;
}
