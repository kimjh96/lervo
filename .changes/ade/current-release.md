<!-- lervo-release package="@lervo/ade" version="0.27.8" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A project or agent image that could not be read names image_unreadable or image_too_large instead of a session host failure
- The session host keeps more than a day of the core's error log, at most 8 MiB on disk, instead of 2 to 5 hours, and only the core log sets that bound (pli_c17495ab, pli_e1cd10ff)
- The session host's call test now requires a draining core's late word to take nothing after the newer core ended; the session host's behavior is unchanged (Orin, #1842)
- When the session host asks a new core for the turns, it first tells the core it asked before with turns.unwatch, so a draining core stops giving out calls it drops.
