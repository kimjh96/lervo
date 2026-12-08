// Where a statement takes the code it runs from (ADR-0743): a shell's `-c` script or script file,
// a here-document or here-string it feeds in, `git -c` values, `find -exec`, the text `watch` or
// `ssh` runs, the commands `parallel` runs, whether a program runs the commands on its standard
// input, and the code an interpreter's options carry (ADR-0761).

import { patternMakesOption } from "./shell-path-words.js";
import { XARGS_INPUT } from "./shell-wrappers.js";

/** Shell options whose value is the next word. */
const SHELL_TAKES_VALUE = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);

/**
 * A word PowerShell's command-line parser reads as one of `switches`: trimmed, then a dash, an en
 * dash, an em dash, a horizontal bar, or `/`, with a second like dash dropped, then any prefix of
 * a switch's name in any case that is at least as long as its shortest form.
 */
function powerShellSwitch(
  ...switches: readonly (readonly [name: string, shortest: string])[]
): RegExp {
  const prefixes = switches.map(
    ([name, shortest]) =>
      shortest +
      [...name.slice(shortest.length)].reduceRight((rest, letter) => `(?:${letter}${rest})?`, ""),
  );
  return new RegExp(
    String.raw`^\s*(?:([-\u2013\u2014\u2015])\1?|/)(?:${prefixes.join("|")})\s*$`,
    "iu",
  );
}
/** PowerShell's switches whose next word is code as written: `-Command` and `-CommandWithArgs`. */
const POWERSHELL_COMMAND = powerShellSwitch(
  ["command", "c"],
  ["commandwithargs", "commandwithargs"],
  ["cwa", "cwa"],
);
/** PowerShell's `-EncodedCommand`, whose next word is code in base64 that no word shows. */
const POWERSHELL_ENCODED = powerShellSwitch(["encodedcommand", "e"], ["ec", "e"]);
const POWERSHELL = /^(?:pwsh|powershell)$/u;
/**
 * Each interpreter's options whose next word is code in place of a script file, by its program:
 * a letter means one thing to one and another to the next, as `-r` is PHP's code and Node's or
 * Ruby's load, and `-p` is Node's code and Perl's loop around its script.
 */
const INLINE_CODE: readonly (readonly [program: RegExp, option: RegExp])[] = [
  [/^(?:python|pypy)/u, /^-[A-Za-z]*c$/u],
  [/^(?:node|nodejs|bun|tsx|ts-node)$/u, /^(?:--eval|--print|-[A-Za-z]*[ep])$/u],
  [/^perl/u, /^-[A-Za-z]*[eE]$/u],
  [/^(?:ruby|osascript|lua|Rscript|swift)$/u, /^-[A-Za-z]*e$/u],
  [/^php$/u, /^-[A-Za-z]*[rBRE]$/u],
  [POWERSHELL, POWERSHELL_COMMAND],
];
/** Perl's `-M` or `-m` with more than a module and its imports, which Perl runs as `use <text>;`. */
const PERL_USE_CODE = /^-[Mm]-?(?![\w:]+(?:=.*)?$)/su;

/** `watch`'s and `ssh`'s options whose value is the next word, and the operands before the command. */
const TEXT_RUNNERS: Readonly<
  Record<string, { takesValue: ReadonlySet<string>; operands: number }>
> = {
  watch: { takesValue: new Set(["-n", "--interval", "-d", "--differences"]), operands: 0 },
  ssh: {
    takesValue: new Set(
      "-B -b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w".split(" "),
    ),
    operands: 1,
  },
};

/** The here-strings a statement feeds in: `<<<word` or `<<< word`. */
export function hereStrings(written: readonly string[]): string[] {
  const texts: string[] = [];
  written.forEach((word, at) => {
    const operator = /^\d*<<<(.*)$/u.exec(word);
    const text = operator === null ? undefined : operator[1] !== "" ? operator[1] : written[at + 1];
    if (text !== undefined) texts.push(text);
  });
  return texts;
}

/**
 * The values of a `git -c name=value`: an alias whose value starts with `!` is shell code `git`
 * runs when the alias is its command; another value, such as `core.pager`, may name a program.
 */
