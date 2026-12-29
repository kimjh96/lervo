/** Root entrypoints whose user-owned prose is checked for references (ADR-0464). */
const referenceCheckedEntrypoints = new Set(["README.md", "AGENTS.md", "CLAUDE.md"]);

export function referenceCheckedEntrypoint(path: string): boolean {
  return referenceCheckedEntrypoints.has(path);
}

const managedBegin = /^<!-- lervo:begin block=([a-z][a-z0-9_-]{0,99}) schema=\d+ -->$/u;

/**
 * Blanks every Lervo-managed block of any schema version, keeping line numbers. Lervo owns that
 * text, so its references are verified by the owning projection instead of entrypoint lint.
 */
export function userOwnedProse(content: string): string {
  let open: string | null = null;
  return content
    .split("\n")
    .map((line) => {
      const text = line.replace(/\r$/u, "");
      if (open === null) {
        open = managedBegin.exec(text)?.[1] ?? null;
        return open === null ? line : "";
      }
      if (text === `<!-- lervo:end block=${open} -->`) open = null;
      return "";
    })
    .join("\n");
}
