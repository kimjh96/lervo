import { describe, expect, it } from "vitest";

import { claudeClaimAnswer, claudeWriteIntent } from "../src/hosted-claims.js";

const cwd = "/w/app";

function branches(command: string) {
  return claudeWriteIntent("Bash", { command }, cwd)?.branches ?? [];
}

function one(command: string) {
  const found = branches(command);
  expect(found).toHaveLength(1);
  const [target] = found;
  return {
    operation: target!.operation,
    remote: target!.remote,
    source: target!.source,
    destination: target!.destination,
    resolvable: target!.resolvable,
  };
}

describe("the branches a git push writes", () => {
  it("reads a push that follows the upstream", () => {
    expect(one("git push")).toEqual({
      operation: "push",
      remote: null,
      source: null,
      destination: null,
      resolvable: true,
    });
    expect(one("git push origin")).toMatchObject({ remote: "origin", source: null });
    expect(one("git push -u origin")).toMatchObject({ remote: "origin", destination: null });
  });

  it("reads explicit refspecs, HEAD, and deletions", () => {
    expect(one("git push origin feature:lervo/x")).toMatchObject({
      remote: "origin",
      source: "feature",
      destination: "lervo/x",
    });
    expect(one("git push origin HEAD:refs/heads/lervo/x")).toMatchObject({
      source: "HEAD",
      destination: "refs/heads/lervo/x",
    });
    expect(one("git push -u origin HEAD")).toMatchObject({ source: "HEAD", destination: null });
    expect(one("git push origin --delete lervo/x")).toMatchObject({
      source: null,
      destination: "lervo/x",
      resolvable: true,
    });
    expect(one("git push origin :lervo/x")).toMatchObject({
      source: null,
      destination: "lervo/x",
    });
  });

  it("reads every force form", () => {
    for (const command of [
      "git push --force origin HEAD:lervo/x",
      "git push -f origin HEAD:lervo/x",
      "git push origin +HEAD:lervo/x",
      "git push --force-with-lease origin HEAD:lervo/x",
      "git push --force-with-lease=lervo/x:abc123 origin HEAD:lervo/x",
      "git push --force-if-includes --force-with-lease origin HEAD:lervo/x",
    ])
      expect(one(command), command).toMatchObject({ source: "HEAD", destination: "lervo/x" });
  });

  it("skips option values and Git's global options", () => {
    expect(one("git push -o ci.skip --repo origin origin HEAD:lervo/x")).toMatchObject({
      remote: "origin",
      destination: "lervo/x",
    });
    expect(one("git -c push.default=current --no-pager push origin")).toMatchObject({
      remote: "origin",
    });
    const [target] = branches("git -C ../other push");
    expect(target?.directory).toBe("/w/other");
    const [moved] = branches("cd sub && git push");
    expect(moved?.directory).toBe("/w/app/sub");
  });

  it("marks words it cannot read without running them", () => {
    for (const command of [
      'git push origin "$BRANCH"',
      "git push origin HEAD:`cat branch`",
      "git push --all origin",
      "git push --mirror origin",
      "git push origin :",
      "git push origin 'refs/heads/*:refs/heads/*'",
      "git -C $DIR push",
      "git --git-dir=/elsewhere/.git push",
      "cd $DIR && git push",
      "cd ~/x && git push origin HEAD:lervo/x",
      "cd ~/x && git -C sub push",
      "(cd ~/x && git push origin HEAD:lervo/x)",
      "({ cd ~/x; git push origin HEAD:lervo/x; })",
      "(if cd ~/x; then git push origin HEAD:lervo/x; fi)",
    ]) {
      const found = branches(command);
      expect(found.length, command).toBeGreaterThan(0);
      expect(
        found.every((target) => !target.resolvable),
        command,
      ).toBe(true);
    }
    expect(branches("git push --all origin")[0]?.operand).toBe("git push --all origin");
  });

  it("reads a branch again where an absolute directory follows one it cannot read", () => {
    for (const command of [
      "cd ~/x && git -C /w/other push",
      "cd ~/x && cd /w/other && git push",
      "git -C $DIR -C /w/other push",
    ])
      expect(branches(command), command).toMatchObject([
        { directory: "/w/other", resolvable: true },
      ]);
  });

  it("reads a push straight after a bracket or a reserved word", () => {
    for (const command of [
      "(git push origin HEAD:lervo/x)",
      "({ git push origin HEAD:lervo/x; })",
      "if true; then git push origin HEAD:lervo/x; fi",
      "if ! git push origin HEAD:lervo/x; then ls; fi",
    ])
      expect(one(command), command).toMatchObject({ destination: "lervo/x", resolvable: true });
  });

  it("claims no branch for a tag push", () => {
    expect(branches("git push --tags")).toEqual([]);
    expect(branches("git push origin --tags")).toEqual([]);
    expect(branches("git push origin v1:refs/tags/v1")).toEqual([]);
  });
});

