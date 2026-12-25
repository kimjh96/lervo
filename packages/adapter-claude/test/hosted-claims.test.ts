import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { claudeClaimAnswer, claudeWriteIntent } from "../src/index.js";

const cwd = "/work/repo";
function shell(command: string) {
  const intent = claudeWriteIntent("Bash", { command }, cwd);
  if (intent === null) throw new Error("A shell call always has an intent.");
  return intent;
}
/** A shell call's intent with each target's path and kind, leaving out the word it came from. */
function bash(command: string) {
  const intent = shell(command);
  return { ...intent, targets: intent.targets.map(({ path, kind }) => ({ path, kind })) };
}
const files = (command: string) => bash(command).targets.map((target) => target.path);

describe("what a Claude Code tool call writes", () => {
  it("reads a file tool's own path, never its content", () => {
    expect(claudeWriteIntent("Edit", { file_path: "src/a.ts", new_string: "x" }, cwd)).toEqual({
      toolClass: "file",
      targets: [{ path: "/work/repo/src/a.ts", kind: "file" }],
      detection: "exact",
    });
    expect(
      claudeWriteIntent("NotebookEdit", { notebook_path: "/work/repo/n.ipynb" }, cwd),
    ).toMatchObject({
      toolClass: "notebook",
      targets: [{ path: "/work/repo/n.ipynb", kind: "file" }],
    });
    expect(claudeWriteIntent("Read", { file_path: "src/a.ts" }, cwd)).toBeNull();
  });

  it("reads the shell forms that plainly write", () => {
    expect(bash("echo hi > out.txt && tee -a log.txt < x").targets).toEqual([
      { path: "/work/repo/out.txt", kind: "file" },
      { path: "/work/repo/log.txt", kind: "file" },
    ]);
    expect(bash("rm -rf build; rmdir dist/a; touch b.txt").targets).toEqual([
      { path: "/work/repo/build", kind: "directory" },
      { path: "/work/repo/dist/a", kind: "directory" },
      { path: "/work/repo/b.txt", kind: "file" },
    ]);
    expect(bash("mv a.ts b.ts | cat; cp x.ts y.ts z/").targets).toEqual([
      { path: "/work/repo/a.ts", kind: "file" },
      { path: "/work/repo/b.ts", kind: "file" },
      { path: "/work/repo/z", kind: "file" },
    ]);
    expect(bash("sed -i 's/$/;/' 'src/my file.ts'").targets).toEqual([
      { path: "/work/repo/src/my file.ts", kind: "file" },
    ]);
    expect(bash("git mv old.ts new.ts && git rm gone.ts").targets).toHaveLength(3);
  });

  it("claims the file written into a new directory, never the directory mkdir makes", () => {
    // A directory claim would overlap every path another conversation holds below it.
    expect(bash("mkdir -p docs/scratch && printf 'x' > docs/scratch/new.md")).toEqual({
      toolClass: "shell",
      targets: [{ path: "/work/repo/docs/scratch/new.md", kind: "file" }],
      detection: "parsed",
    });
    expect(bash("mkdir -p a/b c").targets).toEqual([]);
    expect(bash("rm -r docs/scratch; mv docs/old docs/new").targets).toEqual([
      { path: "/work/repo/docs/scratch", kind: "directory" },
      { path: "/work/repo/docs/old", kind: "file" },
      { path: "/work/repo/docs/new", kind: "file" },
    ]);
  });

  it("claims a redirection's file, never a descriptor it duplicates or closes", () => {
    const claimed = (command: string) => bash(command).targets.map((target) => target.path);
    expect(claimed("pnpm test 2>&1 | tail")).toEqual([]);
    expect(claimed("echo hi >&2")).toEqual([]);
    expect(claimed("exec 3>&-; echo hi 1>&2")).toEqual([]);
    expect(claimed("git log 2>/dev/null")).toEqual([]);
    expect(claimed("pnpm build &>build.log")).toEqual(["/work/repo/build.log"]);
    expect(claimed("pnpm build &>> build.log")).toEqual(["/work/repo/build.log"]);
    expect(claimed("echo a 1>out.txt")).toEqual(["/work/repo/out.txt"]);
    expect(claimed("echo a 2>> err.log")).toEqual(["/work/repo/err.log"]);
    expect(claimed("echo a >|forced.txt")).toEqual(["/work/repo/forced.txt"]);
    expect(claimed("echo a >&both.txt")).toEqual(["/work/repo/both.txt"]);
    expect(bash("pnpm test 2>&1 | tail").detection).toBe("parsed");
  });

  it("ends a subshell's last word at its closing parenthesis (pli_9efa365e)", () => {
    expect(bash("(ls 2>&1)")).toEqual({ toolClass: "shell", targets: [], detection: "parsed" });
    expect(files("if (ls 2>&1); then ls; fi")).toEqual([]);
    expect(files("(ls > out.txt)")).toEqual(["/work/repo/out.txt"]);
    expect(files("( (ls > out.txt) )")).toEqual(["/work/repo/out.txt"]);
    // A redirection after the subshell is the subshell's own.
    expect(files("(ls) > out.txt")).toEqual(["/work/repo/out.txt"]);
    // A quoted or escaped parenthesis is part of the name.
    expect(files("ls > 'a).txt'; ls > b\\).txt")).toEqual([
      "/work/repo/a).txt",
      "/work/repo/b).txt",
    ]);
  });

  it("reads a case branch's name as no command (pli_8da93ca6)", () => {
    const branches = (branch: string) => `case $x in a) ls;; ${branch};; esac`;
    expect(files(`${branches("cd) rm x.txt")}; rm y.txt`)).toEqual(["/work/repo/y.txt"]);
    expect(files(branches("rm) echo done.txt"))).toEqual([]);
    // A subshell closed before the case leaves none open.
    expect(files(`(ls > out.txt); ${branches("rm) echo done.txt")}`)).toEqual([
      "/work/repo/out.txt",
    ]);
  });

  it("reads an arithmetic command's > as a comparison, and two subshells as subshells", () => {
    expect(files("((n > 1)) && ls > out.txt")).toEqual(["/work/repo/out.txt"]);
    expect(files("if ((n > 1)); then ls; fi")).toEqual([]);
    expect(files("((ls > out.txt); ls)")).toEqual(["/work/repo/out.txt"]);
  });

  it("follows a leading cd, claims a glob's directory, and skips /dev", () => {
    expect(bash("cd packages/a && rm src/*.ts 2>/dev/null").targets).toEqual([
      { path: "/work/repo/packages/a/src", kind: "directory" },
    ]);
  });

  it("leaves a relative path after a cd it cannot read unknown (pli_710381cb)", () => {
    const unknown = { toolClass: "shell", targets: [], detection: "undetected" };
    for (const cd of [
      "cd ~/x",
      'cd "$D"',
      "cd `pwd`/x",
      "cd",
      "cd -",
      "cd -P sub",
      "cd sub other",
      "cd none-*",
      "cd ~/x && cd sub",
    ])
      for (const write of ["cat > plan.md", "rm -r src", "sed -i '' s/a/b/ src/*.ts", "ls"])
        expect(bash(`${cd} && ${write}`), `${cd} && ${write}`).toEqual(unknown);
  });

  it("still claims an absolute path after a cd it cannot read, and follows the next one it can", () => {
    expect(bash("cd ~/x && cat a > /work/repo/plan.md && touch b")).toEqual({
      toolClass: "shell",
      targets: [{ path: "/work/repo/plan.md", kind: "file" }],
      detection: "undetected",
    });
    expect(files("touch a && cd $D && touch b && cd /work/repo/sub && touch c")).toEqual([
      "/work/repo/a",
      "/work/repo/sub/c",
    ]);
  });

  it("keeps a cd inside its subshell, and follows one after a reserved word", () => {
    const at = (...names: string[]) => names.map((name) => `/work/repo/${name}`);
    for (const [command, expected] of [
      ["(cd ~/x && touch a)", []],
      ["(cd ~/x && touch a); touch b", at("b")],
      ["(cd sub && touch a) && touch b", at("sub/a", "b")],
      ["(cd sub); (ls; touch b)", at("b")],
      ["(cd sub && (cd deep && touch a) && touch b); touch c", at("sub/deep/a", "sub/b", "c")],
      ["((cd sub; touch a); touch b)", at("sub/a", "b")],
      ["(cd sub && ls > in) > out", at("sub/in", "out")],
      ["(\n  cd sub\n  touch a\n)\ntouch b", at("sub/a", "b")],
      ["(\n  cd sub\n  touch a\n) > out", at("sub/a", "out")],
      ["(cd sub && cat > a <<'EOF'\ntext )\nEOF\n)\ntouch b", at("sub/a", "b")],
      ["cd sub && (cd ~/x; ls) && touch b", at("sub/b")],
      ["{ cd ~/x; touch a; }; touch b", []],
      ["if cd sub; then touch x; fi; touch a", at("sub/x", "sub/a")],
      ["({ cd ~/x; touch a; }); touch b", at("b")],
      ["({ cd sub; touch a; }); touch b", at("sub/a", "b")],
      ["(if cd ~/x; then touch a; fi); touch b", at("b")],
      ["(touch a); for x in 1; do rm b; done", at("a", "b")],
      ["echo '(cd sub' && touch a", at("a")],
    ] as const)
      expect(files(command), command).toEqual(expected);
  });

  it("follows a cd whose glob matches one folder", () => {
    const root = mkdtempSync(resolve(tmpdir(), "lervo-claims-cd-"));
    try {
      mkdirSync(resolve(root, "package-one"));
      const intent = claudeWriteIntent("Bash", { command: "cd package-* && touch a" }, root);
      expect(intent?.targets.map(({ path }) => path)).toEqual([resolve(root, "package-one/a")]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("claims the files a glob in the last segment matches, not their folder (pli_6441dba0)", () => {
    const root = mkdtempSync(resolve(tmpdir(), "lervo-glob-claims-"));
    try {
      mkdirSync(resolve(root, "src"));
      for (const name of ["terminal-a.ts", "terminal-b.ts", "room.ts", ".terminal-hidden.ts"])
        writeFileSync(resolve(root, "src", name), "");
      const paths = (command: string) =>
        claudeWriteIntent("Bash", { command }, root)!.targets.map(({ path, kind }) => [
          path.slice(root.length + 1),
          kind,
        ]);
      expect(paths("sed -i '' 's/a/b/' src/terminal-*.ts")).toEqual([
        ["src/terminal-a.ts", "file"],
        ["src/terminal-b.ts", "file"],
      ]);
      expect(paths("rm src/terminal-[ab].ts src/r?om.ts")).toEqual([
        ["src/terminal-a.ts", "file"],
        ["src/terminal-b.ts", "file"],
        ["src/room.ts", "file"],
      ]);
      // A dot file only when the pattern starts with a dot, as the shell expands it.
      expect(paths("rm src/.terminal-*.ts")).toEqual([["src/.terminal-hidden.ts", "file"]]);
      // Nothing matches, a wildcard in a folder, or a set a pattern cannot read: the folder.
      expect(paths("rm src/none-*.ts")).toEqual([["src", "directory"]]);
      expect(paths("rm */terminal-a.ts")).toEqual([["", "directory"]]);
      expect(paths("rm src/[z-a].ts")).toEqual([["src", "directory"]]);
      // A glob over more than 2,000 files claims their folder instead.
      mkdirSync(resolve(root, "many"));
      for (let index = 0; index <= 2_000; index += 1)
        writeFileSync(resolve(root, "many", `f${index}.ts`), "");
      expect(paths("rm many/*.ts")).toEqual([["many", "directory"]]);
      expect(paths("rm many/f1*.ts")).toHaveLength(1_111);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves what it cannot resolve to the turn's end, and claims nothing for reads", () => {
    expect(bash('rm "$TARGET"')).toEqual({
      toolClass: "shell",
      targets: [],
      detection: "undetected",
    });
    expect(bash("touch ~/notes.txt").detection).toBe("undetected");
    expect(bash("git status && ls -la && git checkout -- src/a.ts")).toEqual({
      toolClass: "shell",
      targets: [],
      detection: "parsed",
    });
  });
});

describe("the pre-tool hook's answer", () => {
  it("speaks only to refuse, so the owner's permission settings still decide the rest", () => {
    expect(claudeClaimAnswer({ decision: "allow" })).toBe("");
    expect(claudeClaimAnswer({ decision: "defer" })).toBe("");
    expect(
      JSON.parse(claudeClaimAnswer({ decision: "deny", reason: "Ciel holds src/a.ts." })),
    ).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Ciel holds src/a.ts.",
      },
    });
  });
});

describe("what an in-place sed or perl edits", () => {
  it("reads BSD sed's separate backup suffix as the suffix, never as the script", () => {
    // Refusals came from `1s/a/b/` read as a path (issue #746).
    expect(files("sed -i '' '1s/a/b/' src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("sed -i .bak 's/x/y/' src/a.ts src/b.ts")).toEqual([
      "/work/repo/src/a.ts",
      "/work/repo/src/b.ts",
    ]);
    expect(files("sed -i.bak 's/x/y/' src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("sed -i 's/x/y/' src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
  });

  it("reads every -e and -f value and long script option as a script", () => {
    expect(files("sed -i '' -e 's/a/b/' -e 's/c/d/' src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("sed -i -f edits.sed src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("sed --in-place --expression='s/a/b/' src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("sed --in-place=.bak --expression 's/a/b/' -- src/a.ts")).toEqual([
      "/work/repo/src/a.ts",
    ]);
    expect(files("sed -ne 's/a/b/p' src/a.ts")).toEqual([]);
  });

  it("reads perl's -e code and attached backup suffix the same way", () => {
    expect(files("perl -pi -e 's/a/b/' -e 's/c/d/' src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("perl -i.bak -pe 's/a/b/' src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("perl -i fix.pl src/a.ts")).toEqual(["/work/repo/src/a.ts"]);
    expect(files("perl -pe 's/a/b/' src/a.ts")).toEqual([]);
  });
});

describe("what a here-document's body is", () => {
  it("is text, so a conflict marker in it is never a redirection", () => {
    // A `>>>>>>> main` line once became the claimed path `>>>>>` (pli_fb978098).
    const command = [
      "cat > notes/merge.md <<'EOF'",
      "<<<<<<< HEAD",
      "ours",
      "=======",
      "theirs",
      ">>>>>>> main",
      "rm -rf src",
      "EOF",
      "touch done.txt",
    ].join("\n");
    expect(bash(command)).toEqual({
      toolClass: "shell",
      targets: [
        { path: "/work/repo/notes/merge.md", kind: "file" },
        { path: "/work/repo/done.txt", kind: "file" },
      ],
      detection: "parsed",
    });
  });

  it("ends at its delimiter, with tabs before it under <<-, and reads a here-string as input", () => {
    expect(files("cat <<-END > a.txt\n\t>>>>>>> x\n\tEND\ntouch b.txt")).toEqual([
      "/work/repo/a.txt",
      "/work/repo/b.txt",
    ]);
    expect(files("cat << EOF > a.txt; tee c.txt <<< hi\n> not-a-file\nEOF")).toEqual([
      "/work/repo/a.txt",
      "/work/repo/c.txt",
    ]);
  });

  it("leaves a redirection operand that looks like an operator to the turn's end", () => {
    expect(bash("echo x >> '>>>>>'")).toEqual({
      toolClass: "shell",
      targets: [],
      detection: "undetected",
    });
  });
});

describe("the word a shell target came from", () => {
  it("is kept on the target, so a refusal can show what was read as a path", () => {
    expect(shell("sed -i '' '1s/a/b/' src/a.ts").targets).toEqual([
      { path: "/work/repo/src/a.ts", kind: "file", operand: "src/a.ts" },
    ]);
    expect(
      claudeWriteIntent("Edit", { file_path: "src/a.ts" }, cwd)?.targets[0],
    ).not.toHaveProperty("operand");
  });
});
