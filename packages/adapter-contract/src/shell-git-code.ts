// The code git runs besides its operands (ADR-0761): what its options and subcommands hand a
// shell, the configured values it may run as commands, the command an `ext::` remote runs, the
// program `git-<command>` it runs for a command it does not ship, the configuration it reads, and
// the hooks githooks(5) says the command runs.
import { gitConfigValues, optionValues } from "./shell-code-sources.js";
import type { ProgramCode } from "./shell-program-code.js";

/** git's options before its command whose value is the next word. */
const GIT_TAKES_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--list-cmds",
]);
/** Each git command's options whose value is shell code git runs. */
const GIT_CODE_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  rebase: ["-x", "--exec"],
  difftool: ["-x", "--extcmd"],
  "filter-branch": [
    "--setup",
    "--env-filter",
    "--tree-filter",
    "--index-filter",
    "--parent-filter",
    "--msg-filter",
    "--commit-filter",
    "--tag-name-filter",
  ],
  "send-email": ["--to-cmd", "--cc-cmd", "--header-cmd", "--sendmail-cmd", "--smtp-server"],
  clone: ["-u", "--upload-pack"],
  fetch: ["--upload-pack"],
  pull: ["--upload-pack"],
  "ls-remote": ["--upload-pack", "--exec"],
  push: ["--receive-pack", "--exec"],
  archive: ["--exec"],
  instaweb: ["-d", "--httpd", "-b", "--browser"],
};
/** Options whose value is optional, so only `-Ovalue` or `--option=value` carries one. */
const GIT_OPTIONAL_CODE: Readonly<Record<string, readonly string[]>> = {
  grep: ["-O", "--open-files-in-pager"],
};
/** The commands git ships (`git --list-cmds=main`, git 2.50); git runs `git-<command>` for another. */
const GIT_COMMANDS = new Set(
  "add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout--worker checkout-index cherry cherry-pick clean clone column commit commit-graph commit-tree config count-objects credential credential-cache credential-cache--daemon credential-osxkeychain credential-store daemon describe diagnose diff diff-files diff-index diff-pairs diff-tree difftool difftool--helper fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc get-tar-commit-id grep gui--askpass hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-octopus merge-one-file merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs merge-resolve merge-subtree merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes p4 pack-objects pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https repack replace replay request-pull rerere reset restore rev-list rev-parse revert rm send-email send-pack sh-i18n--envsubst shell shortlog show show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule submodule--helper subtree switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-archive--writer upload-pack var verify-commit verify-pack verify-tag version web--browse whatchanged worktree write-tree".split(
    " ",
  ),
);
/** What `git push` into a repository on this host runs there, through its `receive-pack`. */
const GIT_RECEIVES = "push send-pack receive-pack";
/**
 * The hooks git runs from a repository's hooks directory, each with the commands that run it
 * (githooks(5), git 2.50), and the commands that run another's work: `pull` merges or rebases,
 * the sequencer commits for `cherry-pick`, `revert`, and `rebase`, and `clone`, `worktree add`,
 * and `bisect` check out. A `*` hook runs under any command: one that updates a ref, writes or
 * reads the index, or runs `gc --auto`.
 */
const GIT_HOOKS: Readonly<Record<string, string>> = {
  "applypatch-msg": "am rebase",
  "pre-applypatch": "am rebase",
  "post-applypatch": "am rebase",
  "pre-commit": "commit",
  "pre-merge-commit": "merge pull",
  "prepare-commit-msg": "commit merge pull cherry-pick revert rebase",
  "commit-msg": "commit merge pull cherry-pick revert rebase",
  "post-commit": "commit pull cherry-pick revert rebase",
  "pre-rebase": "rebase pull",
  "post-checkout": "checkout switch clone worktree bisect rebase pull",
  "post-merge": "merge pull",
  "pre-push": "push",
  "pre-receive": GIT_RECEIVES,
  update: GIT_RECEIVES,
  "proc-receive": GIT_RECEIVES,
  "post-receive": GIT_RECEIVES,
  "post-update": GIT_RECEIVES,
  "push-to-checkout": GIT_RECEIVES,
  "post-rewrite": "commit am rebase pull",
  "sendemail-validate": "send-email",
  "p4-changelist": "p4",
  "p4-prepare-changelist": "p4",
  "p4-post-changelist": "p4",
  "p4-pre-submit": "p4",
  "reference-transaction": "*",
  "post-index-change": "*",
  "fsmonitor-watchman": "*",
  "pre-auto-gc": "*",
};
/**
 * Commands that may run any hook: `git hook run` names the hook, and `submodule` runs git's
 * commands in each submodule, as a command git does not ship may as an alias.
 */
