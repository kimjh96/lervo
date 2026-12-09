// What ssh and the programs that run it run on this host (ADR-0761): the commands ssh's options
// and configuration files set, read where OpenSSH reads them, after the host too; the program scp
// and sftp run in place of ssh, the remote shell rsync runs, and the local commands an sftp batch
// runs. A word an expansion begins where one of them reads options may be an option Lervo does
// not see, so it is code Lervo cannot see.

import { patternMakesOption } from "./shell-path-words.js";

/** How a program reads a file or its input that is neither shell nor its own code. */
export type ConfigHow = "ssh-config" | "sftp-batch";

/** One option as getopt reads it: its letter and the value of one that takes a value. */
interface Option {
  readonly flag: string;
  readonly value: string | undefined;
}

/**
 * The letters that take a value, as each program's getopt string names them (`man ssh`, `man scp`,
 * `man sftp`, `man rsync` on macOS 26, and GNU rsync's `-M` and `-@`). A letter getopt does not
 * know ends the program with an error, so taking one as valued only reads more.
 */
const TAKES_VALUE: Readonly<Record<string, string>> = {
  ssh: "BbcDEeFIiJLlmOoPpQRSWw",
  scp: "cDFiJlMoPSX",
  sftp: "BbcDFiJloPRSsX",
  rsync: "BefMT@",
};
/** The `ssh` configuration keys whose value is a command it runs, in lower case. */
const SSH_COMMAND_KEYS = new Set([
  "proxycommand",
  "localcommand",
  "knownhostscommand",
  "remotecommand",
]);
/** The configuration files ssh reads by a fixed name: `~/.ssh/config` and `ssh_config`. */
const SSH_CONFIGS = [
  { name: "config", path: true, how: "ssh-config" as const },
  { name: "ssh_config", path: false, how: "ssh-config" as const },
];
/** A character of an option cluster that the shell may turn into other option letters. */
const MADE_LETTER = /[$`*?[{]/u;
/** A character that starts an expansion whose value Lervo does not see. */
const EXPANSION = /[$`]/u;
/**
 * Whether the shell may make of `word` an option Lervo does not see: an expansion begins it, or a
 * pattern in it may make one (`patternMakesOption`).
 */
