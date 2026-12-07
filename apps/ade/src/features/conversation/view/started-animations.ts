/**
 * Cancels the animations of `started` that run inside `root` or on an element no longer shown, and
 * forgets them. Only these: a working label's sweep is a CSS animation of the label's own, and a
 * cancelled CSS animation stays off for as long as its element stays, so the band would stop. An
 * animation the line started in another place stays, to be cancelled with that place.
 */
export function cancelStarted(started: Set<Animation>, root: Pick<Element, "contains">): void {
  for (const animation of started) {
    const effect = animation.effect;
    const target = effect !== null && "target" in effect ? (effect as KeyframeEffect).target : null;
    if (target !== null && target.isConnected && !root.contains(target)) continue;
    animation.cancel();
    started.delete(animation);
  }
}
