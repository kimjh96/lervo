// The self-contained terminal hook Lervo generated before ADR-0539: the whole program in the
// tracked runtime file, with a manifest that names its hash and size.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  canonicalJson,
  inspectTerminalIntegration,
  sha256,
  TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES,
  TERMINAL_HOOK_RUNTIME_PATH,
} from "@lervo/repository-knowledge";

/** Puts the old hook where a checkout keeps its runtime, as a valid artifact of its generation. */
export async function writeSelfContainedHook(checkoutRoot: string): Promise<string> {
  const content = `#!/usr/bin/env node\nprocess.stdout.write("{}\\n");\n//${"x".repeat(TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES)}\n`;
  const { runtime: tracked } = await inspectTerminalIntegration(checkoutRoot);
  const manifestPath = resolve(checkoutRoot, tracked.manifestPath);
  const { contractId } = JSON.parse(await readFile(manifestPath, "utf8")) as {
    contractId: string;
  };
  const runtime = resolve(checkoutRoot, TERMINAL_HOOK_RUNTIME_PATH);
  await mkdir(dirname(runtime), { recursive: true });
  await writeFile(runtime, content);
  await writeFile(
    manifestPath,
    `${canonicalJson({
      schemaVersion: 1,
      kind: "lervo_terminal_hook_runtime",
      contractId,
      runtimePath: TERMINAL_HOOK_RUNTIME_PATH,
      contentHash: sha256(content),
      byteCount: Buffer.byteLength(content),
    })}\n`,
  );
  return content;
}
