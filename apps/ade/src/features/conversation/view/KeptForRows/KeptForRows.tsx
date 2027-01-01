import { type ReactNode, useState } from "react";

import { listPaces } from "../../model/pacing";
import { PaintedTeams, PaintedTeamsProvider } from "../late-mentions";
import { ListPaces } from "../paced";

/**
 * Keeps what a row goes on with when the list takes it away and mounts it again, for as long as the
 * conversation is open: a streaming reply's pace, and the team its text was first painted with.
 */
export function KeptForRows(props: { children: ReactNode }) {
  const [paces] = useState(listPaces);
  const [teams] = useState(() => new PaintedTeams());
  return (
    <PaintedTeamsProvider value={teams}>
      <ListPaces value={paces}>{props.children}</ListPaces>
    </PaintedTeamsProvider>
  );
}
