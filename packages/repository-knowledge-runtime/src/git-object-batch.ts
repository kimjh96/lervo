import { execFile } from "@lervo/bounded-process";

import { GitReadError } from "./git-read-error.js";

const MAXIMUM_BUFFER = 256 * 1024 * 1024;

/**
 * Reads the blobs `names` name through one `git cat-file --batch`, by the name asked for. A name Git
 * has no blob for is omitted; a Git that could not run throws, so absent and unread stay apart.
 */
export async function readGitObjects(
  root: string,
  names: readonly string[],
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const requested = names.filter((name) => !name.includes("\n"));
  if (requested.length === 0) return files;
  const output = await new Promise<Buffer>((resolveRead, reject) => {
    // Git that exits before reading every lookup leaves the batch output short, so a failed write
    // fails the read. Git's own failure, such as a timeout, still reports as itself.
    let inputError: Error | null = null;
    const child = execFile(
      "git",
      ["-C", root, "cat-file", "--batch"],
      { encoding: "buffer", maxBuffer: MAXIMUM_BUFFER, timeout: 120_000 },
      (error, stdout) => {
        if (error !== null) reject(new GitReadError("git_objects_unread", "git cat-file", error));
        else if (inputError !== null) reject(inputError);
        else resolveRead(stdout);
      },
    );
    child.stdin?.on("error", (error) => {
      inputError = error;
    });
    child.stdin?.end(requested.map((name) => `${name}\n`).join(""));
  });
  let offset = 0;
  for (const name of requested) {
    const end = output.indexOf(0x0a, offset);
    if (end < 0) break;
    const header = output.subarray(offset, end).toString("utf8").split(" ");
    offset = end + 1;
    if (header.length !== 3) continue;
    const size = Number(header[2]);
    if (header[1] === "blob") files.set(name, output.subarray(offset, offset + size).toString());
    offset += size + 1;
  }
  return files;
}
