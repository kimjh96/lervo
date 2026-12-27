// A file or a folder dragged over the window. The page hears the events the shell sends for a real
// drag, so a scene goes through the app's own path and no pointer moves.

/** Tells the page that `path` is held over the window, or was dropped on it. */
export async function dragOver(what: "enter" | "drop", path: string): Promise<void> {
  const [{ emitTo, TauriEvent }, { getCurrentWebview }] = await Promise.all([
    import("@tauri-apps/api/event"),
    import("@tauri-apps/api/webview"),
  ]);
  await emitTo(
    { kind: "Webview", label: getCurrentWebview().label },
    what === "enter" ? TauriEvent.DRAG_ENTER : TauriEvent.DRAG_DROP,
    { paths: [path], position: { x: 0, y: 0 } },
  );
}
