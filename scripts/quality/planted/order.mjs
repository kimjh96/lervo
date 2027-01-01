// The order of the trial, fixed by its seed before any mark was known.
import { createHash } from "node:crypto";

const SEED = "planted-300";
export const hash = (...parts) =>
  createHash("sha256")
    .update([SEED, ...parts].join("\0"))
    .digest("hex");
