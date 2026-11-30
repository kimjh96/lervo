<!-- lervo-release package="@lervo/cli" version="0.75.2" schema="1" -->

## What's changed

- A context server lane that crashed on the hook it ran is no longer replaced at once, a passed connection nobody will answer is closed in every case, and the follower counts a server exit as by design only after the server said it listens.
- Keep the answers a conversation's agents owe each other across a restart of the resident core, and return the answer of a delivered turn that ended while no process followed it.
- The context server hands a hook that arrives while it serves one to a lane process instead of declining it. Up to two lanes start on overflow and stop after five unused minutes. A server or lane that exits after a served hook's abandoned work restarts without a growing delay.
- The core names the conversation a peer message crossed from, with origin, for a session host that asks for it, so a room view keeps it.
- When the host release follower sees a newer published CLI release, it wakes only the repositories whose knowledge publication merge is held on release_in_flight, so the held merge is read again without a timer or polling.
