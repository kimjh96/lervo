// The title and body of a landing's pull request (ADR-1047). The body is the repository's template
// with each section answered, and it carries the joined heads in a comment every driver reads back.
/** The template every pull request of this repository fills in. */
export const PULL_REQUEST_TEMPLATE = ".github/PULL_REQUEST_TEMPLATE.md";
/** The ADE review item that asks for the ADE jobs of the pull request itself. */
const ADE_CHECKS_ITEM = "A13";
const MEMBERS = /<!-- lervo-landing: (\[.*?\]) -->/u;
const JOINED_ON = /<!-- lervo-landing-main: ([0-9a-f]{40}) -->/u;
const REVIEWED_ALONE = "N/A: each joined pull request answers this for its own change.";

/**
 * `ADE_CHECKS_ITEM` asks for results this pull request does not have yet when it opens, and it never
 * takes `N/A:`. The answer says so and names the reviews that judged the changes.
 */
function adeChecksAnswer(members) {
  const reviews = [...new Set(members.map(({ review }) => review))].join(", ");
  return `Blocked: the ADE jobs of this pull request had not run when a script wrote this. Each joined head passed them on its own pull request, and this one merges only after they pass here. Reviews: ${reviews}.`;
}

/** The heads a landing's body names, or null when the body names none. */
export function landingMembers(body) {
  const [, text] = MEMBERS.exec(body ?? "") ?? [];
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The commit of `main` that a landing's heads were joined on, or null when its body names none. */
export const landingMain = (body) => JOINED_ON.exec(body ?? "")?.[1] ?? null;

export function landingTitle(members) {
  return members.length === 1
    ? `chore: land approved pull request ${members[0].number} on current main`
    : `chore: land ${members.length} approved pull requests together`;
}

/** What the body says of a head that conflicts with what this landing joins. */
const conflictText = ({ number, withNumber }) =>
  `#${number} with ${withNumber === undefined ? "several of them together" : `#${withNumber}`}`;

function sections({ members, leftOut, unanswered, main }) {
  const rows = members.map(
    ({ number, head, review }) => `| #${number} | \`${head}\` | \`${review}\` |`,
  );
  const left = leftOut.map(conflictText).join(", ");
  const waiting = unanswered.map(({ number }) => `#${number}`).join(", ");
  return {
    Summary: [
      "These approved pull requests each passed Code quality and reach `main` together, so `main`'s next merge does not make each of them verify again (ADR-1047).",
      "",
      "| Pull request | Joined head | Approval named by the requester |",
      "| --- | --- | --- |",
      ...rows,
    ],
    "Scope and authority": [
      `- In scope: the heads above, joined by merge commits onto \`main\` at \`${main}\`. No other change.`,
      `- Left the queue because they conflict with a head above: ${left || "none"}.`,
      `- Left for the next landing because Git could not tell what they conflict with: ${waiting || "none"}.`,
      "- External writes: this branch and this pull request. GitHub marks each joined pull request as merged when this one merges.",
    ],
    "Contract and architecture": [REVIEWED_ALONE],
    "Release impact": ["Each joined pull request carries its own release intent or exemption."],
    Verification: [
      "Code quality on this pull request verifies the joined result. `scripts/quality/landing.mjs` merges it only after the required checks pass.",
    ],
    "Knowledge and documentation": [REVIEWED_ALONE],
    "Risk and recovery": [
      "- When the checks fail, this pull request closes and its heads land in smaller groups until the failing one is alone.",
      "- To undo one change after the merge, revert its merge commit.",
    ],
    Checklist: [
      "A script opened this pull request and attests to nothing below. Each joined pull request carries its author's answers.",
    ],
  };
}

/** The body, made from the repository's pull request `template`. */
export function landingBody({ template, members, leftOut, unanswered, main }) {
  const answers = sections({ members, leftOut, unanswered, main });
  const filled = template
    .replace(/<!--[\s\S]*?-->\n*/gu, "")
    .replace(/^## (.+)\n+/gmu, (heading, name) =>
      answers[name] ? `## ${name}\n\n${answers[name].join("\n")}\n\n` : heading,
    )
    .replace(
      /^(- \[ \] (A\d+) .*) Evidence:\s*$/gmu,
      (line, item, id) =>
        `${item} ${id === ADE_CHECKS_ITEM ? adeChecksAnswer(members) : REVIEWED_ALONE}`,
    )
    .trim();
  const carried = members.map(({ number, head, review }) => ({ number, head, review }));
  return `${filled}\n\n<!-- lervo-landing: ${JSON.stringify(carried)} -->\n<!-- lervo-landing-main: ${main} -->\n`;
}
