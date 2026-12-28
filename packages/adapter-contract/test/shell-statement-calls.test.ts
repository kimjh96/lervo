import { describe, expect, it } from "vitest";

import { shellStatementCalls } from "../src/shell-statement-calls.js";

const cwd = "/repo";

const possible = (command: string) =>
  shellStatementCalls(command, cwd).filter((call) => call.kind === "write" && call.possible);

describe("shell statement calls (ADR-0743, ADR-0860)", () => {
  it("reads plain reads and actions as before, with no possible write", () => {
    expect(shellStatementCalls("cd apps && cat a.ts | grep -n foo b.ts", cwd)).toEqual([
      { kind: "read", paths: ["/repo/apps/a.ts"] },
      { kind: "read", paths: ["/repo/apps/b.ts"] },
    ]);
    expect(shellStatementCalls("git commit -m 'docs/a.md' && git push", cwd)).toEqual([
      { kind: "action", action: "commit" },
      { kind: "action", action: "push" },
    ]);
    // A read whose operands the shell expands names nothing, and is still a read.
    expect(shellStatementCalls("cat $HOME/x", cwd)).toEqual([]);
    // A statement of assignments alone runs no program.
    expect(shellStatementCalls("X=1", cwd)).toEqual([]);
  });

  it("says where an action runs when that is not the working directory", () => {
    const action = (command: string) => shellStatementCalls(command, cwd);
    const commitIn = (directory: string) => [{ kind: "action", action: "commit", directory }];
    expect(action("git -C ../side commit -m x")).toEqual(commitIn("/side"));
    expect(action("git -C /side -c user.name=T -C packages commit")).toEqual(
      commitIn("/side/packages"),
    );
    expect(action("cd /side && git commit -m x")).toEqual(commitIn("/side"));
    // The working directory itself, one only the shell knows, and a `-C` of the subcommand.
    for (const command of ["git -C . commit", 'git -C "$SIDE" commit', "git commit -C HEAD"])
      expect(action(command), command).toEqual([{ kind: "action", action: "commit" }]);
  });

  it("names the directory a `cd` went to for a statement that names nothing there", () => {
    expect(possible("cd /side && :")).toEqual([
      { kind: "write", paths: ["/side"], possible: true, directories: ["/side"] },
    ]);
  });

  it("names every directory an unread program ran in besides the call's own (ADR-1067)", () => {
    const directories = (command: string) =>
      shellStatementCalls(command, cwd).flatMap((call) =>
        call.kind === "write" && call.possible === true ? [call.directories] : [],
      );
    expect(directories("sh land.sh")).toEqual([undefined]);
    expect(directories("cd /side && sh land.sh && cd /other && make")).toEqual([
      ["/side", "/other"],
    ]);
    // A subshell's `cd` ends with it, and a read ran no program.
    expect(directories("(cd /side && sh land.sh); make")).toEqual([["/side"]]);
    expect(directories("cd /side && ls && cd /repo && make")).toEqual([undefined]);
    expect(directories("git -C /side status")).toEqual([["/side"]]);
  });

  it("makes every other statement one possible write, naming what its words name", () => {
    expect(
      shellStatementCalls("python3 -c \"open('docs/a.md', 'w').write('x')\" && git status", cwd),
    ).toEqual([
      {
        kind: "write",
        paths: [
          "/repo/python3",
          "/repo/open",
          "/repo/docs/a.md",
          "/repo/w",
          "/repo/.write",
          "/repo/x",
          "/repo/git",
          "/repo/status",
        ],
        possible: true,
      },
    ]);
    // Names resolve from the directory a `cd` moved to, and an absolute name stays as written.
    expect(possible("cd apps && prettier --write src/a.ts /tmp/b.ts")).toEqual([
      {
        kind: "write",
        paths: ["/repo/apps/prettier", "/repo/apps/src/a.ts", "/tmp/b.ts"],
        possible: true,
        directories: ["/repo/apps"],
      },
    ]);
    // An option is no name, but its value after `=` is.
    expect(possible("tool --out=docs/c.md")).toEqual([
      { kind: "write", paths: ["/repo/tool", "/repo/docs/c.md"], possible: true },
    ]);
  });

  it("reads output redirected to a file as a write of it, whatever the command reads (ADR-0886)", () => {
    const written = (command: string) =>
      shellStatementCalls(command, cwd).filter((call) => call.kind === "write");
    for (const redirect of ["> b.ts", ">>b.ts", ">| b.ts", "&> b.ts"])
      expect(written(`cat a.ts ${redirect}`), redirect).toEqual([
        { kind: "write", paths: ["/repo/b.ts"] },
      ]);
    expect(written("cd apps && cat a.ts > b.ts")).toEqual([
      { kind: "write", paths: ["/repo/apps/b.ts"] },
    ]);
    // A name only the shell knows may be any file.
    expect(written("cat a.ts > $OUT")).toEqual([{ kind: "write", paths: [], possible: true }]);
    // A descriptor or a device is no file, and input is read.
    for (const redirect of ["2>/dev/null", "2>&1", "> /dev/null 2>&1", "< a.ts"])
      expect(written(`cat a.ts ${redirect}`), redirect).toEqual([]);
  });

  it("writes no file for a descriptor, or a comparison, that a parenthesis closes", () => {
    const written = (command: string) =>
      shellStatementCalls(command, "/repo").filter(
        (call) => call.kind === "write" && call.possible !== true,
      );
    expect(written("(ls 2>&1)")).toEqual([]);
    expect(written("((n > 1))")).toEqual([]);
    expect(written("(ls > out.txt)")).toEqual([{ kind: "write", paths: ["/repo/out.txt"] }]);
  });

  it("reads a case branch's name as no command, so what follows is a possible write", () => {
    const branch = (text: string) =>
      shellStatementCalls(`case $x in a) ls;; ${text};; esac`, "/repo");
    // One possible write and nothing else: no read of `docs/a`, and no push.
    expect(branch("cat) rm -rf docs/a")).toEqual([
      { kind: "write", possible: true, paths: expect.arrayContaining(["/repo/docs/a"]) },
    ]);
    expect(branch("git) push origin main")).toEqual([
      { kind: "write", possible: true, paths: expect.any(Array) },
    ]);
  });

  it("keeps what follows a subshell in its statement, so a here-document's names are its own", () => {
    const command = "(python3 -) <<'EOF'\nopen('docs/a.md', 'w')\nEOF";
    expect(shellStatementCalls(command, "/repo")).toEqual([
      { kind: "write", possible: true, paths: expect.arrayContaining(["/repo/docs/a.md"]) },
    ]);
  });

  it("keeps a comment's numbered item in its statement, so its words are no command", () => {
    expect(shellStatementCalls("# 1) git push origin main", "/repo")).toMatchObject([
      { kind: "write", possible: true },
    ]);
  });

  it("reads `sed` editing in place, by any spelling of the option, as a possible write", () => {
    for (const option of ["-i", "-ni", "-I", "--in-place", "--in-place=.bak", "--in-pl"]) {
      const calls = shellStatementCalls(`sed ${option} s/a/b/ docs/a.md`, cwd);
      expect(calls, option).toEqual([
        { kind: "write", paths: expect.arrayContaining(["/repo/docs/a.md"]), possible: true },
      ]);
    }
    // Another long option, and a script alone, leave it a read of its files.
    expect(shellStatementCalls("sed --quiet -n 1,5p docs/a.md", cwd)).toEqual([
      { kind: "read", paths: ["/repo/docs/a.md"] },
    ]);
  });

  it("reads a here-document body the shell passes as written", () => {
    const quoted = 'python3 - <<\'EOF\'\nopen("docs/b.md", "w")\nEOF';
    expect(possible(quoted)[0]).toMatchObject({
      paths: expect.arrayContaining(["/repo/docs/b.md"]),
    });
    // An unquoted delimiter with an expansion in its body: the shell makes it other than written.
    const expanded = 'python3 - <<EOF\nopen("$D/b.md", "w")\nEOF';
    expect(possible(expanded)).toEqual([
      { kind: "write", paths: ["/repo/python3"], possible: true },
    ]);
  });

  it("names nothing the shell or the program may make other than written, and still selects edit rules", () => {
    expect(possible('python3 -c "$CODE"')).toEqual([
      { kind: "write", paths: ["/repo/python3"], possible: true },
    ]);
    expect(possible("prettier --write 'docs/*.md' ~/x 'a?.md'")).toEqual([
      { kind: "write", paths: ["/repo/prettier"], possible: true },
    ]);
    // A statement of punctuation alone names no path, and may still write.
    expect(possible(":")).toEqual([{ kind: "write", paths: [], possible: true }]);
  });

  it("reads an action after a reserved word or inside a subshell (ADR-0989)", () => {
    const commit = [{ kind: "action", action: "commit" }];
    for (const command of [
      "(git commit -m x)",
      "(time git commit -m x)",
      "time -p X=1 git commit -m x",
      "! git commit -m x",
      "{ git commit -m x; }",
    ])
      expect(
        shellStatementCalls(command, cwd).filter((call) => call.kind === "action"),
        command,
      ).toEqual(commit);
    expect(
      shellStatementCalls("if cat a.ts; then git commit -m x; fi", cwd).filter(
        (call) => call.kind !== "write",
      ),
    ).toEqual([{ kind: "read", paths: ["/repo/a.ts"] }, ...commit]);
  });

  it("holds a subshell's `cd` until its closing parenthesis (ADR-0989)", () => {
    expect(shellStatementCalls("(cd /side && git commit -m x); git commit -m y", cwd)).toEqual([
      { kind: "action", action: "commit", directory: "/side" },
      { kind: "action", action: "commit" },
    ]);
    expect(
      shellStatementCalls("cd /a && (cd b && (cd c && cat x) && cat y) && cat z", cwd),
    ).toEqual([
      { kind: "read", paths: ["/a/b/c/x"] },
      { kind: "read", paths: ["/a/b/y"] },
      { kind: "read", paths: ["/a/z"] },
    ]);
    // The file after the `)` is opened by the outer shell, and one before it by the subshell.
    expect(shellStatementCalls("(cd /side && ls > in.txt) > out.txt", cwd)).toEqual([
      { kind: "write", paths: ["/side/in.txt", "/repo/out.txt"] },
    ]);
    // So is one written against the `)`, whose word is the first after it.
    expect(shellStatementCalls("(cd /side && ls)>out.txt", cwd)).toEqual([
      { kind: "write", paths: ["/repo/out.txt"] },
    ]);
  });
});
