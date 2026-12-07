import { describe, expect, it } from "vitest";

import { namedPath, shellNamedPaths } from "../src/shell.js";

const home = "/Users/noel";

describe("where a shell command reaches (ADR-0743)", () => {
  it("reads an absolute or home path, from a word or an option's value", () => {
    expect(namedPath("/srv/data/../x", home)).toBe("/srv/x");
    expect(namedPath("~", home)).toBe(home);
    expect(namedPath("~/orca/repo", home)).toBe("/Users/noel/orca/repo");
    expect(namedPath("$HOME/orca", home)).toBe("/Users/noel/orca");
    expect(namedPath("${HOME}/orca", home)).toBe("/Users/noel/orca");
    expect(namedPath("--output=~/orca/out.txt", home)).toBe("/Users/noel/orca/out.txt");
    // A relative word, another user's home, or another expansion names no path here.
    for (const word of ["orca/x", "~other/orca", "$ORCA/x", "/srv/$(pwd)", "--flag", "~orca"])
      expect({ word, path: namedPath(word, home) }).toEqual({ word, path: null });
  });

  it("follows cd between statements and keeps each path once, in order", () => {
    expect(
      shellNamedPaths("cd ~/orca/repo && git status; cp a.txt /tmp/b.txt", "/work", home),
    ).toEqual(["/Users/noel/orca/repo", "/tmp/b.txt"]);
    expect(shellNamedPaths("cd sub && ls ~/orca", "/work", home)).toEqual([
      "/work/sub",
      "/Users/noel/orca",
    ]);
    // A cd whose target cannot be read leaves the directory as it was.
    expect(shellNamedPaths("cd $TARGET && ls", "/work", home)).toEqual(["/work"]);
    expect(shellNamedPaths("", "/work", home)).toEqual(["/work"]);
  });
});
