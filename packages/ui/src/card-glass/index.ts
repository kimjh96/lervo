/**
 * The one material of a floating card, which `FloatingCard` and a floating `InputCard` wear. The
 * element that wears `card` carries `data-glass="card"`: its glass is a layer under what it holds
 * and not its own box, so its motion moves the two apart (`lervo-card-open`, `lervo-card-glass-open`).
 */
export { default as cardGlassStyles } from "./card-glass.module.css";
