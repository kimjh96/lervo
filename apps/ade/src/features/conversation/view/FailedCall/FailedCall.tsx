import styles from "../tool-lines.module.css";

/**
 * A failed call names what was typed after `lervo` in the mono face, its subcommand and its flag
 * as the line spells it, such as `work assign --help`, `-h`, or `--version`, since a past-tense
 * sentence would say that what failed happened. A help lookup the line only implies, a bare
 * `lervo` or a command group alone, adds no flag, and a bare `lervo` names nothing, as a tool line
 * with no subject does; its "failed" is at the line's end (Mira, pli_045b3140; Orin,
 * pli_d38f64de).
 */
export function FailedCall(props: { command: string; typedFlag: string | undefined }) {
  const typed = [props.command, props.typedFlag ?? ""].filter((part) => part !== "").join(" ");
  return typed === "" ? null : <span className={styles.inlineCommand}>{typed}</span>;
}
