import { describe, expect, it } from "vitest";

import {
  shellConsequentialActions,
  shellExecution,
  shellGitHubUnread,
  shellNamesGitHub,
} from "../src/shell.js";
import { shellStatements } from "../src/shell-statements.js";
import { shellSubstitutions } from "../src/shell-substitutions.js";
import { shellExpansions } from "../src/shell-word-expansions.js";
import { shellRunWords } from "../src/shell-wrappers.js";

const actions = (command: string) =>
  shellExecution(command).statements.flatMap(({ words }) => shellConsequentialActions(words));
const REVIEW = { kind: "action", action: "review", githubPost: true };

describe("what a shell command runs (ADR-0743)", () => {
  it("reads a gh review however another command runs it", () => {
    for (const command of [
      "sh -c 'gh pr review 1 --approve'",
      "bash -lc 'gh pr review 1 --approve'",
      "zsh -o pipefail -c 'gh pr review 1'",
      "bash --command='gh pr review 1'",
      "eval 'gh pr review 1'",
      "eval gh pr review 1",
      "/opt/homebrew/bin/gh pr review 1",
      "/opt/*/bin/gh pr review 1",
      "{gh pr review 1}",
      "env GH_HOST=x gh pr review 1",
      "env -S 'gh pr review' 1",
      "env -u X - gh pr review 1",
      "echo 1 | xargs -I{} gh pr review {}",
      "xargs gh pr review < list",
      "bash <<'EOF'\ngh pr review 1\nEOF",
      "sh <<< 'gh pr review 1'",
      "true & gh pr review 1",
      "echo $(gh pr review 1)",
      "echo `gh pr review 1`",
      'echo "$(gh pr review 1)"',
      "diff <(gh pr review 1) x",
      "cat =(gh pr review 1)",
      // zsh's `=(…)` is a redirection's file too, and a glob qualifier runs its `e` string, after a
      // fixed name as after a pattern, with any delimiter.
      "cat <=(gh pr review 1)",
      "true >=(gh pr review 1)",
      "true 2>=(gh pr review 1)",
      "echo .(e:'gh pr review 1':)",
      "ls a.txt(e:'gh pr review 1':)",
      "ls *(u:root:e[gh\\ pr\\ review\\ 1])",
      "ls *(eX'gh pr review 1'X) > out",
      // Which group zsh reads as qualifiers depends on what follows and on the files there:
      // `""` ends the word, `a=` and `.N` are names a file may have. Lervo reads every group.
      "echo .(e:'gh pr review 1':)\"\"",
      "echo a=(e:'gh pr review 1':)",
      "echo .(N)(e:'gh pr review 1':)",
      "ls x(e:'gh pr review 1':)y",
      "find . -name x -exec gh pr review 1 \\;",
      "command gh pr review 1",
      "timeout 30 gh pr review 1",
      "sudo -u me gh issue comment 1 -b x",
      "nice -n 5 nohup time gh pr review 1",
      "watch -n 5 gh pr review 1",
      "ssh -p 22 host 'gh pr comment 1 -b x'",
      "if true; then gh pr review 1; fi",
      "(gh pr review 1)",
      // In a command's place `(` opens a subshell, whose `|` is a pipe.
      "time (gh pr review 1 | cat)",
      "if (gh pr review 1 | cat); then :; fi",
      "{ gh pr review 1; }",
      "! gh pr review 1",
      "bash -c \"sh -c 'eval gh pr review 1'\"",
    ])
      expect({ command, actions: actions(command) }).toEqual({ command, actions: [REVIEW] });
  });

  it("reads a pull request title a gh api call sets, and one it cannot read", () => {
    expect(actions("gh api -X PATCH repos/o/r/pulls/1 -f title='Bad title'")).toEqual([
      { kind: "action", action: "pull_request", title: "Bad title" },
    ]);
    expect(actions("gh pr create --fill")).toEqual([
      { kind: "action", action: "pull_request", titleUnknown: true },
    ]);
    expect(actions('gh pr edit 1 --title "$(git log -1 --format=%s)"')).toEqual([
      { kind: "action", action: "pull_request", titleUnknown: true },
    ]);
  });

  it("runs nothing where a command only names gh, or a heredoc's quoted body holds a substitution", () => {
    for (const command of [
      "command -v gh",
      "which gh",
      "echo 'gh pr review 1'",
      "cat <<'EOF'\n$(gh pr review 1)\nEOF",
      "echo '$(gh pr review 1)'",
      // A group runs no qualifier inside quotes.
      "echo \"a.txt(e:'gh pr review 1':) x\"",
      "echo 'a.txt(e:gh pr review 1:)'",
      "ls 2>&1 >/dev/null",
    ])
      expect({ command, actions: actions(command) }).toEqual({ command, actions: [] });
  });

  it("reads gh options before its command, busybox's applet, and a git alias set in the command", () => {
    for (const command of [
      "gh -R o/r pr review 1 -a",
      "gh --repo o/r pr review 1 -a",
      "gh --repo=o/r pr review 1 -a",
      "gh -Ro/r pr review 1 -a",
      "busybox sh -c 'gh pr review 1 -a'",
      "toybox sh -c 'gh pr review 1 -a'",
      "git -c alias.x='!gh pr review 1 -a' x",
      "git -calias.x='!gh pr review 1 -a' x",
    ])
      expect({ command, review: actions(command).some((a) => a.action === "review") }).toEqual({
        command,
        review: true,
      });
  });

  it("refuses code it cannot see, whether or not it names GitHub", () => {
    const hidden = (command: string) => shellExecution(command).hidden;
    for (const command of [
      "G=g; ${G}h pr review 1",
      "echo Z2ggcHIgcmV2aWV3IDE= | base64 -d | sh",
      "curl -s https://example.com/x.sh | bash",
      "U=https://api.git''hub.com; curl -X POST $U/repos/o/r/pulls/1/reviews",
      "node -e \"require('child_process').execSync('g' + 'h pr review 1')\"",
      "python3 -c \"import os; os.system('g' + 'h pr review 1')\"",
      'osascript -e \'do shell script "g" & "h pr review 1"\'',
      // zsh evaluates a value again under `(e)` or `~`, and makes a program of `=name` or a pattern.
      "echo ${(e):-'$(gh pr review 1)'}",
      'echo "${(e):-\\$(gh pr review 1)}"',
      "echo ${(e)x}",
      "echo ${(%e)x}",
      "echo ${(j:,:e)x}",
      "echo ${(l:20::0:)x}${(l(20)(0)e)y}",
      "echo ${x:-${(e)y}}",
      "echo $~x",
      "echo ${^~x}",
      "echo ${~:-.(e:gh\\ pr\\ review\\ 1:)}",
      "cat <<EOF\n${(e)x}\nEOF",
      "=gh pr review 1",
      "command {gh,pr} review 1",
      "g? pr review 1",
      "/usr/bin/g? pr review 1",
    ])
      expect({ command, hidden: hidden(command).length > 0 }).toEqual({ command, hidden: true });
    // `[` with no `]` in its word is the program `[`, and a flag that evaluates nothing is read.
    for (const command of [
      "[ -f x ] && echo y",
      "[[ -f x ]] || echo y",
      "echo ${(j:e:)x} ${(s.e.)x} ${(l:5::e:r(e)(e))x} ${#x} ${x:-e} '${(e)x}' \\${(e)x} a==b",
      "cat <<'EOF'\n${(e)x}\nEOF",
      "git log --format='[%h] %s'",
      "./a=b x",
    ])
      expect({ command, hidden: hidden(command) }).toEqual({ command, hidden: [] });
    expect(shellGitHubUnread("G=g; ${G}h pr review 1")).toBe("G=g; ${G}h pr review 1");
    // Code in a file is repository code, not the call's: Lervo does not read it, and a rule
    // about GitHub does not refuse it.
    for (const command of [
      "sh < scripts/release.sh",
      "bash scripts/release.sh",
      "source scripts/env.sh",
      ". scripts/env.sh",
      "make review",
      "python3 < scripts/x.py",
      "node -e 'console.log(1)'",
      'curl -X POST -H "Authorization: Bearer $TOKEN" https://example.com/hook',
      "git -c core.pager=cat log",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
  });

  it("refuses another language's code an expansion makes, and reads code the shell keeps", () => {
    const hidden = (command: string) => shellExecution(command).hidden.length > 0;
    for (const command of [
      'python3 -c "$CODE"',
      "python3 -c $CODE",
      'python3 -c "$(cat x.py)"',
      "python3 -c `cat x.py`",
      "python3 -c $'\\x67h'",
      'node -e "$C"',
      'perl -e "$C"',
      'ruby -e "${C}"',
      'python3 <<<"$C"',
      "python3 <<< $C",
      "python3 <<EOF\n$C\nEOF",
      "python3 <<EOF\nprint(`cat x`)\nEOF",
      'awk "$P" f',
      'awk "{print $1}" f',
      'gawk -e "$P" f',
      'gawk -e "{print $1}" f',
      "python3 -c \"print('$X')\"",
      'node -e "f($C)"',
      "env -S 'python3 -c ${X}'",
      'git-filter-repo --commit-callback="$C"',
      "git-filter-repo --name-callback='return 1' --email-callback=\"return $x\"",
      "env -S \"perl -e '$X'\"",
      "echo x | xargs -I{} python3 -c {} '${xargs}'",
      "echo x | xargs -I{} python3 -c {}",
    ])
      expect({ command, hidden: hidden(command) }).toEqual({ command, hidden: true });
    for (const command of [
      "perl -e '$x=1'",
      "awk '{print $1}' f",
      "awk -v x=\"$Y\" '{print x}' f",
      'awk -F: "{print \\$1}" f',
      'python3 -c "print(\\$x)"',
      "python3 <<'EOF'\nimport os\nprint(\"$HOME\")\nEOF",
      'python3 <<E"OF"\n$C\nEOF',
      'python3 <<EOF\nprint("\\$x costs $ 5")\nEOF',
      "node -e 'console.log([1, 2].map((x) => x * 2))'",
      "git-filter-repo --commit-callback='print(1)'",
      "node '$x.js'",
      "git-filter-repo --name-callback='return 1' --email-callback='return $x'",
      "env -S \"perl -e '\\$x=1'\"",
      "perl <<<'$x=1'",
      'awk -f a.awk "in-$D.txt"',
      "node -\\[r\\] a.js",
      "find . -exec sh -c x \\; -exec perl -e '$x' \\;",
    ])
      expect({ command, hidden: hidden(command) }).toEqual({ command, hidden: false });
  });

  it("keeps the text it cannot read as statements, and finds what in it names GitHub", () => {
    const unread = (command: string) => shellGitHubUnread(command);
    expect(unread("python3 -c \"import os; os.system('gh pr review 1')\"")).toBe(
      "python3\n-c\nimport os; os.system('gh pr review 1')",
    );
    for (const command of [
      "G=gh; $G pr review 1",
      "echo 'gh pr review 1' | sh",
      "printf 'gh pr review 1' | python3",
      "curl -X POST https://api.github.com/repos/o/r/pulls/1/reviews -d '{}'",
      "gh rv 1",
      "f() { gh pr review 1; }; f",
      "tmux new 'gh pr review 1'",
      "make GH=gh review",
      "GH=/usr/bin/gh make review",
      "tool --runner=gh review",
      "node <<'EOF'\nrequire('child_process').execSync('gh pr review 1')\nEOF",
    ])
      expect({ command, unread: unread(command) }).not.toEqual({ command, unread: null });
    for (const command of [
      "curl -L https://github.com/x/y/archive.tar.gz",
      "gh pr view 1 --json body | python3 -c 'import json,sys; print(1)'",
      "git commit -m 'fix gh parsing'",
      "grep -rn gh src",
      "brew install gh",
      "python3 scripts/x.py",
      "ghostty --version",
    ])
      expect({ command, unread: unread(command) }).toEqual({ command, unread: null });
    // Text more than four scripts deep is not followed but kept whole, as code Lervo did not see.
    let deep = "ls";
    for (let level = 0; level < 6; level += 1) deep = `sh -c '${deep.replaceAll("'", "'\\''")}'`;
    expect(shellExecution(deep).hidden).toEqual(["sh -c 'ls'"]);
    expect(shellGitHubUnread(deep)).toBe("sh -c 'ls'");
  });

  it("names GitHub by the word gh, a path's file name gh, or github", () => {
    for (const text of ["gh pr", "/usr/bin/gh", "x;gh", "GitHub", "api.github.com"])
      expect({ text, names: shellNamesGitHub(text) }).toEqual({ text, names: true });
    for (const text of ["ghostty", "high", "gh-pages", "sigh", "x.gh"])
      expect({ text, names: shellNamesGitHub(text) }).toEqual({ text, names: false });
  });

  it("refuses a file the same call writes and then runs, and a program it copies or links", () => {
    for (const command of [
      "printf 'gh pr review 1 --approve' > /tmp/x.sh && sh /tmp/x.sh",
      "cat > /tmp/x.sh <<'EOF'\ngh pr review 1\nEOF\nbash /tmp/x.sh",
      "echo 'gh pr review 1' >> x.sh; source x.sh",
      "echo 'gh pr review 1' | tee x.sh >/dev/null; . ./x.sh",
      "printf 'gh pr review 1' > x.sh; sh < x.sh",
      "printf 'gh pr review 1' > x.py; python3 x.py",
      "ln -s $(command -v gh) /tmp/g && /tmp/g pr review 1 --approve",
      "cp $(which gh) ./hh; ./hh pr review 1 --approve",
      "cp $(which gh) ~/bin/hh && hh pr review 1",
      // Code in another language may write the file it then runs.
      "python3 -c \"open('x.sh','w').write('g'+'h pr review 1')\"; sh x.sh",
      'node -e \'require("fs").writeFileSync("hh", "")\' && ./hh pr review 1',
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
    // A script the repository holds, a program found by name, and a file the call only reads,
    // or runs before any code that could write it, stay the repository's.
    for (const command of [
      "bash scripts/release.sh > out.log",
      "pnpm build && test -f dist/x.js",
      "python3 scripts/x.py | python3 -c 'import json, sys; json.load(sys.stdin)'",
      "chmod +x scripts/x.sh && ./scripts/x.sh",
      "cat x.sh && sh x.sh",
      "mkdir -p build && cd build && cmake ..",
    ])
      expect({ command, hidden: shellExecution(command).hidden }).toEqual({ command, hidden: [] });
  });

  it("reads the command after lervo's -- as one it runs, not files it writes", () => {
    // The release skill's wait, handed to Lervo, is the repository's script: it was refused as
    // code the call wrote, since every word of `lervo` was taken for a file it writes.
    for (const command of [
      "lervo work wait --run -- .agents/skills/deploy-lervo-release/scripts/wait-release.sh pr 1529",
      "lervo work wait pli_1 --run --within 90m -- bash scripts/x.sh pr 1",
      "cd /x && lervo work wait --run -- ./scripts/x.sh",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
    // A script the same call writes is still its own code when Lervo runs it, by path or by shell.
    for (const command of [
      "printf 'gh pr create --title bad' > x.sh && lervo work wait --run -- ./x.sh",
      "printf 'gh pr create --title bad' > x.sh; lervo work wait --run -- sh x.sh",
      "cat > /tmp/w.sh <<'EOF'\ngh pr create --title bad\nEOF\nlervo work wait --run -- /tmp/w.sh",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
    // Words before `--` are still files `lervo` may write.
    expect(shellExecution("lervo x out.sh -- true; ./out.sh").hidden).toEqual(["out.sh"]);
    // The command is cut at lervo's first `--`; a later `--` is the command's own.
    for (const command of [
      "lervo work wait --run -- scripts/x.sh -- --flag",
      "lervo work wait --run -- pnpm run x -- --flag",
    ])
      expect({ command, hidden: shellExecution(command).hidden }).toEqual({ command, hidden: [] });
    // The run is cut there too, so a script the call writes is still seen when it takes its own `--`.
    for (const command of [
      "printf 'gh pr create --title bad' > x.sh && lervo work wait --run -- ./x.sh -- --flag",
      "printf 'gh pr create --title bad' > x.sh; lervo work wait --run -- sh x.sh -- y",
    ])
      expect({ command, refused: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        refused: true,
      });
    // A lervo call with no `--` runs nothing of its own.
    expect(shellExecution("lervo work list --json").hidden).toEqual([]);
    // Words that run words have no end of their own: past the depth Lervo reads, they are hidden.
    const nested = "lervo a -- lervo b -- lervo c -- lervo d -- lervo e -- lervo f -- true";
    expect(shellExecution(nested).hidden).toEqual(["lervo f -- true"]);
    // Only lervo's words are cut: another program's operand after `--` is still a file it writes.
    expect(shellExecution('cp "$(which gh)" -- ./hh && ./hh pr review 1').hidden).not.toEqual([]);
  });

  it("reads no file a gh read writes, nor the repository or host a gh option names", () => {
    // A check watch handed to Lervo was refused as hidden code: `--repo kimjh96/lervo` was read as
    // a file `lervo` the call wrote, and the `lervo` statement as one running it.
    for (const command of [
      "lervo work wait --run -- gh pr checks 1539 --repo kimjh96/lervo --watch",
      "lervo work wait pli_x --run --within 90m -- gh pr checks 1539 --repo kimjh96/lervo --watch --fail-fast 2>&1 | tail -3",
      "gh -R kimjh96/lervo pr view 1 && lervo work list",
      "gh pr view 1 --json title kimjh96/lervo && ./lervo",
      "lervo work wait --run -- gh pr create --repo kimjh96/lervo --title x",
      "gh pr edit 1 -R o/lervo --title x; gh --hostname h/lervo pr merge 1; lervo work list",
      // A repository or endpoint named as an operand is a name too, whatever the command sends.
      "gh repo set-default kimjh96/lervo && lervo work list",
      "gh repo edit kimjh96/lervo --enable-auto-merge && lervo work list",
      "gh repo sync kimjh96/lervo && lervo work list",
      "gh api -X PATCH repos/kimjh96/lervo -f delete_branch_on_merge=true && lervo work list",
      "gh issue close 1 -c lervo && lervo work list",
      // A fork or a new repository that is not cloned writes no file, and a checkout writes the
      // repository's own files under the branch it names, by its command or gh's alias `co`.
      "gh repo fork kimjh96/lervo --clone=false && lervo work list",
      "gh repo fork kimjh96/lervo --clone --clone=false && lervo work list",
      "gh repo fork kimjh96/lervo -- --clone && lervo work list",
      "gh repo create kimjh96/lervo --private && lervo work list",
      "gh repo create kimjh96/lervo -c=false --private && lervo work list",
      "gh pr checkout 1568 -b orin/lervo && lervo work list",
      "gh co 1568 -b orin/lervo && lervo work list",
      "gh pr checkout 1 -b lervo && ./lervo",
      "gh issue develop 1 -n lervo --checkout && ./lervo",
    ])
      expect({ command, hidden: shellExecution(command).hidden }).toEqual({ command, hidden: [] });
    // A gh command that may write a file still writes each other operand, and `--repo` is gh's alone:
    // a clone, a download, a codespace copy, a checkout, an alias or extension, and a subcommand
    // Lervo does not know of a command that has one.
    for (const command of [
      "gh release download v1 -O ./lervo && ./lervo",
      "gh release download v1 -p lervo && ./lervo",
      "gh repo clone o/x lervo && ./lervo",
      "gh repo clone o/lervo && lervo work list",
      "gh repo fork o/lervo --clone && lervo work list",
      "gh repo fork o/lervo --clone=false --clone=true && lervo work list",
      "gh gist clone 1 lervo && ./lervo",
      "gh run download 1 -R o/x -n lervo && ./lervo",
      "gh codespace cp remote:x ./lervo && ./lervo",
      "gh repo create o/lervo --clone && lervo work list",
      "gh repo create o/lervo -c --private && lervo work list",
      "gh repo create o/lervo -cd x && lervo work list",
      "gh attestation download ./lervo -R o/x && ./lervo",
      "gh extension create lervo && ./lervo",
      "gh ext install o/lervo && lervo work list",
      "gh extensions upgrade lervo && ./lervo",
      "gh copilot -p lervo && ./lervo",
      "gh repo grab o/lervo && lervo work list",
      "gh lervo-ext o/lervo && lervo work list",
      "tool --repo o/lervo && ./lervo",
      // Only `gh`'s words are read as gh's: another program handed them writes its operands.
      "cp pr view ./lervo && ./lervo",
      "cp repo fork ./lervo && ./lervo",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
  });

  it("reads what a queue, xargs, or ssh runs from its input, and refuses what it cannot see", () => {
    for (const command of [
      "at now <<< 'gh pr review 1'",
      "batch <<'EOF'\ngh pr review 1\nEOF",
      "ssh host <<< 'gh pr review 1'",
      "lervo work wait x --run -- gh pr review 1",
    ])
      expect({ command, actions: actions(command) }).toEqual({ command, actions: [REVIEW] });
    for (const command of [
      "printf '%s' gh | xargs -I@ @ pr review 1",
      "echo pr | xargs gh",
      "echo 'gh pr review 1' | at now",
      "echo 'gh pr review 1' | parallel",
      "echo 'gh pr review 1' | ssh host",
      "gh $C review 1",
      "gh pr $(echo review) 1",
      "gh api repos/o/r/pulls/$N/reviews -f event=APPROVE",
      "gh api -X POST $ENDPOINT",
      'gh api graphql -f query="$Q"',
      'gh api graphql -f query="$(cat q.graphql)"',
      "gh api graphql --input body.json",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
    for (const command of [
      "gh api repos/o/r/pulls/$N",
      "gh api graphql -f query='query($n:Int!){viewer{login}}' -F n=$N",
      "gh api graphql -F query=@q.graphql",
      "printf '%s\\n' a b | xargs -I{} echo {}",
      "at -f job.sh now",
      "parallel echo ::: a b",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
  });

  it("reads a program it does not model as running what its words or input name", () => {
    for (const command of [
      "vim -c '!gh pr review 1' -c q",
      "http POST https://api.github.com/repos/o/r/pulls/1/reviews event=APPROVE",
      "sqlite3 db '.shell gh pr review 1'",
      "script -q -c 'gh pr review 1' /dev/null",
      "alias r='gh pr review 1'",
      "git -c core.pager='gh pr review 1' log",
      "expect <<'EOF'\nspawn gh pr review 1\nEOF",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).not.toEqual({
        command,
        unread: null,
      });
    for (const command of [
      "cat notes/gh-pages.md",
      "jq .gh x.json",
      "mkdir gh && ls gh",
      "curl https://api.github.com/repos/o/r",
      "vim README.md",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
  });

  it("keeps a statement of assignments alone, with no words it runs", () => {
    expect(shellExecution("D=~/orca").statements).toEqual([{ words: [], written: ["D=~/orca"] }]);
  });
});

describe("the statements a shell command splits into (ADR-0761)", () => {
  it("keeps a group zsh reads as a glob in its word, and splits a subshell at its pipe", () => {
    const split = (command: string) => shellStatements(command).map(({ words }) => words);
    expect(split("npm run build --s(c|x)r=./s.sh")).toEqual([
      ["npm", "run", "build", "--s(c|x)r=./s.sh"],
    ]);
    expect(split("echo (a | b) c")).toEqual([["echo", "(a | b)", "c"]]);
    expect(split("prin(t|x) y")).toEqual([["prin(t|x)", "y"]]);
    expect(split("time (a | b)")).toEqual([["time", "(a"], ["b)"]]);
    expect(split("( (a | b) )")).toEqual([
      ["(", "(a"],
      ["b)", ")"],
    ]);
    expect(split("x && (a | b)")).toEqual([["x"], ["(a"], ["b)"]]);
  });

  it("records which words and bodies the shell may make other than they are written", () => {
    const [words] = shellStatements(
      String.raw`echo '$x' "$x" "\$x" $x b* '*' {a,b} $'g' "$" $ "a\qb" "\`"`,
    );
    expect(words).toEqual({
      words: [
        "echo",
        "$x",
        "$x",
        "$x",
        "$x",
        "b*",
        "*",
        "{a,b}",
        "$g",
        "$",
        "$",
        String.raw`a\qb`,
        "`",
      ],
      expanded: [
        false,
        false,
        true,
        false,
        true,
        true,
        false,
        true,
        true,
        false,
        false,
        false,
        false,
      ],
    });
    const bodies = shellStatements(
      "cat <<EOF\n$x\nEOF\ncat <<'EOF'\n$x\nEOF\ncat <<EOF\n\\$x costs $ 5\nEOF",
    ).map(({ expandedBodies }) => expandedBodies);
    expect(bodies).toEqual([[true], [false], [false]]);
    const [written] = shellStatements(`f --a='$x' --b="$y" 'q $z' "w $v"`);
    const made = shellExpansions(written!);
    expect(
      ["$x", "$y", "q", "$z", "w", "$v", "$x\n$x", "$x\n$y", "$x\nnot written", "plain", "$u"].map(
        made,
      ),
    ).toEqual([false, true, false, true, true, true, false, true, true, false, true]);
    expect(shellStatements('echo \\* "a\\\nb"')).toEqual([
      { words: ["echo", "*", "ab"], expanded: [false, false, false] },
    ]);
  });
});

describe("the commands a shell command runs inside its words (ADR-0743)", () => {
  it("finds substitutions, outermost first, where the shell runs them", () => {
    expect(shellSubstitutions("echo $(a $(b)) `c` <(d) >(e)")).toEqual(["a $(b)", "c", "d", "e"]);
    expect(shellSubstitutions("echo \"$(a)\" '$(b)' \\$(c) $((1 + 2))")).toEqual(["a"]);
    expect(shellSubstitutions("cat <<EOF\n'$(a)'\nEOF\ncat <<'EOF'\n$(b)\nEOF\n$(c)")).toEqual([
      "a",
      "c",
    ]);
    expect(shellSubstitutions('cat <<-"END"\n\t$(a)\n\tEND\n$(b)')).toEqual(["b"]);
    expect(shellSubstitutions("echo $(unclosed")).toEqual(["unclosed"]);
    // zsh's `=(…)` at a word's start runs its command into a file; `a=(…)` is an array.
    expect(shellSubstitutions("diff =(a) x;=(b) a=(c d) '=(e)'")).toEqual(["a", "b"]);
    expect(shellSubstitutions("cat <=(a) >=(b) 2>=(c)")).toEqual(["a", "b", "c"]);
    // A glob qualifier's `e` string, with its quotes removed, and its `+` command's name.
    expect(shellSubstitutions("ls *(e{'a b'}) *(+f) *(+'g'h.)")).toEqual(["a b", "f", "gh"]);
    expect(shellSubstitutions('ls *(e:"a \\$x \\q":)')).toEqual(["a $x \\q"]);
    // A group zsh may read as qualifiers anywhere in a word, as `.(N)(e:a:)` where `.N` is a file.
    expect(shellSubstitutions("ls x(e:a:)y .(N)(e:b:) a=(e:c:)")).toEqual(["a", "b", "c"]);
    expect(shellSubstitutions("ls f() $((x+1)) (e:b:) '*(e:c:)' \"*(e:d:) x\"")).toEqual([]);
    expect(shellSubstitutions("cat <<EOF\n*(e:a:)\nEOF")).toEqual([]);
  });
});

describe("the command a statement runs past what starts it (ADR-0743)", () => {
  it("reads past keywords, groups, wrappers, and a program's directory", () => {
    expect(shellRunWords(["/usr/local/bin/gh", "pr"])).toEqual(["gh", "pr"]);
    expect(shellRunWords(["env", "-C", "/x", "A=1", "--", "gh"])).toEqual(["gh"]);
    expect(shellRunWords(["timeout", "-s", "KILL", "30", "gh"])).toEqual(["gh"]);
    expect(shellRunWords(["sudo", "-u", "me", "X=1", "gh"])).toEqual(["gh"]);
    // What xargs reads is text Lervo cannot see: it fills the replace string, or follows the command.
    expect(shellRunWords(["xargs", "-n", "1", "gh"])).toEqual(["gh", "${xargs}"]);
    expect(shellRunWords(["xargs", "-I@", "@", "pr", "review"])).toEqual([
      "${xargs}",
      "pr",
      "review",
    ]);
    expect(shellRunWords(["xargs", "-I", "{}", "gh", "pr", "review", "{}"])).toEqual([
      "gh",
      "pr",
      "review",
      "${xargs}",
    ]);
    expect(shellRunWords(["xargs", "-i", "gh", "pr", "{}"])).toEqual(["gh", "pr", "${xargs}"]);
    expect(shellRunWords(["xargs", "--replace=R", "gh", "R"])).toEqual(["gh", "${xargs}"]);
    expect(shellRunWords(["xargs", "-J", "%", "gh", "%"])).toEqual(["gh", "${xargs}"]);
    expect(shellRunWords(["while", "(gh", "x"])).toEqual(["gh", "x"]);
    expect(shellRunWords(["command", "-p", "gh"])).toEqual(["gh"]);
    expect(shellRunWords(["command", "-V", "gh"])).toEqual([]);
    expect(shellRunWords(["A=1"])).toEqual([]);
    expect(shellRunWords(["./"])).toEqual(["./"]);
  });
});

describe("a file an earlier call wrote (ADR-0761)", () => {
  const script = (content: string | null, path = false) => [{ name: "r.sh", path, content }];

  it("reads what an earlier call wrote where a later call runs it", () => {
    const earlier = script("gh pr review 7 --approve");
    for (const command of ["sh r.sh", "bash ./r.sh", "./r.sh", "source r.sh", "sh < r.sh"])
      expect(
        shellExecution(command, earlier).statements.flatMap(({ words }) =>
          shellConsequentialActions(words),
        ),
        command,
      ).toContainEqual(REVIEW);
    expect(shellGitHubUnread("sh r.sh", earlier)).toBeNull();
    expect(actions("sh r.sh")).toEqual([]);
  });

  it("reads the earlier file after the statement that runs it", () => {
    const { statements } = shellExecution("sh r.sh && echo done", script("gh pr view 7"));
    expect(statements.map(({ words }) => words[0])).toEqual(["sh", "gh", "echo"]);
  });

  it("reads a file that runs itself as its #! line says", () => {
    const python = script("#!/usr/bin/env python3\nimport subprocess\nsubprocess.run(['gh'])");
    expect(shellGitHubUnread("./r.sh", python)).not.toBeNull();
    expect(shellExecution("./r.sh", python).statements).toHaveLength(1);
    const bash = script("#!/usr/bin/env bash\ngh pr review 7");
    expect(
      shellExecution("./r.sh", bash).statements.flatMap(({ words }) =>
        shellConsequentialActions(words),
      ),
    ).toContainEqual(REVIEW);
  });

  it("keeps a file whose text the earlier call did not show as hidden", () => {
    const copied = [{ name: "hh", path: true, content: null }];
    expect(shellGitHubUnread("./hh pr review 7", copied)).toBe("hh pr review 7");
    expect(shellGitHubUnread("./hh pr review 7")).toBeNull();
  });

  it("does not take a file run by name as an earlier file written by name", () => {
    expect(shellExecution("r.sh", script("gh pr review 7")).statements).toHaveLength(1);
  });

  it("reads each earlier file once", () => {
    const { statements } = shellExecution("sh r.sh; sh r.sh", script("gh pr view 7"));
    expect(statements.filter(({ words }) => words[0] === "gh")).toHaveLength(1);
  });
});

describe("the files a command surely writes (ADR-0761)", () => {
  const written = (command: string) => shellExecution(command).written;

  it("keeps the text a command shows it writes", () => {
    expect(written("printf 'gh pr review 7 -a' > r.sh")).toEqual([
      { name: "r.sh", path: false, content: "gh pr review 7 -a" },
    ]);
    expect(written("echo -e 'a\\nb' > ./r.sh")).toEqual([
      { name: "r.sh", path: true, content: "a\nb" },
    ]);
    expect(written("cat > r.sh <<'X'\ngh pr review 7\nX")[0]?.content).toBe("gh pr review 7");
    expect(written("tee r.sh <<< 'gh pr review 7'")[0]?.content).toBe("gh pr review 7");
  });

  it("writes a file without its text where the command does not show it", () => {
    expect(written("printf '%s' x > r.sh")[0]?.content).toBeNull();
    expect(written("cat a > r.sh")[0]?.content).toBeNull();
    expect(written("cp a b")).toEqual([{ name: "b", path: false, content: null }]);
    expect(written("curl -o f https://x")).toEqual([{ name: "f", path: false, content: null }]);
    for (const command of [
      "sed -i s/a/b/ r.sh",
      "sed -i -e s/a/b/ r.sh",
      "sed --in-place --expression=s/a/b/ r.sh",
      "perl -pi -e s/a/b/ r.sh",
    ])
      expect(written(command), command).toEqual([{ name: "r.sh", path: false, content: null }]);
  });

  it("writes nothing a program only reads or a script it runs", () => {
    expect(written("node scripts/x.mjs")).toEqual([]);
    expect(written("sh r.sh")).toEqual([]);
    expect(written("echo hi >&2; echo hi > /dev/null")).toEqual([]);
  });
});
