// Where a statement takes the code it runs from (ADR-0743): a shell's `-c` script or script file,
// a here-document or here-string it feeds in, `git -c` values, `find -exec`, the text `watch` or
// `ssh` runs, whether a program runs the commands on its standard input, and the code an
// interpreter's options carry (ADR-0761).

/** Shell options whose value is the next word. */
const SHELL_TAKES_VALUE = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
/** An interpreter option whose value, or whose next word, is code rather than a script file. */
const INLINE_CODE = /^-(?:-eval|-print|-command|[A-Za-z]*[ceEpr])$/u;
/** Perl's `-M` or `-m` with more than a module and its imports, which Perl runs as `use <text>;`. */
const PERL_USE_CODE = /^-[Mm]-?(?![\w:]+(?:=.*)?$)/su;
/** A `data:` URL, which Node loads as a module: its media type and its encoded text. */
const DATA_URL = /(?:^|=)data:([^,]*),(.*)$/su;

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

/** The text a `data:` URL encodes: base64 or percent-encoding hides `child_process` from a pattern. */
function dataUrlText(word: string): string | null {
  const url = DATA_URL.exec(word);
  if (url === null) return null;
  if (/;base64$/iu.test(url[1]!)) return Buffer.from(url[2]!, "base64").toString("utf8");
  try {
    return decodeURIComponent(url[2]!);
  } catch {
    return url[2]!;
  }
}

/**
 * The code an interpreter's words carry besides its operands, whether on its command line or in a
 * variable of its options such as `NODE_OPTIONS`: whether an option is code rather than a file,
 * as `-e`, a `data:` URL, or Perl's `-M5;system …`, and the text the `data:` URLs encode.
 */
export function interpreterCode(words: readonly string[]): { inline: boolean; decoded: string[] } {
  const options = words.slice(1);
  const decoded = options.flatMap((word) => dataUrlText(word) ?? []);
  const inline =
    decoded.length > 0 ||
    options.some((word) => INLINE_CODE.test(word)) ||
    (/^perl/u.test(words[0]!) && options.some((word) => PERL_USE_CODE.test(word)));
  return { inline, decoded };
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
