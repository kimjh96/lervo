import { useWorkspaceStore } from "../../../workspaces";
import { type Origin, OriginMarkerView } from "../OriginMarkerView/OriginMarkerView";

/**
 * Where a message from elsewhere came from, at the end of its sender's speaker line (ADE design
 * patterns, "Messages from elsewhere"): one quiet arrow and no words, since knowing that it came
 * from elsewhere is enough until the person asks. Pressing it, or Return or Space on it, opens a
 * glass popover under it with the conversation's title, which opens that conversation, where the
 * message ran, and when it was sent. Escape, a press outside, or the focus leaving closes it, and
 * the focus returns to the marker. Its accessible name says the same in one sentence.
 */
export function OriginMarker(props: { origin: Origin; sentAtMs: number }) {
  const { origin } = props;
  const known = useWorkspaceStore((store) =>
    store.workspaces.find((workspace) => workspace.workspaceId === origin.workspaceId),
  );
  const select = useWorkspaceStore((store) => store.select);
  return (
    <OriginMarkerView
      relation={origin.relation}
      title={known === undefined ? null : (known.title ?? known.branch)}
      sentAtMs={props.sentAtMs}
      onOpen={() => select(origin.workspaceId)}
    />
  );
}
