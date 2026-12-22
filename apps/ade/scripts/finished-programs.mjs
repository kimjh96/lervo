// Where Cargo puts the ADE's finished programs. What it needed to build them goes to the one build
// cache every worktree shares (`.cargo/config.toml`; ADE performance, "Build cache"), so this
// directory is the worktree's own and holds only what its own source built.
import { join } from "node:path";

/** The directory of `release/Lervo` and the other finished programs of this worktree. */
export const programsDirectory =
  process.env.CARGO_TARGET_DIR || join(import.meta.dirname, "..", "target");
