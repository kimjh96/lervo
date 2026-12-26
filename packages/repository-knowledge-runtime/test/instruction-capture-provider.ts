// Installs the fixture Claude provider of the owner-turn capture tests.
import { copyFile, mkdir, symlink } from "node:fs/promises";
import { resolve } from "node:path";

const fixtureProvider = resolve(
  import.meta.dirname,
  "../../../scripts/distribution/fixtures/instruction-capture-claude.mjs",
);

/**
 * One tracked file for every test. The product runs `--version` before each call and gives it
 * 5 seconds. macOS checks a file the first time it runs, one file after another, so on a busy
 * machine a new launcher per test could wait longer than that and end a cycle early
 * (pli_f35f98e8).
 */
const launcher = resolve(import.meta.dirname, "instruction-capture-claude.sh");

/** Links the provider into `directory`, beside the plan and the call log it reads and writes there. */
export async function installInstructionCaptureProvider(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const executable = resolve(directory, "claude");
  // The launcher starts the script that has its own name and this extension.
  await copyFile(fixtureProvider, `${executable}.mjs`);
  await symlink(launcher, executable);
  return executable;
}
