import { describe, expect, it } from "vitest";

import { shellConsequentialActions, shellExecution, shellGitHubUnread } from "../src/shell.js";
import { gitExtCommand } from "../src/shell-git-code.js";
import { shellRunAssignments } from "../src/shell-wrappers.js";

const reviews = (command: string) =>
  shellExecution(command)
    .statements.flatMap(({ words }) => shellConsequentialActions(words))
    .some((action) => action.kind === "action" && action.action === "review");
const refused = (command: string) => shellGitHubUnread(command) !== null;

describe("what a program runs through an option, a subcommand, or a variable (ADR-0761)", () => {
  it("reads the commands git runs from its options and subcommands as statements", () => {
    for (const command of [
      "git rebase -x 'gh pr review 1 --approve' HEAD~1",
      "git rebase --exec='gh pr review 1 --approve' HEAD~1",
      "git rebase -i --exec 'gh pr review 1' main",
      "git bisect run gh pr review 1 --approve",
      "git submodule foreach 'gh pr review 1 --approve'",
      "git submodule foreach --recursive 'gh pr review 1'",
      "git difftool -x 'gh pr review 1' HEAD",
      "git difftool --extcmd='gh pr review 1' HEAD",
      "git filter-branch --tree-filter 'gh pr review 1' HEAD",
      "git filter-branch --msg-filter 'gh pr review 1'",
      "git -C repo rebase -x 'gh pr review 1' HEAD~1",
      "git config alias.x '!gh pr review 1 --approve' && git x",
      "git config --global alias.x '!gh pr review 1'",
      "git grep -O'gh pr review 1' x",
      "git push --receive-pack='gh pr review 1' origin",
      "man -P 'gh pr review 1' ls",
      "man --pager='gh pr review 1' ls",
      "ag --pager 'gh pr review 1' x",
      "brew bundle exec gh pr review 1",
      "brew sh --cmd='gh pr review 1'",
    ])
      expect({ command, review: reviews(command) }).toEqual({ command, review: true });
  });

  it("refuses a value or a variable that names gh as a command git or another program runs", () => {
    for (const command of [
      "GIT_EDITOR='gh pr review 1 --approve; true' git commit",
      "env GIT_EDITOR='gh pr review 1' git commit",
      "sudo GIT_EDITOR='gh pr review 1' git commit",
      "GIT_SSH_COMMAND='gh pr review 1' git fetch",
      "PAGER='gh pr review 1' git log",
      "export GIT_PAGER='gh pr review 1'; git log",
      "declare -x GIT_PAGER='gh pr review 1'",
      "P='gh pr review 1'",
      "read -r P <<< 'gh pr review 1'",
      "printf -v P 'gh pr review 1'",
      "git config core.pager 'gh pr review 1'",
      "git -c core.sshCommand='gh pr review 1' fetch",
      "rg --pre gh x",
      "brew ruby -e 'system(\"gh pr review 1\")'",
    ])
      expect({ command, refused: refused(command) }).toEqual({ command, refused: true });
  });

  it("refuses a command or a configuration an expansion sets, which could be gh", () => {
    for (const command of [
      'P=$(printf %s%s g h); GIT_EDITOR="$P pr review 1" git commit',
      'export GIT_PAGER="$P"',
      'git -c core.pager="$P" log',
      'git config core.pager "$P"',
      'git rebase -x "$P" HEAD~1',
      "git bisect run $P",
      "rg --pre ./$P x",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
  });

  it("refuses a hook, a Makefile, a package, or a configuration the same call writes and then runs", () => {
    for (const command of [
      "printf 'gh pr review 1' > .git/hooks/pre-commit && git commit -m x",
      "printf 'all:\\n\\tgh pr review 1' > Makefile && make",
      "printf 'all:\\n\\tgh pr review 1' > x.mk && make -f x.mk",
      'jq \'.scripts.x="g"+"h pr review 1"\' package.json > p && mv p package.json && npm run x',
      "printf '[alias]\\nx=!g''h pr review 1' > .git/config && git x",
      "printf '[alias]\\nx=!g''h' > c && git -c include.path=c x",
      "printf '[alias]\\nx=!g''h' > c && GIT_CONFIG_GLOBAL=c git x",
      "printf 'g''h pr review 1' > ed.sh && chmod +x ed.sh && GIT_EDITOR=./ed.sh git commit",
      "printf 'g''h pr review 1' > d/git-x && git --exec-path=d x",
      "printf 'g''h pr review 1' > pre && rg --pre ./pre x",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
  });

  it("leaves git, make, a package manager, and a search alone where nothing they run is the call's", () => {
    for (const command of [
      "git commit -m 'fix gh parsing'",
      "git commit -m 'x=gh'",
      "git -c core.pager=cat log",
      "git -c user.name=me commit -m x",
      "git rebase -i HEAD~3",
      "git rebase -x 'pnpm test' HEAD~3",
      "git config user.name me",
      "git add package.json && git commit -m x && pnpm i",
      "git add Makefile && make",
      "git submodule update --init",
      "git bisect run pnpm test",
      "make review",
      "pnpm build && test -f dist/x.js",
      "brew install gh",
      "brew bundle",
      "grep -rn gh src",
      "rg -n gh src",
      "man git",
      "D=~/orca",
      "EDITOR=vim git commit",
      "GIT_PAGER=cat git log",
      "export PATH=$PATH:/opt/bin",
      "cat Makefile && make",
      "printf '[core]' > config && git log",
      "MSG=done; echo $MSG",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
  });

  it("reads a command a variable or a git value names as the shell git hands it to reads it", () => {
    for (const command of [
      "GIT_EDITOR='g\"\"h pr review 1; true' git commit",
      "GIT_EDITOR=\"g''h pr review 1; true\" git commit",
      "GIT_SEQUENCE_EDITOR='g\"\"h pr review 1' git rebase -i HEAD~1",
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.editor GIT_CONFIG_VALUE_0='g\"\"h pr review 1' git commit",
      "git -c core.editor='g\"\"h pr review 1; true' commit",
      "git config core.editor 'g\"\"h pr review 1' && git commit",
      "git -c protocol.ext.allow=always ls-remote 'ext::gh pr review 1'",
      "git fetch 'ext::gh pr review 1'",
      "git remote add o 'ext::gh pr review 1' && git fetch o",
      "git config remote.o.url 'ext::gh pr review 1'",
      // `sh -c` unquotes what git's `ext::` words pass it, so the value's text hides `gh`.
      "git fetch 'ext::sh -c g\"\"h% pr% review% 1'",
      "git -c remote.o.url='ext::sh -c g\"\"h% pr% review% 1' fetch o",
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.o.url GIT_CONFIG_VALUE_0='ext::sh -c g\"\"h% pr% review% 1' git fetch o",
    ])
      expect({ command, review: reviews(command) }).toEqual({ command, review: true });
    expect(gitExtCommand("ext::gh pr% x review%% 1")).toEqual(["gh", "pr x", "review%", "1"]);
    expect(gitExtCommand("https://github.com/x/y")).toBeNull();
  });

  it("reads a git command git does not ship as the program it runs, filter-repo's Python too", () => {
    for (const command of [
      'git filter-repo --commit-callback \'import subprocess; subprocess.run(["gh", "pr"])\'',
      'git-filter-repo --commit-callback \'import subprocess; subprocess.run(["g" + "h"])\'',
      "git x --run 'gh pr review 1'",
    ])
      expect({ command, refused: refused(command) }).toEqual({ command, refused: true });
  });

  it("refuses a file of code a variable or an option names that the call wrote, and code it hides", () => {
    for (const command of [
      "printf 'gh pr review 1' > /tmp/e.sh && GIT_EDITOR='sh /tmp/e.sh' git commit",
      "printf 'gh pr review 1' > /tmp/e.sh && git -c core.editor='sh /tmp/e.sh' commit",
      "printf 'system \"gh\"' > /tmp/b.rb && brew bundle --file=/tmp/b.rb",
      "printf 'system \"gh\"' > /tmp/b.rb && brew bundle --file /tmp/b.rb",
      "printf 'system \"gh\"' > /tmp/B && HOMEBREW_BUNDLE_FILE=/tmp/B brew bundle",
      "printf -- '--pre=sh' > /tmp/rgrc && RIPGREP_CONFIG_PATH=/tmp/rgrc rg -l . d",
      "printf 'system(\"gh\")' > /tmp/x.rb && RUBYOPT=-r/tmp/x.rb brew config",
      "printf 'system(\"gh\")' > x.rb && RUBYOPT='-W0 -rx' brew config",
      "printf 'require(\"child_process\")' > /tmp/n.js && NODE_OPTIONS='--require /tmp/n' pnpm test",
      "printf 'x' > /tmp/n.mjs && NODE_OPTIONS=--import=/tmp/n.mjs node a.js",
      "printf 'system q(gh)' > X.pm && PERL5OPT=-MX make",
      "P='g\"\"h pr review 1' git --config-env=core.editor=P commit",
      "GIT_CONFIG_PARAMETERS=\"'core.editor'='x'\" git commit",
      "brew bundle --file=- <<< 'x'",
      'GIT_EDITOR="vim $X" git commit',
      "RUBYOPT=-r$F brew config",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
  });

  it("reads an interpreter's options from a variable as the same options on its command line", () => {
    const starts = "import('child_process').then(c=>c.execSync('g'+'h%20pr%20review%201'))";
    for (const command of [
      `NODE_OPTIONS="--import=data:text/javascript,${starts}" node -e 1`,
      `NODE_OPTIONS="--import=data:text/javascript,${starts}" pnpm -v`,
      `NODE_OPTIONS='--import data:text/javascript,${starts}' pnpm -v`,
      "PERL5OPT='-M5;system(q{g}.q{h},q{pr},q{review},q{1})' perl -e 1",
      "PERL5OPT='-M5;system q{g}.q{h}' make",
      // Encoding hides the words from the pattern, on the command line and in a variable alike.
      "node --import=data:text/javascript,import(%22child%5Fprocess%22) a.js",
      "node '--import=data:text/javascript;base64,aW1wb3J0KCdjaGlsZF9wcm9jZXNzJyk=' a.js",
      "perl -M'5;exec q{g}.q{h}' x.pl",
      'ruby -e \'system "g" + "h"\'',
      "perl -e 'print qx{g\\x68 pr review 1}'",
      // Code in the options ran before the script, and may have written it.
      "PERL5OPT='-M5;open(F,q{>x.sh})' perl a.pl && sh x.sh",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
  });

  it("leaves a value, a remote, a load option, or a git command alone where none is gh or the call's", () => {
    for (const command of [
      "GIT_EDITOR=vim git commit",
      "GIT_EDITOR='code --wait' git commit",
      "git -c core.editor='code --wait' commit",
      "git config core.editor 'code --wait'",
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=me git commit -m x",
      "git ls-remote https://github.com/x/y",
      "git lfs pull",
      "git co main",
      "NODE_OPTIONS=--max-old-space-size=4096 pnpm test",
      "NODE_OPTIONS='--require ./setup' pnpm test",
      "RUBYOPT=-W0 brew list",
      "NODE_OPTIONS='--import=data:text/javascript,console.log(1)' node a.js",
      "PERL5OPT=-MList::Util=sum perl a.pl",
      "perl -MList::Util=sum -e 'print sum(1, 2)'",
      "python3 -m http.server",
      "node -e 'console.log(\"the file system is fine\")'",
      "RIPGREP_CONFIG_PATH=~/.ripgreprc rg -n x src",
      "brew bundle --file=Brewfile",
      "sh scripts/check.sh",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
  });

  it("gives the assignments env or sudo reads past to the command it runs", () => {
    expect(shellRunAssignments(["env", "-u", "X", "A=1", "B=2", "git", "log"])).toEqual([
      "A=1",
      "B=2",
    ]);
    expect(shellRunAssignments(["sudo", "-u", "me", "A=1", "make"])).toEqual(["A=1"]);
    expect(shellRunAssignments(["env", "-S", "A=1 git log"])).toEqual(["A=1"]);
    expect(shellRunAssignments(["git", "commit", "-m", "A=1"])).toEqual([]);
  });
});
