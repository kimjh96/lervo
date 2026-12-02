// Reading a file of sent work (ADR-0698). Wrong content and a failed read are kept apart: only a
// file whose content is wrong is ever set aside. A read that failed may work the next time.
import { lstat, readFile } from "node:fs/promises";

export type SendFileRead =
  | { readonly status: "absent" }
  /** It was read, and it is no such file: not regular, too large, or not JSON. */
  | { readonly status: "wrong" }
  | { readonly status: "read"; readonly value: unknown };

/** Reads a JSON file. Any failure but a missing file rejects, and says nothing of its content. */
export async function readSendFile(path: string, maximumBytes: number): Promise<SendFileRead> {
  let content: string;
  try {
    const status = await lstat(path);
    if (!status.isFile() || status.size > maximumBytes) return { status: "wrong" };
    content = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent" };
    throw error;
  }
  try {
    return { status: "read", value: JSON.parse(content) as unknown };
  } catch {
    return { status: "wrong" };
  }
}