export function gitConfigValues(words: readonly string[]): { code: string[]; values: string[] } {
  const code: string[] = [];
  const values: string[] = [];
  words.forEach((word, at) => {
    const value = word === "-c" ? words[at + 1] : /^-c(.+=.*)$/su.exec(word)?.[1];
    if (value === undefined) return;
    const alias = /^alias\.[^=]+=!(.*)$/su.exec(value)?.[1];
    if (alias === undefined) values.push(value);
    else code.push(alias);
  });
  return { code, values };
}

/**
 * The values of `options` in `words`: `-x value`, `--exec value`, `--exec=value`, or `-xvalue`;
 * with `optional`, only the forms that join the value to the option.
 */
export function optionValues(
  words: readonly string[],
  options: readonly string[],
  optional = false,
): string[] {
  const values: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    for (const option of options) {
      if (word === option && !optional && words[at + 1] !== undefined) {
        values.push(words[at + 1]!);
        at += 1;
      } else if (option.startsWith("--") && word.startsWith(`${option}=`))
        values.push(word.slice(option.length + 1));
      else if (!option.startsWith("--") && word.startsWith(option) && word.length > option.length)
        values.push(word.slice(option.length));
      else continue;
      break;
    }
  }
  return values;
}

/**
 * A word, or the value after its option's `=`, that Node's own URL parser reads as a `data:` URL:
 * the scheme in any case, around spaces, with the tabs and line breaks in it dropped.
 */
function dataUrl(word: string): URL | null {
  for (const text of [word, word.slice(word.indexOf("=") + 1)]) {
    if (!URL.canParse(text)) continue;
    const url = new URL(text);
    if (url.protocol === "data:") return url;
  }
  return null;
}

/** Bytes with each valid `%XX` decoded and anything else kept, as a `data:` URL's body is read. */
function percentDecoded(text: string): Buffer {
  const raw = Buffer.from(text, "utf8");
  const bytes: number[] = [];
  for (let at = 0; at < raw.length; at += 1) {
    const hex = raw[at] === 0x25 ? raw.subarray(at + 1, at + 3).toString("latin1") : "";
    if (/^[0-9a-f]{2}$/iu.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      at += 2;
    } else bytes.push(raw[at]!);
  }
  return Buffer.from(bytes);
}

/**
 * The texts a `data:` URL encodes, as Node loads it: the body percent-decoded, and that decoded
 * again from base64 when the media type says so in any case, since encoding hides `child_process`
 * from a pattern.
 */
function dataUrlTexts(word: string): string[] {
  const url = dataUrl(word);
  if (url === null) return [];
  const text = url.href.slice("data:".length);
  const comma = text.indexOf(",");
  const body = percentDecoded(text.slice(comma + 1));
  const base64 = comma !== -1 && /;\s*base64\s*$/iu.test(text.slice(0, comma));
  const plain = body.toString("utf8");
  return base64
    ? [plain, Buffer.from(body.toString("latin1"), "base64").toString("utf8")]
    : [plain];
}

/**
 * The code an interpreter's words carry besides its operands, whether on its command line or in a
 * variable of its options such as `NODE_OPTIONS`: whether an option is code in place of a script,
 * as `-e` or Perl's `-M5;system …`, and the text its `data:` URLs encode, which Node runs before
 * the script it is still given, as it does a file `--import` names. `hidden` is code no word
 * shows, as PowerShell's `-EncodedCommand`, which Lervo does not decode to read.
 */
export function interpreterCode(words: readonly string[]): {
  inline: boolean;
  hidden: boolean;
  decoded: string[];
} {
  const options = words.slice(1);
  const decoded = options.flatMap(dataUrlTexts);
  const code = INLINE_CODE.find(([program]) => program.test(words[0]!))?.[1];
  const hidden =
    POWERSHELL.test(words[0]!) && options.some((word) => POWERSHELL_ENCODED.test(word));
  const inline =
    hidden ||
    (code !== undefined && options.some((word) => code.test(word))) ||
    (/^perl/u.test(words[0]!) && options.some((word) => PERL_USE_CODE.test(word)));
  return { inline, hidden, decoded };
}

