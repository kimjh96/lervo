import styles from "./MiddleTruncate.module.css";

/** A path's folders and its last part with the slash before it, so the folders give way first. */
export function pathParts(path: string): { head: string; tail: string } {
  const cut = path.replace(/\/+$/u, "").lastIndexOf("/");
  // The slash goes with the last part, so a cut folder still reads as a folder: `app…/File.css`.
  return cut < 0 ? { head: "", tail: path } : { head: path.slice(0, cut), tail: path.slice(cut) };
}

/**
 * A path or identifier that truncates in the middle (ADE design system, "Truncation"): its folders
 * shorten with an ellipsis first, and its last part, the file's own name, stays whole until no
 * folder is left to give way, so the end that tells files apart is never the end that is cut. The
 * whole path is its tooltip. It sets no face; the place it sits in does.
 */
export function MiddleTruncate(props: { text: string; className?: string | undefined }) {
  const { head, tail } = pathParts(props.text);
  return (
    <span
      className={props.className === undefined ? styles.path : `${styles.path} ${props.className}`}
      title={props.text}
    >
      {/* motion: Fixed parts */}
      {head === "" ? null : <span className={styles.head}>{head}</span>}
      <span className={styles.tail}>{tail}</span>
    </span>
  );
}
