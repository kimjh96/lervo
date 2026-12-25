/**
 * The one material of a floating surface, by its kind: `card`, `pill`, `menu`, or `window`. The
 * element that wears a class names the same kind in `data-glass`. Its glass is a layer under what it
 * holds and not its own box, so its motion moves the parts apart: `lervo-lift-*` the element,
 * `lervo-glass-*` the glass, and `lervo-cap-*` the cap over it.
 */
export { default as glassStyles } from "./glass.module.css";