describe("the branches a detached switch or checkout moves to", () => {
  it("reads a detached switch and a checkout of one start point", () => {
    for (const command of [
      "git switch --detach origin/lervo/x",
      "git switch -d origin/lervo/x",
      "git checkout origin/lervo/x",
      "git checkout --detach origin/lervo/x",
      "git checkout -q origin/lervo/x",
    ])
      expect(one(command), command).toEqual({
        operation: "detach",
        remote: null,
        source: "origin/lervo/x",
        destination: null,
        resolvable: true,
      });
  });

  it("claims no branch for a detach in a repository it cannot tell, and still reads a push there", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    for (const command of [
      `cd ~/x && git checkout -q --detach ${commit}`,
      `cd "$T"/r && git switch --detach ${commit}`,
      "cd ~/x && git checkout -q main",
      "cd ~/x && git switch --detach origin/main",
      `git -C $DIR checkout --detach ${commit}`,
      `(cd ~/x && git checkout ${commit})`,
    ])
      expect(branches(command), command).toEqual([]);
    expect(branches("cd ~/x && git checkout main && git push")).toMatchObject([
      { operation: "push", resolvable: false },
    ]);
    expect(branches("(cd ~/x && ls); git switch --detach origin/lervo/x")).toMatchObject([
      { operation: "detach", directory: cwd, resolvable: true },
    ]);
  });

  it("claims no branch for a detach onto a start point the shell expands", () => {
    for (const command of [
      'git switch --detach "$START"',
      "git checkout origin/$B",
      "for c in a b; do git checkout -q --detach $c; done",
    ])
      expect(branches(command), command).toEqual([]);
  });

  it("claims no branch for paths, a new branch, or a plain switch", () => {
    for (const command of [
      "git checkout -- src/a.ts",
      "git checkout origin/lervo/x -- src/a.ts",
      "git checkout -b mine origin/lervo/x",
      "git checkout --track origin/lervo/x",
      "git switch -c mine origin/lervo/x",
      "git switch feature",
      "git checkout",
      "git checkout -",
      "git checkout a.ts b.ts",
    ])
      expect(branches(command), command).toEqual([]);
  });
});

describe("the switches a push runs after", () => {
  const moves = (command: string) => branches(command).at(-1)?.headMoves;

  it("reads where each form moves HEAD", () => {
    for (const [words, to] of [
      ["checkout x", { kind: "start", start: "x" }],
      ["checkout x --", { kind: "start", start: "x" }],
      ["checkout -q --detach x", { kind: "detached", start: "x" }],
      ["switch -d", { kind: "detached", start: "HEAD" }],
      ['switch --detach "$S"', { kind: "detached", start: null }],
      ["switch x", { kind: "branch", name: "x", start: "x" }],
      ["checkout -b x", { kind: "branch", name: "x", start: "HEAD" }],
      ["checkout -qBx origin/y", { kind: "branch", name: "x", start: "origin/y" }],
      ["switch --create=x $S", { kind: "branch", name: "x", start: null }],
      ["switch -C x", { kind: "branch", name: "x", start: "HEAD" }],
      ["checkout -t origin/a/b", { kind: "branch", name: "a/b", start: "origin/a/b" }],
      ["checkout -", { kind: "previous" }],
      ["switch @{-1}", { kind: "previous" }],
      ["checkout @{-2}", { kind: "unread" }],
      ["switch @{-10}", { kind: "unread" }],
      ['checkout -q "$b"', { kind: "unread" }],
      ['checkout -b "$b"', { kind: "unread" }],
    ] as const)
      expect(moves(`git ${words} && git push`), words).toEqual([{ ...to, directory: cwd }]);
  });

  it("moves nothing for paths, no operand, or another subcommand", () => {
    for (const words of [
      "checkout -- a.ts",
      'checkout "$S" -- a.ts',
      "checkout origin/x a.ts",
      "checkout -p x",
      "checkout",
      "branch x",
    ])
      expect(moves(`git ${words}; git push`), words).toBeUndefined();
  });

  it("keeps their order and directories, past a subshell, and only those before the push", () => {
    expect(moves("(cd sub && git switch a); git -C $D switch b; git push; git switch c")).toEqual([
      { kind: "branch", name: "a", start: "a", directory: "/w/app/sub" },
      { kind: "branch", name: "b", start: "b", directory: null },
    ]);
  });
});

describe("other commands", () => {
  it("claims no branch for unrelated git commands", () => {
    for (const command of ["git status", "git log --oneline", "git fetch origin", "ls"])
      expect(claudeWriteIntent("Bash", { command }, cwd)).toEqual({
        toolClass: "shell",
        targets: [],
        detection: "parsed",
      });
  });

  it("keeps a push beside a path write", () => {
    const intent = claudeWriteIntent("Bash", { command: "echo x > a.txt && git push" }, cwd);
    expect(intent?.targets.map((target) => target.path)).toEqual(["/w/app/a.txt"]);
    expect(intent?.branches).toHaveLength(1);
  });
});

describe("the answer's notice", () => {
  it("gives an allowed call's notice as context, never as a permission decision", () => {
    expect(claudeClaimAnswer({ decision: "allow" })).toBe("");
    expect(JSON.parse(claudeClaimAnswer({ decision: "defer", notice: "checked later" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "checked later" },
    });
  });
});
