import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, it } from "vitest";

import {
  checklistItems,
  checklistPath,
  isInterfacePath,
  reviewProblems,
  reviewSection,
} from "../lib/ade-review.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const [checklist, template] = await Promise.all([
  readFile(resolve(repositoryRoot, checklistPath), "utf8"),
  readFile(resolve(repositoryRoot, ".github/PULL_REQUEST_TEMPLATE.md"), "utf8"),
]);
const items = checklistItems(checklist);

function body(answers) {
  const lines = items.map(
    ({ id, title }) => answers[id] ?? `- [x] ${id} ${title}. Evidence: seen.`,
  );
  return `## Summary\n\nText.\n\n## ADE review\n\n${lines.join("\n")}\n\n## Verification\n\nRan.\n`;
}

describe("ADE review checklist", () => {
  it("reads fourteen items from the checklist document", () => {
    assert.deepEqual(
      items.map(({ id }) => id),
      Array.from({ length: 14 }, (_, index) => `A${index + 1}`),
    );
  });

  // The checklist names each ADE job as the evidence (Bora, #1336); `main` requires them through
  // the Code quality verdict since ADR-0800.
  it("asks A13 for every ADE job's result in CI", () => {
    const row = checklist.split("\n").find((line) => /^\|\s*A13\s*\|/u.test(line));
    assert.ok(row, "the checklist has an A13 row");
    assert.match(row, /"ADE checks"/u);
    assert.match(row, /"ADE layout"/u);
    assert.match(row, /"ADE questions"/u);
    assert.match(row, /"ADE conversation"/u);
    assert.match(row, /"ADE live-end"/u);
    assert.match(row, /"ADE reading"/u);
    assert.match(row, /"ADE motion"/u);
  });

  it("keeps the template's items in the document's order, each with its title", () => {
    const lines = reviewSection(template)
      .split("\n")
      .filter((line) => line.startsWith("- ["));
    assert.deepEqual(
      lines.map((line) => line.slice("- [ ] ".length).split(" (")[0]),
      items.map(({ id, title }) => `${id} ${title}`),
    );
  });

  it("fails the template as it stands on an interface change", () => {
    const problems = reviewProblems({ body: template, items, required: true });
    assert.equal(problems.length, items.length);
    assert.match(problems[0], /^A1 is unanswered/u);
  });

  it("passes any body when no interface file changed", () => {
    assert.deepEqual(reviewProblems({ body: "## Summary\n", items, required: false }), []);
  });

  it("passes every item answered by evidence, N/A, or a blocked check with its plan item", () => {
    const answers = {
      A1: "- [ ] A1 Real window. Blocked: no Screen Recording permission; WebKit renders attached; pli_0123abcd holds it.",
      A2: "- [ ] A2 Frames. Evidence: N/A: nothing comes or goes.",
      A3: "- [ ] A3 Motion rows. N/A: no element\n  comes or goes.",
    };
    assert.deepEqual(reviewProblems({ body: body(answers), items, required: true }), []);
  });

  it("names each wrong answer", () => {
    const answers = {
      A1: "- [ ] A1 Real window. Blocked: no permission.",
      A2: "- [x] A2 Frames. Evidence: <what you observed>",
      A3: "- [ ] A3 Motion rows. Evidence: rows named.",
      A4: "- [x] A4 Floating surfaces. Blocked: later, pli_0123abcd.",
    };
    const problems = reviewProblems({ body: body(answers), items, required: true });
    assert.deepEqual(
      problems.map((problem) => problem.split(" ").slice(0, 3).join(" ")),
      ["A1 is blocked", "A2 is unanswered:", "A3 has evidence", "A4 is checked"],
    );
  });

  it("fails a missing section, a section-wide N/A, and a missing or repeated item", () => {
    assert.match(
      reviewProblems({ body: "## Summary\n", items, required: true })[0],
      /no "## ADE review"/u,
    );
    assert.match(
      reviewProblems({ body: "## ADE review\n\nN/A: docs only.\n", items, required: true })[0],
      /answers every item/u,
    );
    const repeated = body({ A2: "- [x] A1 Real window. Evidence: again." });
    assert.deepEqual(reviewProblems({ body: repeated, items, required: true }), [
      "A1 is answered twice.",
      "A2 (Frames) is missing.",
    ]);
  });

  it("fails fourteen separate N/A answers at A13, which every interface change needs", () => {
    const answers = Object.fromEntries(
      items.map(({ id, title }) => [id, `- [ ] ${id} ${title}. N/A: none.`]),
    );
    assert.deepEqual(reviewProblems({ body: body(answers), items, required: true }), [
      'A13 applies to every interface change, so it takes evidence, not "N/A:".',
    ]);
  });

  it("fails a checked N/A answer", () => {
    const problems = reviewProblems({
      body: body({ A1: "- [x] A1 Real window. N/A: no visual change." }),
      items,
      required: true,
    });
    assert.deepEqual(problems, [
      'A1 is checked but answered "N/A:": leave an N/A or blocked item unchecked.',
    ]);
  });

  it("reads no answer from a section pasted inside a code block", () => {
    const fenced = `## Summary\n\n\`\`\`md\n${body({})}\`\`\`\n`;
    assert.match(
      reviewProblems({ body: fenced, items, required: true })[0],
      /outside a code block/u,
    );
  });

  it("covers interface files and leaves tests out", () => {
    assert.equal(isInterfacePath("apps/ade/src/features/a/view/A.module.css"), true);
    assert.equal(isInterfacePath("packages/catalog/src/entries.tsx"), true);
    assert.equal(isInterfacePath("packages/catalog/test/catalog-components.test.ts"), false);
    assert.equal(isInterfacePath("apps/ade/src/features/a/model/a.test.ts"), false);
    // The design system packages (ADR-0742): a source file and a stylesheet in each, and a test.
    assert.equal(isInterfacePath("packages/ui/src/Sheet/Sheet.tsx"), true);
    assert.equal(isInterfacePath("packages/ui/src/Sheet/Sheet.module.css"), true);
    assert.equal(isInterfacePath("packages/ui/test/space.test.ts"), false);
    assert.equal(isInterfacePath("packages/design-tokens/src/motion/motion.ts"), true);
    assert.equal(isInterfacePath("packages/design-tokens/src/tokens.css"), true);
    assert.equal(isInterfacePath("packages/design-tokens/tokens.json"), true);
    assert.equal(isInterfacePath("packages/design-tokens/test/design-tokens.test.ts"), false);
    assert.equal(isInterfacePath("packages/uikit/src/a.ts"), false);
    assert.equal(isInterfacePath("apps/ade/src-tauri/src/main.rs"), false);
    assert.equal(isInterfacePath("apps/ade/test/motion.test.ts"), false);
  });
});
