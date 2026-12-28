import { spawn } from "node:child_process";

/** Past either bound the reading fails and says so, so nothing it left unread looks absent. */
const BLOB_READ_MILLISECONDS = 60_000;
const MAXIMUM_BLOB_BYTES = 512 * 1024 * 1024;

export class GitBlobsUnavailable extends Error {}

/**
 * Reads the blobs one after another and stops once `visit` answers false. Git writes them in the
 * order asked, each as a header line, its bytes, and one line break.
 */
export function visitGitBlobs(
  root: string,
  blobs: readonly string[],
  visit: (index: number, bytes: Buffer) => boolean,
): Promise<void> {
  if (blobs.length === 0) return Promise.resolve();
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", ["-C", root, "cat-file", "--batch", "--buffer"], {
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let settled = false;
    const settle = (failure?: string, cause?: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (failure === undefined) resolvePromise();
      else reject(new GitBlobsUnavailable(failure, { cause }));
    };
    const timer = setTimeout(
      () => settle("Reading the files took too long."),
      BLOB_READ_MILLISECONDS,
    );
    let index = 0;
    let read = 0;
    let parts: Buffer[] = [];
    let held = 0;
    // The bytes of the current blob and its line break, or null while its header is unread.
    let wanted: number | null = null;
    const take = (chunk: Buffer): void => {
      parts.push(chunk);
      held += chunk.length;
      while (!settled) {
        if (wanted !== null && held < wanted) return;
        const bytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
        let rest: Buffer;
        if (wanted === null) {
          const end = bytes.indexOf(0x0a);
          if (end < 0) {
            parts = [bytes];
            return;
          }
          const size = /^[a-f0-9]+ blob (\d+)$/u.exec(bytes.toString("latin1", 0, end))?.[1];
          if (size === undefined) return settle("Git did not give a file's bytes.");
          wanted = Number(size) + 1;
          rest = bytes.subarray(end + 1);
        } else {
          const more = visit(index, bytes.subarray(0, wanted - 1));
          rest = bytes.subarray(wanted);
          index += 1;
          wanted = null;
          if (!more || index === blobs.length) return settle();
        }
        parts = [rest];
        held = rest.length;
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      read += chunk.length;
      if (read > MAXIMUM_BLOB_BYTES) settle("The files are larger than one reading may be.");
      else take(chunk);
    });
    child.on("error", (error) => settle("Git is unavailable.", error));
    child.on("close", () => settle("Git ended before it gave every file."));
    child.stdin.on("error", () => undefined);
    child.stdin.end(`${blobs.join("\n")}\n`);
  });
}
