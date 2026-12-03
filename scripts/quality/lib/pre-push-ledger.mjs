// The pre-push check's record of its runs (ADR-0704): one JSON line per run in the worktree's Git
// directory, which is not repository content. It keeps the newest runs only.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const PRE_PUSH_LEDGER_LIMIT = 200;

/** Appends `entry` to the ledger at `path`, keeping the newest `PRE_PUSH_LEDGER_LIMIT` lines. */
export async function recordPrePushRun(path, entry) {
  const earlier = await readFile(path, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const lines = [...earlier.split("\n").filter(Boolean), JSON.stringify(entry)];
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}`;
  await writeFile(temporary, `${lines.slice(-PRE_PUSH_LEDGER_LIMIT).join("\n")}\n`, "utf8");
  await rename(temporary, path);
}
