import type { Ref } from "react";

import { type Phase, opensEnd } from "../clause-change";
import { layerKey } from "../clause-crossing";
import shared from "../status-sentence.module.css";
import styles from "./ClauseCrossing.module.css";
import { ClauseWords } from "../ClauseWords";
import { ClauseComma } from "../ClauseComma";

/**
 * The sentence while it changes: each clause in its place, a clause that leaves still there as it
 * closes, every words a place holds over one another at its start edge, and the new clauses
 * measured unseen so each place knows the width it moves to. The words that come stand still where
 * the room will cut them, and the words that go where it did.
 */
export function ClauseCrossing({
  phase,
  cut,
  shownCut,
  ref,
}: {
  phase: Extract<Phase, { kind: "crossing" }>;
  cut: boolean;
  shownCut: boolean;
  ref: Ref<HTMLSpanElement>;
}) {
  return (
    <span ref={ref} className={shared.sentence}>
      {phase.places.map((place, at) => (
        <span
          key={place.key}
          data-place={place.key}
          className={shared.clause}
          data-moving=""
          data-open-end={opensEnd(phase.places, at) ? "" : undefined}
          data-rides={place.after?.to === 1 ? "" : undefined}
          aria-hidden={place.target === null ? true : undefined}
        >
          <span data-box="" className={shared.box}>
            {place.layers.map((layer, index) => {
              const key = layerKey(layer.item);
              const comes = place.target !== null && key === layerKey(place.target);
              return (
                <span
                  key={key}
                  data-words={key}
                  className={index === 0 ? undefined : styles.over}
                  style={layer.mounts === 0 ? { opacity: 0 } : undefined}
                  aria-hidden={comes ? undefined : true}
                >
                  <ClauseWords kind={layer.item.kind} still={comes ? cut : shownCut}>
                    {layer.item.text}
                  </ClauseWords>
                </span>
              );
            })}
          </span>
          {/* motion: Separators */}
          {place.after === null ? null : (
            <ClauseComma show after hidden={place.after.mounts === 0} />
          )}
        </span>
      ))}
      <span data-measure="" className={shared.measure} aria-hidden="true">
        {phase.next.map((item, at) => (
          <span key={item.key} data-candidate={item.key} className={shared.candidate}>
            <span data-words="">
              <ClauseWords kind={item.kind} still>
                {item.text}
              </ClauseWords>
            </span>
            <ClauseComma show={at < phase.next.length - 1} after />
          </span>
        ))}
      </span>
    </span>
  );
}