const mayBeOption = (word: string): boolean => /^[$`]/u.test(word) || patternMakesOption(word);

/**
 * The options BSD getopt reads from `from` up to the first operand, or past `--`, with the index
 * where it stopped; null when an option lacks its value, which ends the program with an error.
 * `unseen` holds when the shell may make another option where getopt reads one: from a letter of
 * a cluster, `-v$X`, or from the word it stopped at, `$O`. A value, as `-i "$KEY"`, is no option.
 */
function getopt(
  words: readonly string[],
  from: number,
  takesValue: string,
): { options: Option[]; at: number; unseen: boolean } | null {
  const options: Option[] = [];
  let at = from;
  let unseen = false;
  while (at < words.length && /^-./u.test(words[at]!)) {
    const word = words[at]!;
    at += 1;
    if (word === "--") return { options, at, unseen };
    for (let char = 1; char < word.length; char += 1) {
      const flag = word[char]!;
      if (MADE_LETTER.test(flag)) unseen = true;
      if (!takesValue.includes(flag)) {
        options.push({ flag, value: undefined });
        continue;
      }
      const value = char + 1 < word.length ? word.slice(char + 1) : words[at];
      if (char + 1 === word.length) at += 1;
      if (value === undefined) return null;
      options.push({ flag, value });
      break;
    }
  }
  return { options, at, unseen: unseen || (at < words.length && mayBeOption(words[at]!)) };
}

/**
 * Whether an expansion in an option's value may set a command Lervo does not see: in `-o`'s key,
 * `-o "$O"`, or in the name of a file of ssh settings (`-F`) or of sftp commands (`sftp -b`). A
 * command set with a known key, `-o "ProxyCommand=$X"`, is read as a configured value is.
 */
function valueUnseen(program: string, { flag, value }: Option): boolean {
  if (flag === "o") return EXPANSION.test(/^[^=\s]*/u.exec(value!)![0]);
  return (flag === "F" || (flag === "b" && program === "sftp")) && EXPANSION.test(value!);
}

/** Whether `program`'s options as getopt read them may hold one Lervo does not see. */
const optionsUnseen = (program: string, read: { options: Option[]; unseen: boolean }): boolean =>
  read.unseen || read.options.some((option) => valueUnseen(program, option));

/**
 * An `ssh` call as OpenSSH reads it: its options, the host, and where the command starts. ssh.c
 * reads options again after the host (`goto again`) unless `--` came right before the host, so
 * `ssh h -o ProxyCommand=x true` sets the option and `ssh -- h -o x true` runs `-o x true`. No
 * host, or an option short of its value, connects nowhere and runs nothing. `unseen` holds when
 * the shell may make an option where ssh reads one, the host and the command's first word included,
 * or an expansion may set a command its options do not show (`optionsUnseen`).
 */
export function sshCall(words: readonly string[]): {
  options: readonly Option[];
  host: string | undefined;
  command: number;
  unseen: boolean;
} {
  const nothing = { options: [], host: undefined, command: words.length, unseen: false };
  const first = getopt(words, 1, TAKES_VALUE.ssh!);
  if (first === null) return nothing;
  const host = first.at;
  const unseen = optionsUnseen("ssh", first);
  if (host >= words.length) return { ...nothing, options: first.options, unseen };
  if (words[host - 1] === "--" || host + 1 >= words.length)
    return { options: first.options, host: words[host], command: host + 1, unseen };
  const second = getopt(words, host + 1, TAKES_VALUE.ssh!);
  if (second === null) return nothing;
  return {
    options: [...first.options, ...second.options],
    host: words[host],
    command: second.at,
    unseen: unseen || optionsUnseen("ssh", second),
  };
}

/**
 * The command text `ssh` runs: its words after its options, the host, and the options after it,
 * joined; `input` for one given a host and no command, which runs what its standard input says;
 * empty for one given no host, such as `ssh -V` or `ssh -Q kex`.
 */
export function sshText(words: readonly string[]): string {
  const { host, command } = sshCall(words);
  if (host === undefined) return "";
  return command >= words.length ? "input" : words.slice(command).join(" ");
}

/** The command a configuration line `Key value` or `Key=value` sets, for a key that runs one. */
function sshSettingCommand(text: string): string | null {
  const setting = /^\s*(\w+)\s*(?:=\s*|\s+)(.*?)\s*$/su.exec(text);
  return setting !== null && SSH_COMMAND_KEYS.has(setting[1]!.toLowerCase()) ? setting[2]! : null;
}

/** Words as ssh splits a configuration line's arguments: at spaces, keeping double quotes whole. */
function configWords(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|(\S+)/gu)].map((match) => match[1] ?? match[2]!);
}

/**
 * The commands an ssh configuration file runs and the files it includes: each command key's value,
 * a `Match exec` command, and each `Include` path, as `readconf.c` reads them, in any block.
 */
function sshConfigCode(content: string): { values: string[]; includes: string[] } {
  const values: string[] = [];
  const includes: string[] = [];
  for (const line of content.split(/\r?\n/u)) {
    const command = sshSettingCommand(line);
    if (command !== null) values.push(command);
    const directive = /^\s*(match|include)(?:\s*=\s*|\s+)(.*)$/iu.exec(line);
    if (directive === null) continue;
    const words = configWords(directive[2]!);
    if (directive[1]!.toLowerCase() === "include") includes.push(...words);
    else
      words.forEach((word, at) => {
        if (/^!?exec$/iu.test(word) && words[at + 1] !== undefined) values.push(words[at + 1]!);
      });
  }
  return { values, includes };
}

/**
 * The local commands an sftp batch runs: a line `!command`, after the `-` and `@` prefixes sftp
 * reads, runs `command` in a shell. A bare `!` starts an interactive shell on sftp's own input.
 */
function sftpBatchCommands(content: string): string[] {
  return content
    .split(/\r?\n/u)
    .map((line) => /^\s*(?:-\s*)?(?:@\s*)?!(.*)$/u.exec(line)?.[1]?.trim() ?? "")
    .filter((command) => command !== "");
}

/** What a file or an input read as `how` runs: commands read as configured values, and includes. */
export function configuredCode(
  how: ConfigHow,
  content: string,
): { values: string[]; includes: string[] } {
  return how === "ssh-config"
    ? sshConfigCode(content)
    : { values: sftpBatchCommands(content), includes: [] };
}

/** What ssh, scp, sftp, or rsync runs besides its operands, in `ProgramCode`'s terms. */
export interface SshFamilyCode {
  readonly values: string[];
  readonly commands: string[][];
  readonly configs: { file: string; how: ConfigHow }[];
  readonly fixed: typeof SSH_CONFIGS;
  readonly hidden: string[];
}

/** The `-o` commands and `-F` files that ssh, scp, and sftp read alike. */
function sshOptions(options: readonly Option[], code: SshFamilyCode): void {
  for (const { flag, value } of options) {
    const command = flag === "o" ? sshSettingCommand(value!) : null;
    if (command !== null) code.values.push(command);
    if (flag === "F") code.configs.push({ file: value!, how: "ssh-config" });
  }
}

/**
 * What `ssh`, `scp`, `sftp`, or `rsync` runs on this host; null for another program. scp and sftp
 * hand ssh their `-o` and `-F` and run `-S program` in its place; `scp -D` runs a local SFTP
 * server, and `sftp -D` a command with its arguments; `sftp -b` runs a batch file's `!` lines.
 * rsync reads options anywhere before `--` and runs `-e` or `--rsh` as its remote shell. Each
 * reads ssh's own configuration files.
 */
export function sshFamilyCode(words: readonly string[]): SshFamilyCode | null {
  const program = words[0]!;
  if (!(program in TAKES_VALUE)) return null;
  const code: SshFamilyCode = { values: [], commands: [], configs: [], fixed: [], hidden: [] };
  if (program === "ssh") {
    const call = sshCall(words);
    if (call.unseen) code.hidden.push("ssh");
    if (call.host === undefined) return code;
    sshOptions(call.options, code);
    return { ...code, fixed: SSH_CONFIGS };
  }
  if (program === "rsync") return rsyncCode(words, { ...code, fixed: SSH_CONFIGS });
  const read = getopt(words, 1, TAKES_VALUE[program]!);
  if (read === null) return code;
  if (optionsUnseen(program, read)) code.hidden.push(program);
  sshOptions(read.options, code);
  for (const { flag, value } of read.options) {
    if (flag === "S" || (flag === "D" && program === "scp")) code.commands.push([value!]);
    else if (flag === "D") code.values.push(value!);
    else if (flag === "b" && program === "sftp" && value !== "-")
      code.configs.push({ file: value!, how: "sftp-batch" });
  }
  return { ...code, fixed: SSH_CONFIGS };
}

/**
 * rsync's remote shell: `-e program`, `-eprogram` in a cluster, or `--rsh[=]program`. rsync reads
 * options after its operands too, so an operand the shell may make an option, `$O`, or a long
 * option or cluster letter it may change, `--$X` or `-v$X`, may set one Lervo does not see. A
 * value is no option: `-B "$N"`.
 */
function rsyncCode(words: readonly string[], code: SshFamilyCode): SshFamilyCode {
  const end = words.includes("--") ? words.indexOf("--") : words.length;
  for (let at = 1; at < end; at += 1) {
    const word = words[at]!;
    if (word.startsWith("--")) {
      if (MADE_LETTER.test(/^[^=]*/u.exec(word)![0])) code.hidden.push("rsync");
      if (word.startsWith("--rsh=")) code.values.push(word.slice("--rsh=".length));
      else if (word === "--rsh" && at + 1 < end) code.values.push(words[(at += 1)]!);
    } else if (/^-./u.test(word)) {
      // A cluster ending in a letter that takes a value takes the next word as that value.
      const own = getopt([word], 0, TAKES_VALUE.rsync!);
      const read =
        own ?? (at + 1 < end ? getopt([word, words[(at += 1)]!], 0, TAKES_VALUE.rsync!) : null);
      if (read === null) continue;
      if (read.unseen) code.hidden.push("rsync");
      const shell = read.options.find((option) => option.flag === "e");
      if (shell !== undefined) code.values.push(shell.value!);
    } else if (mayBeOption(word)) code.hidden.push("rsync");
  }
  return code;
}

/**
 * Whether an `sftp` call reads its commands from its standard input: given a host and no batch
 * file, or `-b -`, it runs the `!` lines it reads there.
 */
export function sftpReadsInput(words: readonly string[]): boolean {
  if (words[0] !== "sftp") return false;
  const read = getopt(words, 1, TAKES_VALUE.sftp!);
  if (read === null || read.at >= words.length) return false;
  return read.options.every((option) => option.flag !== "b" || option.value === "-");
}
