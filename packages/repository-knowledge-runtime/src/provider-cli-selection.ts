import { resolve } from "node:path";
import { readPrivateJsonFile, writeChangedPrivateJsonFile } from "./private-state-file.js";
import type { ProviderCliIdentity } from "./provider-cli-identity.js";

const FILE = ".lervo/state/knowledge/provider-cli-selection.json";
/**
 * Records the provider a background call runs on. Its readers ask which one it is, never when it was
 * chosen, so the file changes only when the provider does: calls come many times a minute, and each
 * written file wakes the host's file event service.
 */
export async function recordWorkerProviderSelection(
  root: string,
  identity: ProviderCliIdentity,
): Promise<void> {
  await writeChangedPrivateJsonFile(resolve(root, FILE), {
    provider: identity.provider,
    version: identity.version,
    executableHash: identity.executableHash,
  });
}
export async function readWorkerProviderSelection(
  root: string,
): Promise<{ provider: "codex" | "claude"; version: string } | null> {
  const file = await readPrivateJsonFile(resolve(root, FILE), 1024);
  if (file.status !== "read") return null;
  const value = file.value as { provider?: unknown; version?: unknown } | null;
  return value !== null &&
    (value.provider === "codex" || value.provider === "claude") &&
    typeof value.version === "string" &&
    /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]{1,40})?$/u.test(value.version)
    ? { provider: value.provider, version: value.version }
    : null;
}
