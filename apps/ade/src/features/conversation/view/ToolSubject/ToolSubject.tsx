import type { ToolDetail } from "@lervo/session-host-contract";
import { MiddleTruncate } from "@lervo/ui";

import styles from "./ToolSubject.module.css";

/** Subjects shown in the mono face, and those shown in quotes. */
const MONO = new Set(["path", "command", "pattern", "url"]);

const QUOTED = new Set(["pattern", "query"]);

export function ToolSubject(props: { subject: ToolDetail["subject"]; short: string | undefined }) {
  const { subject, short } = props;
  const quoted = QUOTED.has(subject.kind);
  return (
    <span className={styles.subject} data-mono={MONO.has(subject.kind) ? "true" : undefined}>
      {/* A path truncates in the middle, so the file's own name stays whole. */}
      {/* motion: Fixed parts */}
      {subject.kind === "path" ? (
        <MiddleTruncate text={subject.text} />
      ) : quoted ? (
        `"${subject.text}"`
      ) : (
        (short ?? subject.text)
      )}
    </span>
  );
}
