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
    // Every word reads as a path from the directory it runs in, `status` too: a word that is not
    // a path costs only a refusal of a call naming a file of a denied directory's name.
    expect(
      shellNamedPaths("cd ~/orca/repo && git status; cp a.txt /tmp/b.txt", "/work", home),
    ).toEqual([
      "/Users/noel/orca/repo",
      "/Users/noel/orca/repo/status",
      "/Users/noel/orca/repo/a.txt",
      "/tmp/b.txt",
    ]);
    expect(shellNamedPaths("cd sub && ls ~/orca", "/work", home)).toEqual([
      "/work/sub",
      "/Users/noel/orca",
    ]);
    // A cd whose target cannot be read leaves the directory as it was.
    expect(shellNamedPaths("cd $TARGET && ls", "/work", home)).toEqual(["/work"]);
    expect(shellNamedPaths("", "/work", home)).toEqual(["/work"]);
  });

  it("reads relative paths, a variable's value, nested scripts, and text it cannot read", () => {
    const reaches = (command: string, path: string) =>
      expect({ command, paths: shellNamedPaths(command, "/work/a/b", home) }).toEqual({
        command,
        paths: expect.arrayContaining([path]),
      });
    reaches("cat ../../orca/x", "/work/orca/x");
    reaches("D=~/orca; ls $D", "/Users/noel/orca");
    reaches("ls ~/ORCA/x", "/Users/noel/ORCA/x");
    reaches("cd; ls orca", "/Users/noel/orca");
    reaches("echo x > ../orca/y", "/work/a/orca/y");
    reaches("bash -c 'cd ~/orca && ls'", "/Users/noel/orca");
    reaches("echo $(cat ~/orca/x)", "/Users/noel/orca/x");
    reaches("python3 -c \"open('../orca/x')\"", "/work/a/orca/x");
    reaches("python3 -c \"open('~/orca/x')\"", "/Users/noel/orca/x");
    // The working directory written as an expansion, and a variable the command set, are put in.
    for (const command of [
      'cat "$(pwd)/old/x"',
      "cat $PWD/old/x",
      "cat ${PWD}/old/x",
      "cat ~+/old/x",
      "cat `pwd`/old/x",
      "X=ol; cat ${X}d/x",
      "export X=old; cat $X/x",
      "cd .. && cat b/old/x",
    ])
      reaches(command, "/work/a/b/old/x");
    // Braces are each choice; a wildcard, or an expansion set outside the command, is a pattern.
    reaches("cat {o,}ld/x", "/work/a/b/old/x");
    reaches("cat {o,}ld/x", "/work/a/b/ld/x");
    reaches("cat {ol,}d/x", "/work/a/b/old/x");
    reaches("cat o*/x", "/work/a/b/o*/x");
    reaches("cat ol?/x", "/work/a/b/ol?/x");
    reaches("cat $UNSET/x", "/work/a/b/*/x");
    // Quotes are gone from the words, so `$X'd'` reads as `$Xd`, set nowhere: any one name.
    reaches("X=ol; cat $X'd'/x", "/work/a/b/*/x");
    reaches("cat ${UNSET:-old}/x", "/work/a/b/*/x");
    reaches('cat "$(printf %s old)/x"', "/work/a/b/*/x");
    reaches("cat {a..c}/x", "/work/a/b/*/x");
    reaches("cat $HOME/orca/x", "/Users/noel/orca/x");
    // A substitution is one word with what it touches, spaces and nesting included, so what it
    // prints is one name of any spelling joined to the rest.
    reaches("cat $(true )old/x", "/work/a/b/*old/x");
    reaches("cat `echo ol`d/x", "/work/a/b/*d/x");
    reaches("cat $(echo ol)d/x", "/work/a/b/*d/x");
    reaches("cat $(echo $(echo o)l)d/x", "/work/a/b/*d/x");
    reaches("cat ${X:-$(echo o)}ld/x", "/work/a/b/*ld/x");
    // A cd's target is the directory it runs in, not read again from there.
    expect(shellNamedPaths("cd sub && ls", "/work", home)).toEqual(["/work/sub"]);
  });
});
