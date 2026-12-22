// ADR-0868: a selected source counts as read when a tool result showed the model a run of its lines.
import { describe, expect, it } from "vitest";

import { shownSources } from "../src/terminal-turn-shown-text.js";

const DECISION = "/work/repo/docs/decisions/0001-upgrade.md";
const OTHER = "/work/repo/docs/other.md";
const decision = [
  "# Upgrade",
  "",
  "## Decision",
  "",
  "The upgrade command waits for the admission slot before it applies.",
  "A repository whose slot is held keeps its receipt until the holder ends.",
  "ok",
  "Every refused upgrade names its code and the step that would succeed.",
  "The receipt records the release, the revision, and the time it applied.",
].join("\n");
const lines = decision.split("\n");

describe("which sources a tool result shows", () => {
  const shown = shownSources([{ path: DECISION, text: decision }]);

  it("counts a whole file a command printed, with or without line prefixes", () => {
    expect(shown.shownIn(decision)).toEqual([DECISION]);
    // `cat -n`, the file tool's own output, and `grep -n -A3` keep the line after their prefix.
    expect(shown.shownIn(lines.map((line, at) => `${at + 1}\t${line}`).join("\n"))).toEqual([
      DECISION,
    ]);
    expect(
      shown.shownIn(
        lines.map((line, at) => `docs/decisions/0001-upgrade.md:${at}:${line}`).join("\n"),
      ),
    ).toEqual([DECISION]);
    expect(shown.unjudged).toEqual([]);
  });

  it("counts three counted lines in a row, skipping short and blank lines between them", () => {
    // `sed -n 5,8p`: the short line between the second and third counted line is skipped.
    expect(shown.shownIn(lines.slice(4, 8).join("\n"))).toEqual([DECISION]);
    expect(shown.shownIn([lines[4], "", lines[5], "  ", lines[7]].join("\n"))).toEqual([DECISION]);
  });

  it("does not count a search hit, two lines, lines out of order, or a run its own lines break", () => {
    expect(shown.shownIn(`docs/decisions/0001-upgrade.md:5:${lines[4]}`)).toEqual([]);
    expect(shown.shownIn([lines[4], lines[5]].join("\n"))).toEqual([]);
    expect(shown.shownIn([lines[5], lines[4], lines[7]].join("\n"))).toEqual([]);
    expect(shown.shownIn([lines[4], lines[5], lines[8], lines[7]].join("\n"))).toEqual([]);
    expect(shown.shownIn("")).toEqual([]);
  });

  it("keeps a run across a result line that matches no source line", () => {
    // A prefixed blank line or a diff's other side is not text of the source, so it breaks nothing.
    expect(
      shown.shownIn(
        [lines[4], lines[5], "--- an unrelated line of output ---", lines[7]].join("\n"),
      ),
    ).toEqual([DECISION]);
  });

  it("does not count a line that only ends a source line", () => {
    // A result line must end with the whole counted line, not with its last characters.
    const tails = lines
      .slice(4, 9)
      .map((line) => line.slice(-24))
      .join("\n");
    expect(shown.shownIn(tails)).toEqual([]);
  });

  it("keeps each source's run apart, and counts a source with fewer counted lines by all of them", () => {
    const other =
      "Short\n\nThe receipt records the release, the revision, and the time it applied.\nThe other source has only two lines long enough to count.";
    const both = shownSources([
      { path: DECISION, text: decision },
      { path: OTHER, text: other },
    ]);
    // The shared line continues neither run by itself.
    expect(both.shownIn(lines[8]!)).toEqual([]);
    expect(both.shownIn(other)).toEqual([OTHER]);
    expect(both.shownIn(lines.slice(5, 9).join("\n"))).toEqual([DECISION]);
    expect(
      both.shownIn([...lines.slice(4, 8), ...other.split("\n")].join("\n")).toSorted(),
    ).toEqual([DECISION, OTHER].toSorted());
  });

  it("starts a source's run at its own first line, not after another source's last", () => {
    const NEXT = "/work/repo/docs/next.md";
    const next = [
      "The next source opens with a line long enough to count.",
      "Its second line is long enough to count as well.",
      "Its third line closes the run this source needs.",
    ];
    const both = shownSources([
      { path: DECISION, text: decision },
      { path: NEXT, text: next.join("\n") },
    ]);
    expect(both.shownIn([...lines.slice(5, 9), ...next.slice(0, 2)].join("\n"))).toEqual([
      DECISION,
    ]);
  });

  it("counts a source whose lines repeat by the run that continues", () => {
    const repeated =
      "A repeated line that is long enough\n".repeat(2) + "The closing line of this short source.";
    const source = shownSources([{ path: OTHER, text: repeated }]);
    expect(source.shownIn(repeated)).toEqual([OTHER]);
    expect(
      source.shownIn(
        ["A repeated line that is long enough", "The closing line of this short source."].join(
          "\n",
        ),
      ),
    ).toEqual([]);
  });

  it("names a source with no line long enough to count as unjudged", () => {
    const short = shownSources([
      { path: OTHER, text: "# Title\n\nShort.\n" },
      { path: DECISION, text: decision },
    ]);
    expect(short.unjudged).toEqual([OTHER]);
    expect(short.shownIn("# Title\n\nShort.\n")).toEqual([]);
  });
});
