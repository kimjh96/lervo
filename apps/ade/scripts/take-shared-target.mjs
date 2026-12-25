// Makes the shared Rust build cache the one of a worktree, before the command that `runOwning`
// (`target-lock.mjs`) runs after it: `take-shared-target.mjs <cache> <Cargo workspace>`.
import { takeOver } from "./shared-target-owner.mjs";

const [target, workspace] = process.argv.slice(2);
takeOver(target, workspace);
