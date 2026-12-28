import { type Dispatch, Fragment, type SetStateAction, useMemo } from "react";

import { Arriving } from "../motion";
import { OwnLayer } from "../presence-layers";
import { type Layer, type PresenceState, showsNothing } from "../presence-layers";

/** What a layer of a place renders, told of the layer it stands in. */
export function LayerPresence(props: {
  layer: Layer;
  /** Whether what holds the place still arrives. */
  holderArrives: boolean;
  setState: Dispatch<SetStateAction<PresenceState>>;
}) {
  const { layer, setState } = props;
  const { id } = layer;
  const leaving = layer.leaving !== false;
  const own = useMemo(
    () => ({
      leaving,
      setEmpty: (empty: boolean) => setState((current) => showsNothing(current, id, empty)),
    }),
    [id, leaving, setState],
  );
  return (
    <OwnLayer.Provider value={own}>
      <Arriving.Provider value={props.holderArrives || (!leaving && !layer.still)}>
        <Fragment key={layer.key}>{layer.node}</Fragment>
      </Arriving.Provider>
    </OwnLayer.Provider>
  );
}
