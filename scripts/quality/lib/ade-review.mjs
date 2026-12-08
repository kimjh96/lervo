/**
 * The form of a pull request's answers to the ADE review checklist
 * (docs/specifications/execution/product-surfaces/ade-review-checklist.md). The checklist document
 * is the one source of the items; the template copies them and this module reads them from it. It
 * judges only the form of each answer; whether the evidence is true is the review's to judge.
 */

export const checklistPath =
  "docs/specifications/execution/product-surfaces/ade-review-checklist.md";
export const sectionHeading = "ADE review";

const itemRow = /^\| (A\d+) +\| ([^|]+?) +\|/gmu;
const itemLine = /^- \[([ xX])\] (A\d+)\b/u;
const answerMarker = /\b(Evidence|N\/A|Blocked):[ \t]*([^\n]*(?:\n(?!- \[)[^\n]*)*)/u;
const planItem = /\bpli_[0-9a-f]{8,}\b/u;
// Items an interface change can never skip: `pnpm ade:check` runs on every one (checklist, A13).
const alwaysApplies = new Set(["A13"]);

/** The checklist's items, in order, from the rows of its table. */
export function checklistItems(markdown) {
  return [...markdown.matchAll(itemRow)].map((match) => ({ id: match[1], title: match[2] }));
}

/**
 * Whether a changed path is part of the ADE's interface, which the checklist covers: the app's
 * source, its design system packages (ADR-0742), and their catalog (ADR-0760), but not their
 * tests.
 */
export function isInterfacePath(path) {
  return (
    /^(?:apps\/ade\/src|packages\/(?:ui|design-tokens|catalog))\//u.test(path) &&
    !/^packages\/[^/]+\/test\//u.test(path) &&
    !/\.test\.tsx?$/u.test(path)
  );
}

// Comments and fenced code blocks hold no answer: a section pasted as code does not count.
function withoutComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gmu, "");
}

/** The text under the section's heading, up to the next second-level heading. */
export function reviewSection(body) {
  const text = withoutComments(body.replace(/\r\n?/gu, "\n"));
  const heading = new RegExp(`^## ${sectionHeading}[ \\t]*$`, "mu").exec(text);
  if (heading === null) return null;
  const rest = text.slice(heading.index + heading[0].length);
  const next = /^## /mu.exec(rest);
  return next === null ? rest : rest.slice(0, next.index);
}

function answeredItems(section) {
  const items = [];
  for (const line of section.split("\n")) {
    const match = itemLine.exec(line);
    if (match !== null) items.push({ id: match[2], checked: match[1] !== " ", text: line });
    else if (items.length > 0) items.at(-1).text += `\n${line}`;
  }
  return items;
}

function filled(content) {
  const text = content.trim();
  return text.length > 0 && !/^<[^>]*>$/u.test(text);
}

function answerProblem(item) {
  // The template's empty "Evidence:" may stay in front of the answer that replaces it.
  const marker = answerMarker.exec(item.text.replace(/Evidence:\s*(?=(?:N\/A|Blocked):)/u, ""));
  const kind = marker?.[1];
  if (kind === undefined || !filled(marker[2]))
    return `${item.id} is unanswered: write what you observed after "Evidence:", or "N/A:" or "Blocked:" with its reason.`;
  if (item.checked && kind !== "Evidence")
    return `${item.id} is checked but answered "${kind}:": leave an N/A or blocked item unchecked.`;
  if (kind === "N/A" && alwaysApplies.has(item.id))
    return `${item.id} applies to every interface change, so it takes evidence, not "N/A:".`;
  if (!item.checked && kind === "Evidence")
    return `${item.id} has evidence but is unchecked: check it, or answer "N/A:" or "Blocked:".`;
  if (kind === "Blocked" && !planItem.test(marker[2]))
    return `${item.id} is blocked without the plan item (pli_…) that holds its check.`;
  return null;
}

/**
 * What is wrong with a pull request body's answers, or nothing. `required` says whether the pull
 * request changes the ADE's interface; without it, any answer, `N/A:` included, passes.
 */
export function reviewProblems({ body, items, required }) {
  if (!required) return [];
  const section = reviewSection(body ?? "");
  if (section === null)
    return [
      `The body has no "## ${sectionHeading}" heading, written exactly so, outside a code block; copy the section from the template.`,
    ];
  const answered = answeredItems(section);
  if (answered.length === 0)
    return [
      `This pull request changes the ADE's interface, so "${sectionHeading}" answers every item; "N/A:" covers the section only when no interface file changes.`,
    ];
  const problems = [];
  const known = new Set(items.map((item) => item.id));
  const seen = new Set();
  for (const item of answered) {
    if (!known.has(item.id)) problems.push(`${item.id} is not an item of the checklist.`);
    else if (seen.has(item.id)) problems.push(`${item.id} is answered twice.`);
    else {
      seen.add(item.id);
      const problem = answerProblem(item);
      if (problem !== null) problems.push(problem);
    }
  }
  for (const item of items)
    if (!seen.has(item.id)) problems.push(`${item.id} (${item.title}) is missing.`);
  return problems;
}
