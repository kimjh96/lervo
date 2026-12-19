import { FloatingCard, InlineAlert, Presence } from "@lervo/ui";

import { ChunkFailure } from "../../../chunks";
import type { OpenFailed } from "../model/open-failure";
import { OpenFailure } from "./OpenFailure";
import { usePartFailure } from "./parts";

/**
 * What the conversation could not do, floating over its top: opening it (`error`), before all
 * else, or loading a part it shows from its own chunk, whose text then stays plain and whose
 * pressed image opens nothing.
 */
export function PaneFailure(props: { error: OpenFailed | null; className: string | undefined }) {
  const { error } = props;
  const partFailure = usePartFailure();
  return (
    <Presence dwell={false}>
      {error !== null ? (
        <FloatingCard className={props.className}>
          <InlineAlert size="meta">
            <OpenFailure failure={error} />
          </InlineAlert>
        </FloatingCard>
      ) : partFailure !== null ? (
        <FloatingCard className={props.className}>
          <ChunkFailure code={partFailure} size="meta" place="inline" />
        </FloatingCard>
      ) : null}
    </Presence>
  );
}
