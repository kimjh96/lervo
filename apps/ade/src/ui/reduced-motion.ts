import { motion } from "../design/generated/motion";

/** Whether the OS asks for reduced motion (ADE motion, principle 9). */
export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * How long content that leaves stays in its place: the leave duration, or nothing under reduced
 * motion, where changes happen at once instead of holding a hidden place for the fade that does
 * not run (ADE motion, principle 9).
 */
export function leavingMs(): number {
  return reducedMotion() ? 0 : motion.leaveMs;
}
