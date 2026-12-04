/**
 * The fades a Presence layer turns around when its content comes back (ADE motion, principle 6):
 * the layer's own leaving, and the leaving that glass which rose runs on its surface and on what
 * the surface holds, which close by their glass while the layer itself stays whole (principle 13).
 * A loop never ends, so it is never turned, and a layer nested deeper belongs to its own Presence.
 */
export function fadesOf(layer: Element): Animation[] {
  return layer.getAnimations({ subtree: true }).filter((animation) => {
    const effect = animation.effect;
    const target = effect !== null && "target" in effect ? (effect as KeyframeEffect).target : null;
    const depth =
      target === layer
        ? 0
        : target?.parentElement === layer
          ? 1
          : target?.parentElement?.parentElement === layer
            ? 2
            : null;
    return depth !== null && animation.effect?.getComputedTiming().iterations !== Infinity;
  });
}
