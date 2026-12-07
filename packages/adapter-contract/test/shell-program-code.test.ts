import { describe, expect, it } from "vitest";

import { shellConsequentialActions, shellExecution, shellGitHubUnread } from "../src/shell.js";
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
