<!-- lervo-release package="@lervo/cli" version="0.88.0" schema="1" -->

## What's changed

- A lervo work return that names a fix keeps it when the review was made without --reviews, and a named commit that holds nothing new is refused with the reason instead of being dropped.
- Agent memory rests on evidence instead of growing: an entry goes dormant when the base branch deleted every path it names, when its text reached 10 sessions with no acknowledgement, or when a later entry names it with lervo agent memory record --supersedes.
- End an agent's usage-limit holds as soon as one of its turns answers normally instead of waiting for the named reset, and say so when a change leaves a record with a held agent.
- Every turn of a conversation's agent names the records behind its next steps, or none: lervo work next and --next on each move, checked as records, and a turn that named none is held once at its end.
- Fold the knowledge ledger in time linear in its changes, so a tool hook's knowledge delivery no longer runs past its deadline and replaces the context server as the store grows.
- Let a context server process wait up to its run limit for work a hook left running, so a host-wide stall of a few seconds no longer replaces the server or a lane.
- Let an agent hand Lervo a wait that outlives its session: lervo work wait --run runs its program apart from the session, --until waits for a time, and the core starts the agent's next turn when it ends.
- Place a just-captured owner rule's scope in the cycle that captures it: its proposal and check run outside the 15-minute foreground share, at most two calls per rule text, still one at a time and never while the provider is paused.
- Place an owner rule's scope where it is written: intake stores the rule and its scope in one version, and lervo knowledge rules derive places a stored rule now; the resident applies stored rules before its scope cycle.
- Refuse an agent's merge of a release pull request that is behind the base, hold other merges in a release merge window until it merges, and treat gh api merges as merges (ADR-0725).
- Start an agent session with the text of the lessons nearest its work, each with its memory ID and how to count it used.
- The shell-line reader tells a flag the line typed, such as -h or --version, from a help lookup the line only implies, so the ADE never shows a flag nobody typed.
- Two sessions writing one agent memory subject lose no update: the store decides each write on the version the session saw, keeps a text written from a moved base beside the current one, and delivers both until the agent writes them as one.
