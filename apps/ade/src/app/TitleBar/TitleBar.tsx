import styles from "./TitleBar.module.css";

/** The strip at a view's top as tall as a header, which holds nothing and moves the window. */
export function TitleBar() {
  return <div className={styles.titlebar} data-tauri-drag-region />;
}
