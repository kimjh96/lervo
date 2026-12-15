import { type ComponentProps, useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import type { NoticeDetail as Detail } from "./NoticeDetail";

type DetailView = typeof Detail;

// A notice's detail shows only once a person opens the footer's line, so it and its sentences load
// as their own chunk and the start screen's bundle carries none of them (ADE performance, "Size").
// The footer loads it when a line that opens first shows, and opens the line only once it is in,
// so the details' space opens to its full size (ADE motion, "Space").
let loaded: DetailView | null = null;
let loading: Promise<DetailView> | null = null;
const load = (): Promise<DetailView> =>
  (loading ??= withMessages("notice-detail", () => import("./NoticeDetail")).then(
    (module) => (loaded = module.NoticeDetail),
  ));

/** Loads the details' chunk; resolves once a detail renders at once. */
export function loadNoticeDetails(): Promise<void> {
  return load().then(() => undefined);
}

/** A footer notice's detail, from its chunk. */
export function NoticeDetail(props: ComponentProps<DetailView>) {
  const [View, setView] = useState<DetailView | null>(() => loaded);
  useEffect(() => {
    if (View === null) void load().then((view) => setView(() => view));
  }, [View]);
  // motion: Details open only after loadNoticeDetails resolves, so this renders at once
  return View === null ? null : <View {...props} />;
}