/** Interpreters whose inline code ends their options: what follows it is the code's arguments. */
const CODE_ENDS_OPTIONS = /^(?:python|pypy|pwsh|powershell)/iu;
/** awk's options whose value is the next word: a variable, a separator, or a file of code. */
const AWK_VALUES = /^(?:-[vFfEil]|--(?:assign|field-separator|file|exec|include|load))$/u;
/** gawk's options whose value is program text, as its operand is where no option gives one. */
const AWK_CODE = /^(?:-e|--source)$/u;
/** awk options that give the program, so that its first operand is a file or an assignment. */
const AWK_PROGRAM = /^(?:-[fEe]|--(?:file|exec|source)(?:=|$))/u;

/**
 * The words of an interpreter's command line the shell makes so that Lervo cannot tell what it
 * runs, as `made` says the shell may make a word other than it is written: before its first
 * operand, any option or option's value so made, which may be another option, as
 * `node -[r] ./h.js a.js`; the inline code an option passes, or awk's program, so made, which is
 * code Lervo cannot see, as `python3 -c "$CODE"`; and the operand when it may make an option
 * first: `node $O a.js`, `node {-r,./h.js} a.js`. `values` are the places of the other options'
 * values, as `-r`'s. Code the shell keeps as written is another language's text, whose `$` is its
 * own: `perl -e '$x'`, `awk '{print $1}'`.
 */
