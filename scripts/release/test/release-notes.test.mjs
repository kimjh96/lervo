import { describe, expect, it } from "vitest";

import { codeMentions } from "../lib/markdown-mentions.mjs";
import {
  parseCurrentReleaseNotes,
  ReleaseNotesError,
  renderCurrentReleaseNotes,
} from "../lib/release-notes.mjs";

describe("current CLI release notes", () => {
  it("renders sorted deterministic notes with hidden exact coordinates", () => {
    const notes = renderCurrentReleaseNotes("0.3.0", [
      { intentId: "relint_b", summary: "Improve Windows deployment." },
      { intentId: "relint_a", summary: "Add bounded release notes." },
    ]);
    expect(notes).toBe(
      '<!-- lervo-release package="@lervo/cli" version="0.3.0" schema="1" -->\n\n## What\'s changed\n\n- Add bounded release notes.\n- Improve Windows deployment.\n',
    );
    expect(parseCurrentReleaseNotes(notes)).toEqual({ package: "@lervo/cli", version: "0.3.0" });
  });

  it("puts each bare @word in code so GitHub mentions no one", () => {
    const notes = renderCurrentReleaseNotes("0.3.0", [
      {
        intentId: "relint_a",
        summary: "Show @Name as a pill, keep `@Name` and ``a `@Team` b``, mail a@b.example",
      },
      { intentId: "relint_b", summary: "Publish @lervo/cli and @lervo/ade.next, then @Name." },
    ]);
    expect(notes).toContain(
      "- Show `@Name` as a pill, keep `@Name` and ``a `@Team` b``, mail a@b.example\n",
    );
    expect(notes).toContain("- Publish `@lervo/cli` and `@lervo/ade.next`, then `@Name`.\n");
    // The marker is not a summary and keeps its exact package coordinate.
    expect(parseCurrentReleaseNotes(notes)).toEqual({ package: "@lervo/cli", version: "0.3.0" });
  });

  it("leaves code spans, fenced blocks, escapes, and email addresses alone", () => {
    expect(codeMentions("@a `@b` ```@c``` \\@d x@e.io (@f) @g-h_i!")).toBe(
      "`@a` `@b` ```@c``` \\@d x@e.io (`@f`) `@g-h_i`!",
    );
    expect(codeMentions("Ask @a\n```\n@b\n```\nthen ~~~@c and @d")).toBe(
      "Ask `@a`\n```\n@b\n```\nthen ~~~`@c` and `@d`",
    );
    // A backtick no span closes is literal, so it is escaped before a mention can join it.
    expect(codeMentions("one ` then @a")).toBe("one \\` then `@a`");
    expect(codeMentions("a \\\\@b")).toBe("a \\\\`@b`");
    // Beside a code span, backticks would merge into one run, so the mention uses an HTML element.
    expect(codeMentions("`x`@a and @b`y`")).toBe("`x`<code>@a</code> and <code>@b</code>`y`");
  });

  it("rejects unversioned or empty notes", () => {
    expect(() => parseCurrentReleaseNotes("## What's changed\n\n- Missing marker.\n")).toThrow(
      ReleaseNotesError,
    );
    expect(() =>
      parseCurrentReleaseNotes(
        '<!-- lervo-release package="@lervo/cli" version="0.3.0" schema="1" -->\n',
      ),
    ).toThrowError(expect.objectContaining({ code: "release_notes_empty" }));
  });
});
