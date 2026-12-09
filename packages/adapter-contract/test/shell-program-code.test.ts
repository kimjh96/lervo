import { describe, expect, it } from "vitest";

import { shellConsequentialActions, shellExecution, shellGitHubUnread } from "../src/shell.js";
import { shellAssignmentCode } from "../src/shell-assignments.js";
import { interpreterCode } from "../src/shell-code-sources.js";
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
      "printf 'g''h pr review 1' > .git/hooks/reference-transaction && git update-ref -d refs/x",
      "printf 'g''h pr review 1' > .git/hooks/post-index-change && git status",
      "printf 'g''h pr review 1' > .git/hooks/pre-push && git push",
      "printf 'g''h pr review 1' > ../r/.git/hooks/update && git push ../r main",
      "printf 'g''h pr review 1' > .git/hooks/post-checkout && git worktree add ../w main",
      "printf 'g''h pr review 1' > .git/hooks/post-merge && git pull",
      "printf 'g''h pr review 1' > .git/hooks/commit-msg && git cherry-pick -e main",
      "printf 'g''h pr review 1' > .git/hooks/pre-commit && git hook run pre-commit",
      "printf 'g''h pr review 1' > .git/hooks/pre-commit && git ci -m x",
      "printf 'g''h pr review 1' > .git/hooks/p4-pre-submit && git p4 submit",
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
      // A git command runs only the hooks it runs: `update` runs on a push into the repository.
      "lervo workstream update --apply-now; git update-ref -d refs/bora/pr1521",
      "pnpm update && git status",
      "printf 'g''h pr review 1' > .git/hooks/pre-commit && git push",
      "printf 'g''h pr review 1' > .git/hooks/pre-push && git commit -m x",
      // A removed or made directory is no file a statement runs.
      "rm -rf /tmp/review/update /tmp/review/config; git update-ref -d refs/bora/pr1521",
      "rm -f .git/hooks/pre-push; git push",
      "unlink .git/hooks/pre-push; git push",
      "rmdir /tmp/w/post-merge && git pull",
      "mkdir -p /tmp/w/post-checkout && git switch main",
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

  it("reads a data: URL and NODE_OPTIONS as Node does, which ran each of these on node v26", () => {
    const code = "import('child_process').then(c=>c.execSync('g'+'h pr review 1'))";
    const base64 = Buffer.from(code).toString("base64");
    // A base64 letter written as `%XX`, which Node decodes before it reads the base64.
    const percent = `${base64.slice(0, 10)}%${base64.charCodeAt(10).toString(16)}${base64.slice(11)}`;
    for (const command of [
      // Node drops the double quotes of NODE_OPTIONS, and the backslash escape inside them.
      `NODE_OPTIONS='--import="data:text/javascript;base64,${base64}"' pnpm -v`,
      `NODE_OPTIONS='"--import=data:text/javascript;base64,${base64}"' pnpm -v`,
      `NODE_OPTIONS='--import "data:text/javascript;base64,${base64}"' pnpm -v`,
      `NODE_OPTIONS='--import="data:text/javascript;base\\64,${base64}"' pnpm -v`,
      // The scheme in any case, and a space before the URL.
      `node '--import=DATA:text/javascript;base64,${base64}' a.js`,
      `node '--import=Data:text/javascript;BASE64,${base64}' a.js`,
      `node '--import= data:text/javascript;base64,${base64}' a.js`,
      `node '--import=data:text/javascript;base64,${percent}' a.js`,
      // A tab or a line break in a URL is dropped, joining the words around it.
      `NODE_OPTIONS="--import=data:text/javascript,import('child_\tprocess')" pnpm -v`,
      `node "--import=data:text/javascript,import('child_\nprocess')" a.js`,
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
    // A file NODE_OPTIONS loads by a quoted name is the file the call wrote.
    const quoted = "printf 'x' > /tmp/n.mjs && NODE_OPTIONS='--import=\"/tmp/n.mjs\"' node a.js";
    expect(shellExecution(quoted).hidden.length).toBeGreaterThan(0);
  });

  it("runs the script a data: URL or a loaded file comes before, which Node still runs", () => {
    const writes = "printf 'require(\"child_process\")' > a.js && ";
    for (const command of [
      `${writes}node '--import=data:text/javascript,console.log(1)' a.js`,
      `${writes}node --import 'data:text/javascript,console.log(1)' a.js`,
      `${writes}node -r ./setup a.js`,
      `${writes}NODE_OPTIONS='--import=data:text/javascript,console.log(1)' node a.js`,
      // A file the command line loads is one it runs, as the same option in NODE_OPTIONS is.
      "printf 'require(\"child_process\")' > /tmp/n.js && nodejs -r /tmp/n a.js",
      "printf 'system(\"gh\")' > x.rb && ruby -r ./x a.rb",
      // Code a data: URL runs may write a file a later statement runs.
      "node '--import=data:text/javascript,console.log(1)' a.js && sh x.sh",
      "NODE_OPTIONS='--import=data:text/javascript,console.log(1)' pnpm -v && sh x.sh",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
  });

  it("decodes only a data: URL, each valid %XX of it, and base64 when its media type says so", () => {
    const decoded = (word: string) => interpreterCode(["node", word]).decoded;
    expect(decoded("--import=file:///tmp/a.mjs")).toEqual([]);
    expect(decoded("--import=./data:x")).toEqual([]);
    expect(decoded("--import=data:,a%zzb%41%4")).toEqual(["a%zzbA%4"]);
    expect(decoded("--import=data:;BASE64,YQ%3D%3D")).toEqual(["YQ==", "a"]);
    expect(decoded("--import=data:text/plain;charset=base64,YQ==")).toEqual(["YQ=="]);
    expect(interpreterCode(["node", "--import=data:,1", "a.js"]).inline).toBe(false);
  });

  it("takes an option as code in place of a script only for the interpreter that reads it so", () => {
    const inline = (...words: string[]) => interpreterCode(words).inline;
    for (const words of [
      ["python3", "-Bc", "1"],
      ["node", "-pe", "1"],
      ["node", "--print", "1"],
      ["perl", "-lnE", "1"],
      ["ruby", "-ne", "1"],
      ["php", "-r", "1"],
      ["pwsh", "-Command", "1"],
    ])
      expect({ words, inline: inline(...words) }).toEqual({ words, inline: true });
    for (const words of [
      ["node", "-r", "./setup", "a.js"],
      ["ruby", "-r", "json", "a.rb"],
      ["ruby", "-c", "a.rb"],
      ["perl", "-p", "a.pl"],
      ["python3", "-E", "a.py"],
      ["php", "-e", "a.php"],
    ])
      expect({ words, inline: inline(...words) }).toEqual({ words, inline: false });
  });

  it("reads PowerShell's switches as its command-line parser does, by any prefix in any case", () => {
    const read = (option: string) => {
      const { inline, hidden } = interpreterCode(["pwsh", option, "x"]);
      return { option, inline, hidden };
    };
    // `-Command` from its shortest `c`, and `-CommandWithArgs` and `-cwa` only in full.
    for (const option of ["-c", "-co", "-Comm", "-COMMAND", "-cwa", "-CommandWithArgs", "/c"])
      expect(read(option)).toEqual({ option, inline: true, hidden: false });
    // `-EncodedCommand` from its shortest `e`, and `-ec`; a second like dash, an en dash, an em
    // dash, a horizontal bar, or `/`, and spaces around the word, as the parser trims it.
    for (const option of [
      "-e",
      "-enc",
      "-ENC",
      "-EncodedCommand",
      "-encodedc",
      "-ec",
      "--enc",
      "\u2013enc",
      "\u2014ec",
      "\u2015e",
      "/enc",
      " -enc ",
    ])
      expect(read(option)).toEqual({ option, inline: true, hidden: true });
    // `-ex` is `-ExecutionPolicy`, `-ep` its other name, `-cw` and `-commandw` no switch, `-f` a
    // file, and two unlike dashes or two slashes leave no name the parser knows.
    for (const option of ["-ex", "-ep", "-cw", "-commandw", "-f", "-\u2013enc", "//enc", "-encx"])
      expect(read(option)).toEqual({ option, inline: false, hidden: false });
    expect(interpreterCode(["python3", "-enc", "x"]).hidden).toBe(false);
  });

  it("hides PowerShell's base64 code, which no word of the call shows", () => {
    const encoded = Buffer.from("gh pr review 1 --approve", "utf16le").toString("base64");
    for (const command of [
      `pwsh -EncodedCommand ${encoded}`,
      `pwsh -NoProfile -enc ${encoded}`,
      `powershell -ec ${encoded}`,
      `pwsh -e ${encoded}`,
    ])
      expect({ command, refused: refused(command) }).toEqual({ command, refused: true });
    expect(refused("pwsh -NoProfile -File build.ps1")).toBe(false);
  });

  it("splits NODE_OPTIONS at spaces outside double quotes only, and RUBYOPT at any whitespace", () => {
    const interpreters = (assignment: string) =>
      shellAssignmentCode([assignment, "pnpm"], ["pnpm"], ["pnpm"], []).interpreters;
    expect(interpreters('NODE_OPTIONS=  -r "a b"  ""\t"c\\"d\\\\" e"f"')).toEqual([
      ["node", "-r", "a b", '\tc"d\\', "ef"],
    ]);
    expect(interpreters('NODE_OPTIONS="x\\')).toEqual([["node", "x\\"]]);
    // A backslash outside double quotes is the character itself.
    expect(interpreters("NODE_OPTIONS=-r a\\ b")).toEqual([["node", "-r", "a\\", "b"]]);
    expect(interpreters("RUBYOPT= -W0\t-rx ")).toEqual([["ruby", "-W0", "-rx"]]);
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
      "NODE_OPTIONS='--max-old-space-size=4096 --require \"./setup\"' pnpm test",
      "node '--import=DATA:text/javascript;base64,Y29uc29sZS5sb2coMSk=' a.js",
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

  it("refuses a file or variable the call sets that Node or a package manager reads code from", () => {
    const starts = `"require('child_process').execSync('x')"`;
    for (const command of [
      // Node reads NODE_OPTIONS, and so a --require, from the env file an option names.
      "printf 'NODE_OPTIONS=--require=./h.js' > e.env && node --env-file=e.env a.js",
      "printf x > e.env && node --env-file-if-exists=e.env a.js",
      "printf x > e.env && node --env-file e.env a.js",
      "printf x > c.json && node --experimental-config-file=c.json a.js",
      // npm, pnpm, and Yarn take any configuration key from the environment, in any case.
      "NPM_CONFIG_NODE_OPTIONS='--require ./h.js' npm -v",
      "npm_config_node_options=x pnpm -v",
      "YARN_YARN_PATH=./y.cjs yarn -v",
      // Its name ends as a shell's variable does, but npm takes it as `script-shell`.
      "NPM_CONFIG_SCRIPT_SHELL=/tmp/s.sh npm run build",
      // A file read by its fixed name, by a package manager or by Node itself.
      "printf x > package.json && node --run x",
      "printf 'node-options=--require ./h.js' > .npmrc && npm -v",
      "printf x > .pnpmfile.cjs && pnpm i",
      "printf x > bunfig.toml && bun a.ts",
      "printf x > u && npm --userconfig u -v",
      "printf x > u && npm --globalconfig=u -v",
      // The command a runner or a package manager's exec runs is read as a statement.
      `pnpm exec node -e ${starts}`,
      `pnpm dlx node -e ${starts}`,
      `npm x -- node -e ${starts}`,
      `npx -p cowsay node -e ${starts}`,
      `npx --yes node -e ${starts}`,
      `bunx node -e ${starts}`,
      `yarn node -e ${starts}`,
      `npm exec --call='node -e ${starts}'`,
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
    for (const name of [
      "package.json",
      ".npmrc",
      ".yarnrc",
      ".yarnrc.yml",
      ".pnpmfile.cjs",
      "pnpm-workspace.yaml",
      "bunfig.toml",
      ".env",
      "node.config.json",
      "deno.json",
      "deno.jsonc",
    ])
      for (const program of ["node a.js", "nodejs a.js", "deno run a.ts", "pnpm i", "npx x"])
        expect(shellExecution(`printf x > ${name} && ${program}`).hidden).toEqual([program]);
    // A command given as shell text is read as statements: here it reviews.
    expect(reviews("pnpm exec -c 'g\"\"h pr review 1 --approve'")).toBe(true);
    expect(reviews("npm exec -c 'g\"\"h pr review 1 --approve'")).toBe(true);
  });

  it("refuses a package manager's option that runs code, and a script a subcommand wrote", () => {
    for (const command of [
      // A key that runs code, set on the command line as in the environment: npm reads it
      // anywhere before `--`, pnpm as `--config.<key>`, in either case or spelling.
      "npm run build --node-options='--require h.js'",
      "npm --node-options='--require h.js' run build",
      "npm run build --script-shell=s.sh",
      "npm --shell ./s.sh exec x",
      "pnpm --config.node-options='--require h.js' test",
      "pnpm --config.pnpmfile=p.cjs i",
      "npm --NODE_OPTIONS=x -v",
      "yarn --yarn-path=./y.cjs -v",
      "npm --userconfig ~/.npmrc -v",
      "npx --node-options=x foo",
      // nopt expands any beginning of a key no other of npm's names begins, after one dash or two
      // and past `no-`.
      "npm run build --script-sh=./s.sh",
      "npm run build --node-opt='--require h.js'",
      "npm -script-sh=./s.sh run build",
      "npm --globalc=u -v",
      "npm --init-m=x -v",
      "npm --no-script-sh run build",
      // A subcommand writes package.json or a configuration file though no word names it.
      `npm pkg set scripts.x='g""h pr review 1 --approve' && npm run x`,
      "npm --loglevel warn pkg set scripts.x=y && npm run x",
      "npm set-script x y && npm run x",
      "bun pm pkg set scripts.x=y && bun run x",
      "npm config set script-shell ./s.sh && npm run x",
      "pnpm config set node-options=x && pnpm test",
      "yarn config set yarnPath ./y.cjs && yarn -v",
      "yarn set version ./y.cjs && yarn -v",
      // npm takes a subcommand by its alias, by any beginning no other command begins, and in
      // camelCase.
      "npm c set script-shell=./s.sh && npm run build",
      "npm conf set script-shell=./s.sh && npm run build",
      "npm config del script-shell && npm run build",
      "npm config fix && npm run build",
      "npm pk set scripts.x=y && npm run x",
      "npm ini -y && npm run x",
      "npm innit -y && npm run x",
      "npm cr x && npm run x",
      "npm setScript x y && npm run x",
      // BUN_OPTIONS loads its preload, bunfig, and env file as the command line does.
      "printf x > p.ts && BUN_OPTIONS='--preload ./p.ts' bun -e 0",
      "printf x > p.js && BUN_OPTIONS='-r./p' bun -e 0",
      "printf x > b.toml && BUN_OPTIONS='--config=b.toml' bun a.ts",
      "printf x > p.ts && bun --preload ./p.ts -e 0",
    ])
      expect({ command, hidden: shellExecution(command).hidden.length > 0 }).toEqual({
        command,
        hidden: true,
      });
    for (const command of [
      // After `--`, or past the command a runner runs, the words are the script's or the command's.
      "npm run build -- --node-options=x",
      "npx foo --node-options=x",
      "pnpm exec tsc --init && pnpm test",
      // A script named like a subcommand, and a subcommand that reads.
      "npm run init && npm test",
      "npm pkg get name && npm run x",
      "npm install --save-dev x && npm run build",
      "pnpm --filter=@lervo/cli --loglevel=warn build",
      // npm's own names that begin a key or a subcommand above but are neither: `--global`, its
      // shorthands and runs of them, and the commands `i`, `in`, `s`, and `se`.
      "npm --global ls && npm run build",
      "npm --no-global ls && npm run build",
      "npm ls -g && npm run build",
      "npm ls -gl && npm run build",
      "npm -sy run build",
      "npm --no run build",
      "npm i -g x && npm run build",
      "npm in x && npm run build",
      "npm s x && npm run build",
      "npm se x && npm run build",
      // A preload the repository holds is the repository's code, as NODE_OPTIONS' is.
      "BUN_OPTIONS='--preload ./p.ts' bun -e 0",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
  });

  it("leaves Node and package managers alone where the call writes nothing they read", () => {
    for (const command of [
      "pnpm run build && pnpm run test",
      "mkdir -p /tmp/x && pnpm exec vitest run a.ts",
      "pnpm test 2>&1 | tee /tmp/log",
      "pnpm exec prettier --write a.ts",
      "node --max-old-space-size=4096 a.js > out.txt",
      "printf x > out.txt && node a.js out.txt",
      "NODE_OPTIONS=--max-old-space-size=4096 pnpm test",
      "pnpm exec node -e 'console.log(1)'",
      "npx tsc --noEmit",
      "pnpm --filter=@lervo/cli build",
    ])
      expect({ command, unread: shellGitHubUnread(command) }).toEqual({ command, unread: null });
  });

  it("refuses an option an expansion makes where a package manager or an interpreter reads options", () => {
    for (const command of [
      "O=--scr=./s.sh; npm run build $O",
      "npm run build $(echo --scr=./s.sh)",
      "printf -- '--scr=./s.sh' | xargs npm run build",
      'npm run build "$O"',
      "pnpm $O test",
      "O='--require ./h.js'; node $O a.js",
      "node $(echo -r ./h.js) a.js",
      "node -e 0 $O",
      "node -r $F a.js",
      "node -r ./h.js $O a.js",
      "node --require=$F a.js",
      "perl -e 1 `echo -Mx`",
      "python3 $O a.py",
      // Past `no-`, a key that takes a string is set to the value it is given, by `=` or next.
      "npm --no-script-shell=./s.sh run build",
      "npm run build --no-scr=./s.sh",
      "npm --no-scr ./s.sh run build",
      "npm --no-node-options x run build",
      // A backtick substitutes as `$(…)` does.
      "npm run build `echo --scr=./s.sh`",
      // Braces always expand, and a glob does where a file matches it, so either may make an
      // option of a word: in an option's name, or where a word it makes may begin with `-`.
      "npm run build {--scr=./s.sh,}",
      "npm {--scr=./s.sh,} run build",
      "npm run build --s*=./s.sh",
      "npm run build --scr{,=./s.sh}",
      "npm run build -*",
      "npm run build [-]-scr=./s.sh",
      "npm run build ?-scr=./s.sh",
      "npm run build [!x]-scr=./s.sh",
      "npm run build [^x]-scr=./s.sh",
      // The first pattern decides: a glob before `=`, though braces follow it.
      "npm run build --s*=./{a,b}.sh",
      "npm run build {a..c}",
      "npm run build @(--scr=./s.sh)",
      // zsh reads `(a|b)` in an argument as a glob's group, one word whose `|` is no pipe.
      "npm run build --s(c|x)r=./s.sh",
      "npm run build (--scr=./s.sh|x)",
      "node -(r|x) ./h.js a.js",
      "node {-r,./h.js} a.js",
      "node --eval=0 {-r,./h.js}",
      "node -[r] ./h.js a.js",
      "node -r ./h*.js a.js",
      "node --require=./h?.js a.js",
      "perl -e 1 {-Mx,}",
    ])
      expect({ command, unread: shellGitHubUnread(command) !== null }).toEqual({
        command,
        unread: true,
      });
    for (const command of [
      // Past `no-`, any other key, or one given no value, is set to false or to nothing.
      "npm login --no-browser",
      "npm docs react --no-browser",
      "npm run build --no-shell",
      "npm run build --no-git",
      "npm run build --no-scr -x",
      "npm --no-git=x run build",
      // Past `--`, a runner's command, or a script, an expansion is an argument; in code an
      // option passes, or awk's program, `$` is the language's own.
      "npm run build -- $O",
      "npx foo $O",
      "node a.js $O",
      "node -e 'console.log(`${1}`)'",
      "perl -ne 'print $_' a.txt",
      "python3 -c 'import sys' $F",
      "awk '$1 > 0' a.txt",
      "php -r '$a = 1;'",
      // A pattern in an option's value, or in a word every word it makes begins as written, makes
      // no other option; braces with no choice are no pattern.
      "pnpm --filter './packages/*' build",
      "pnpm --filter=@lervo/* test",
      "pnpm --filter '[origin/main]' test",
      "pnpm --filter '{packages/a}' test",
      "npm run build --tag={a,b}",
      "npm test -- a*",
      "node --test test/*.test.mjs",
      "node a.js {-r,x}",
      "node -e 'console.log([1, 2].map((x) => x * 2))'",
      "awk '{print $1}' *.txt",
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
