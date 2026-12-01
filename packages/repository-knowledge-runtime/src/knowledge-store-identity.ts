// The identity key of one store history (events.md "Imported Git history"): imported commits keep
// an HMAC of the author email under this key, never the email or name. The key is created once per
// history, kept beside the store with owner-only permissions, and never written to an event.
import { createHmac, randomBytes } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectory } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";

const KEY = /^[a-f0-9]{64}$/u;

export interface KnowledgeStoreIdentityKey {
  /** Names the key in history entries, so hashes are compared only under the same key. */
  keyId: string;
  /** Names this store's history, as `knowledge.store.merged` lists histories. */
  historyId: string;
  hash(email: string): string;
}

function identityKey(secret: string): KnowledgeStoreIdentityKey {
  const digest = sha256(`lervo.knowledge-store.identity-key:${secret}`);
  return {
    keyId: `kid_${digest.slice("sha256:".length, "sha256:".length + 24)}`,
    historyId: digest,
    hash: (email) =>
      `hmac-sha256:${createHmac("sha256", Buffer.from(secret, "hex"))
        .update(email.trim().toLowerCase())
        .digest("hex")}`,
  };
}

/** The project's history key on this host, created on first use. */
export async function knowledgeStoreIdentityKey(
  projectId: string,
  home?: string,
): Promise<KnowledgeStoreIdentityKey> {
  const directory = knowledgeStoreDirectory(projectId, home);
  const path = join(directory, "identity-key");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    // `wx` creates the key only when no other process has; a concurrent creator's key wins.
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(`${randomBytes(32).toString("hex")}\n`);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const secret = (await readFile(path, "utf8")).trim();
  if (!KEY.test(secret)) throw new Error("The knowledge store identity key is malformed.");
  return identityKey(secret);
}
