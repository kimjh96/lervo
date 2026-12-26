// A slow host's order, made on purpose. A timer that a driver's fake clock runs only queues React's
// render, as a message to the page itself; a loaded runner can start the driver's next call before
// that message comes. How often it does depends on the runner's speed, so a check that waits for it
// to happen fails one run in many. Here the messages posted while they are held come only once the
// next call has begun, in the order they were posted.

/**
 * Runs in the page before its own scripts. `__lateWork.hold()` holds each message posted from now
 * on, and `__lateWork.release()` posts those held.
 */
export function holdPageWork() {
  const post = MessagePort.prototype.postMessage;
  let held = null;
  MessagePort.prototype.postMessage = function (...args) {
    if (held === null) post.apply(this, args);
    else held.push(() => post.apply(this, args));
  };
  globalThis.__lateWork = {
    hold() {
      held ??= [];
    },
    release() {
      const due = held ?? [];
      held = null;
      for (const each of due) each();
    },
  };
}
