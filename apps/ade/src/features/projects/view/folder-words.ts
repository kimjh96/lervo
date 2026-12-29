/** A path as the window shows it: under the home folder, it starts with `~`. */
export function shortPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/u, "~");
}

/** A folder's own name, as the location shows it, such as `Lervo` for `~/Lervo`. */
export function folderOf(path: string): string {
  return path.replace(/\/+$/u, "").split("/").at(-1) ?? path;
}
