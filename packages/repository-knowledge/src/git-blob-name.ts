import { createHash } from "node:crypto";

/** The object formats a Git repository can use. */
export type GitObjectFormat = "sha1" | "sha256";

/** The name Git gives a blob of these bytes in the object format `format`. */
export function gitBlobName(bytes: Uint8Array, format: GitObjectFormat): string {
  return createHash(format).update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

/** The names Git gives a blob of these bytes, in either object format. */
export function gitBlobNames(bytes: Uint8Array): string[] {
  return [gitBlobName(bytes, "sha1"), gitBlobName(bytes, "sha256")];
}