export function interpreterExpansions(
  words: readonly string[],
  values: readonly number[],
  made: (text: string) => boolean,
): string[] {
  const program = words[0]!;
  const awk = /awk$/u.test(program);
  const code = awk ? AWK_CODE : INLINE_CODE.find(([name]) => name.test(program))?.[1];
  const found: string[] = [];
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (word.startsWith("-") || values.includes(at)) {
      if (made(word)) found.push(word);
      const value = words[at + 1];
      if (code?.test(word) === true) {
        if (value !== undefined && made(value)) found.push(value);
        if (CODE_ENDS_OPTIONS.test(program)) break;
        at += 1;
      } else if (awk && AWK_VALUES.test(word)) at += 1;
    } else {
      const script = awk && !words.some((each) => AWK_PROGRAM.test(each));
      if (made(word) && (script || /^[$`]/u.test(word) || patternMakesOption(word)))
        found.push(word);
      break;
    }
  }
  return found;
}

/** The commands a `find` runs with `-exec`, `-execdir`, `-ok`, or `-okdir`, each to its `;` or `+`. */
export function findCommands(words: readonly string[]): string[][] {
  const commands: string[][] = [];
  for (let at = 1; at < words.length; at += 1) {
    if (!/^-(?:exec|execdir|ok|okdir)$/u.test(words[at]!)) continue;
    const end = words.findIndex((word, index) => index > at && (word === ";" || word === "+"));
    commands.push(words.slice(at + 1, end === -1 ? words.length : end));
    at = end === -1 ? words.length : end;
  }
  return commands;
}

/**
 * The command text `watch` or `ssh` runs: its words after its options and operands, joined;
 * `input` for an `ssh` given none, which runs what its standard input says; null for another
 * program.
 */
export function textRun(words: readonly string[]): string | "input" | null {
  const runner = TEXT_RUNNERS[words[0]!];
  if (runner === undefined) return null;
  let at = 1;
  while (at < words.length && words[at]!.startsWith("-"))
    at += runner.takesValue.has(words[at]!) ? 2 : 1;
  const text = words.slice(at + runner.operands).join(" ");
  return text === "" && words[0] === "ssh" ? "input" : text;
}

/** GNU `parallel`'s options whose value is the next word. */
const PARALLEL_TAKES_VALUE = new Set(
  "-j --jobs -P --max-procs -S --sshlogin --slf --sshloginfile -a --arg-file -C --colsep -d --delimiter -E --eof -I --joblog --results --res --tmpdir --delay --timeout --retries -n --max-args -N -L --max-lines -s --max-chars --env --halt --memfree --load --nice --workdir --wd --basefile --bf --return --tagstring --tag-string --rpl --sshdelay --termseq --limit --tf --transferfile".split(
    " ",
  ),
);
/** A source of `parallel`'s arguments: `:::` writes them, `::::` names files of them. */
const PARALLEL_SOURCE = /^::::?\+?$/u;
/** A string `parallel` replaces with an argument: `{}`, `{.}`, `{/}`, `{//}`, `{/.}`, `{#}`, `{%}`. */
const PARALLEL_REPLACES = /\{(?:\d*(?:\.|\/|\/\/|\/\.)?|#|%)\}/gu;

/**
 * What GNU `parallel` runs, each through a shell: the text of its words after its options, up to
 * its first source of arguments, with each argument where a replacement string is, or at the end,
 * as `XARGS_INPUT`. With no command, its arguments are the commands: those a `:::` source writes,
 * and the files of those a `::::` source or `-a` names. Null for a `parallel` with none of these,
 * which runs the lines of its input (`queuedCode`).
 */
export function parallelCommands(
  words: readonly string[],
): { readonly texts: string[]; readonly files: string[] } | null {
  const files: string[] = [];
  let at = 1;
  while (at < words.length && words[at]!.startsWith("-") && !PARALLEL_SOURCE.test(words[at]!)) {
    if (words[at] === "-a" || words[at] === "--arg-file") files.push(words[at + 1] ?? "");
    at += PARALLEL_TAKES_VALUE.has(words[at]!) ? 2 : 1;
  }
  const source = words.findIndex((word, index) => index >= at && PARALLEL_SOURCE.test(word));
  const command = words.slice(at, source === -1 ? undefined : source).join(" ");
  if (command !== "") {
    const filled = command.replace(PARALLEL_REPLACES, XARGS_INPUT);
    return { texts: [filled === command ? `${command} ${XARGS_INPUT}` : filled], files: [] };
  }
  if (source === -1 && files.length === 0) return null;
  const texts: string[] = [];
  let kind = "";
  for (const word of source === -1 ? [] : words.slice(source)) {
    if (PARALLEL_SOURCE.test(word)) kind = word.startsWith("::::") ? "files" : "texts";
    else (kind === "files" ? files : texts).push(word);
  }
  return { texts, files };
}

/**
 * Where a shell's code comes from: its `-c` script, the script file it runs, which Lervo does not
 * read, or `input` when it reads its standard input.
 */
export function shellCode(
  words: readonly string[],
): { script: string } | { file: string } | "input" {
  let runsScript = false;
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") {
      const next = words[at + 1];
      return runsScript ? { script: next ?? "" } : next === undefined ? "input" : { file: next };
    }
    if (word === "-") return "input";
    if (word === "--command" || word === "-c") runsScript = true;
    else if (word.startsWith("--command=")) return { script: word.slice("--command=".length) };
    else if (SHELL_TAKES_VALUE.has(word)) at += 1;
    else if (/^[-+][A-Za-z]+$/u.test(word)) {
      if (word.startsWith("-") && word.includes("c")) runsScript = true;
      if (word.startsWith("-") && word.includes("s") && !runsScript) return "input";
    } else if (!word.startsWith("-")) return runsScript ? { script: word } : { file: word };
  }
  return "input";
}

/**
 * Where a program that schedules or fans out commands takes them from: `at` and `batch` run their
 * standard input, or the file `-f` names; `parallel` with no `:::` arguments runs the lines of its
 * standard input when it is given no command. Null for another program, or a `parallel` that
 * fills a command it is given.
 */
export function queuedCode(words: readonly string[]): { file: string } | "input" | null {
  const program = words[0];
  if (program === "at" || program === "batch") {
    const at = words.indexOf("-f");
    const file = at === -1 ? undefined : words[at + 1];
    return file === undefined ? "input" : { file };
  }
  if (program === "parallel" && !words.some((word) => /^:::+$/u.test(word)))
    return words.slice(1).every((word) => word.startsWith("-")) ? "input" : null;
  return null;
}
