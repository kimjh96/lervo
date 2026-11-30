/** How an owner rule or a learned skill reads in the store, from its own Markdown. */

function bodyLines(content: string): string[] {
  const lines = content.split("\n");
  if (lines[0] !== "---") return lines;
  const end = lines.indexOf("---", 1);
  return end < 0 ? lines : lines.slice(end + 1);
}

function frontmatter(content: string): Map<string, string> {
  const lines = content.split("\n");
  const fields = new Map<string, string>();
  if (lines[0] !== "---") return fields;
  for (const line of lines.slice(1)) {
    if (line === "---") break;
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/u.exec(line);
    if (match !== null && match[2]!.trim() !== "")
      fields.set(match[1]!, match[2]!.trim().replace(/^["']|["']$/gu, ""));
  }
  return fields;
}

/** A rule's title is its first `# ` heading after any frontmatter; `null` when it has none. */
export function knowledgeRuleTitle(content: string): string | null {
  const heading = bodyLines(content).find((line) => line.startsWith("# "));
  return heading === undefined ? null : heading.slice(2).trim() || null;
}

/** A skill's index entry: its frontmatter `name` and `description`, as Agent Skills define them. */
export function knowledgeSkillSummary(
  content: string,
): { name: string; description: string } | null {
  const fields = frontmatter(content);
  const name = fields.get("name");
  const description = fields.get("description");
  return name === undefined || description === undefined ? null : { name, description };
}
