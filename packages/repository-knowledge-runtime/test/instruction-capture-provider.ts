// Installs the fixture Claude provider of the owner-turn capture tests.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const fixtureProvider = resolve(
  import.meta.dirname,
  "../../../scripts/distribution/fixtures/instruction-capture-claude.mjs",
);

/** The copied provider script, which the launcher starts from its own directory. */
const PROVIDER_SCRIPT = "provider.mjs";

/**
 * The provider as a script that answers `--version` itself and starts Node only for a request. The
 * product runs `--version` before every call and gives it 5 seconds, so on a busy machine a Node
 * start for each of them could end a cycle early (pli_f35f98e8).
 */
const launcher = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "claude-instruction-capture-fixture 1.0.0"
  exit 0
fi
exec /usr/bin/env node "\${0%/*}/${PROVIDER_SCRIPT}" "$@"
`;

/** Writes the provider into `directory`, beside the plan and the call log it reads and writes there. */
export async function installInstructionCaptureProvider(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  await copyFile(fixtureProvider, resolve(directory, PROVIDER_SCRIPT));
  const executable = resolve(directory, "claude");
  await writeFile(executable, launcher, { mode: 0o700 });
  return executable;
}
