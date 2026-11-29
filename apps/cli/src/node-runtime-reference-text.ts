const runtimeNamePattern = /^[a-f0-9]{16}$/u;

/**
 * The names of `root`'s children that `text` mentions as a path inside one, or as the child
 * directory itself, such as a PATH entry or an argument. A name is the whole `[\w.-]` run after
 * `root/` and must match `pattern`. ADR-0665 reuses this for host CLI install directories.
 */
export function childReferences(
  text: string,
  root: string,
  platform: NodeJS.Platform,
  pattern: RegExp,
): string[] {
  const references = new Set<string>();
  if (platform === "darwin") {
    text = text.toLowerCase();
    root = root.toLowerCase();
  }
  // Service files may quote spaces or XML-escape apostrophes in a home directory.
  const decoded = text.replaceAll("&apos;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  for (const value of [
    decoded,
    decoded.replaceAll('"', "").replaceAll("'", "").replaceAll("\\", ""),
  ]) {
    const prefix = `${root}/`;
    let start = value.indexOf(prefix);
    while (start >= 0) {
      const name = /^[\w.-]*/u.exec(value.slice(start + prefix.length))?.[0] ?? "";
      if (pattern.test(name)) references.add(name);
      start = value.indexOf(prefix, start + prefix.length);
    }
  }
  return [...references];
}

export function runtimeReferences(
  text: string,
  root: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  return childReferences(text, root, platform, runtimeNamePattern);
}