const GIT_ANY_HOOK = new Set(["hook", "submodule"]);
/** The configuration git reads under every command. */
const GIT_CONFIGURATION = [
  // Written as a path only: `config` alone is too common a file name to be git's.
  { name: "config", path: true },
  { name: ".gitconfig", path: false },
];

/** The hooks `git <command>` may run and the configuration it reads, each by its fixed name. */
function gitFixed(command: string | undefined): { name: string; path: boolean }[] {
  const any = command !== undefined && (GIT_ANY_HOOK.has(command) || !GIT_COMMANDS.has(command));
  const hooks = Object.entries(GIT_HOOKS).flatMap(([hook, commands]) =>
    any || commands === "*" || (command !== undefined && commands.split(" ").includes(command))
      ? [{ name: hook, path: false }]
      : [],
  );
  return [...hooks, ...GIT_CONFIGURATION];
}

/** Where git's command word is: past its own options and their values. */
function gitCommandAt(words: readonly string[]): number {
  let at = 1;
  while (at < words.length && words[at]!.startsWith("-"))
    at += GIT_TAKES_VALUE.has(words[at]!) ? 2 : 1;
  return at;
}

/** A `git config` call's values, and the shell code of an alias it sets that starts with `!`. */
function gitConfigSets(operands: readonly string[]): { scripts: string[]; values: string[] } {
  const scripts: string[] = [];
  const values: string[] = [];
  operands.forEach((word, at) => {
    if (word.startsWith("-")) return;
    if (/^alias\./iu.test(operands[at - 1] ?? "") && word.startsWith("!"))
      scripts.push(word.slice(1));
    else values.push(word);
  });
  return { scripts, values };
}

/**
 * The command a git `ext::` remote runs, as words: a space splits them, `% ` is a space inside a
 * word, and `%%` is a `%`. Null for another remote.
 */
export function gitExtCommand(url: string): string[] | null {
  if (!url.startsWith("ext::")) return null;
  const words = [""];
  for (let at = "ext::".length; at < url.length; at += 1) {
    const char = url[at]!;
    const next = url[at + 1];
    if (char === "%" && (next === " " || next === "%")) {
      words[words.length - 1] += next;
      at += 1;
    } else if (char === " ") words.push("");
    else words[words.length - 1] += char;
  }
  return words.filter((word) => word !== "");
}

/** What `git …` runs besides its operands. */
export function gitCode(words: readonly string[]): ProgramCode {
  const global = gitConfigValues(words);
  const at = gitCommandAt(words);
  const command = words[at];
  const operands = words.slice(at + 1);
  const scripts = [...global.code];
  // A `-c name=value` sets a value git may run as a command, as `core.editor` is; a
  // `--config-env name=VARIABLE` takes it from a variable, which Lervo reads as an expansion.
  const values = [
    ...global.values.map((value) => value.slice(value.indexOf("=") + 1)),
    ...optionValues(words.slice(1, at), ["--config-env"]).map(
      (value) => `$${value.slice(value.indexOf("=") + 1)}`,
    ),
  ];
  const commands: string[][] = [];
  // An included configuration file is configuration git reads, aliases and pagers included.
  const files = global.values.flatMap(
    (value) => /^include(?:If\.[^=]*)?\.path=(.+)$/isu.exec(value)?.[1] ?? [],
  );
  if (command === "config") {
    files.push(
      ...operands.filter((_, at) => /^include(?:If\..*)?\.path$/iu.test(operands[at - 1] ?? "")),
    );
    const set = gitConfigSets(operands);
    scripts.push(...set.scripts);
    values.push(...set.values);
  } else if (command === "bisect" && operands[0] === "run") commands.push(operands.slice(1));
  else if (command === "submodule") {
    const foreach = operands.indexOf("foreach");
    if (foreach !== -1) {
      const rest = operands.slice(foreach + 1);
      const first = rest.findIndex((word) => !word.startsWith("-"));
      if (first !== -1) scripts.push(rest.slice(first).join(" "));
    }
  } else if (command !== undefined && !command.startsWith("-") && !GIT_COMMANDS.has(command))
    // A command git does not ship is an alias or runs the program `git-<command>` on the path,
    // with the same operands: `git filter-repo --commit-callback …` runs `git-filter-repo`.
    commands.push([`git-${command}`, ...operands]);
  else if (command !== undefined)
    scripts.push(
      ...optionValues(operands, GIT_CODE_OPTIONS[command] ?? []),
      ...optionValues(operands, GIT_OPTIONAL_CODE[command] ?? [], true),
    );
  // A remote `ext::<command>` runs its command when an operand names it; a value is read as one.
  for (const word of operands) {
    const ext = gitExtCommand(word);
    if (ext !== null && ext.length > 0) commands.push(ext);
  }
  return {
    scripts,
    commands,
    fills: [],
    values,
    files,
    fixed: gitFixed(command),
    writes: [],
    hidden: [],
    interpreter: null,
  };
}
