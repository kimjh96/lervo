// ADR-0995: where the numbered documents of the last checked commit are kept: in the Git directory
// all worktrees of the repository share, so a new worktree need not list the whole tree again.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { DecisionNamesFile } from "@lervo/repository-knowledge-runtime";

import { gitDirectory, markerGone } from "./git-directory-markers.js";

const NAMES_FILE = "lervo/decision-names.json";

async function namesPath(checkout: string): Promise<string> {
  const own = await gitDirectory(checkout);
  if (own === null) throw new Error("The checkout has no Git directory.");
  // A linked worktree's Git directory names the shared one in this file.
  const shared = await readFile(resolve(own, "commondir"), "utf8").catch(markerGone);
  return resolve(own, shared?.trim() ?? ".", NAMES_FILE);
}

export function decisionNamesFile(checkout: string): DecisionNamesFile {
  return {
    read: async () => readFile(await namesPath(checkout), "utf8").catch(markerGone),
    async write(text) {
      const path = await namesPath(checkout);
      await mkdir(dirname(path), { recursive: true });
      const draft = `${path}.${process.pid}.${randomBytes(8).toString("hex")}`;
      try {
        await writeFile(draft, text, { mode: 0o600 });
        await rename(draft, path);
      } catch (error) {
        await rm(draft, { force: true });
        throw error;
      }
    },
  };
}
