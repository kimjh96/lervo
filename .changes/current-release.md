<!-- lervo-release package="@lervo/cli" version="0.89.0" schema="1" -->

## What's changed

- A conversation is told which records each agent turn named as its next steps: the core sends the work_next line to a session host that says it reads it, and advertises core.work_next.
- A sub-conversation whose remaining open work only the owner can move now closes by itself when idle; that work stays open in the owner list, and a stopped one keeps it.
- A turn Lervo delivers names its sending agent to a session host that asks for it: the core keeps the agent and a digest of the turn's text in the call's record, and gives fromAgentId only from that record, live and when a transcript is read back, never from a name in the text.
- An agent above may take a result the owner holds with lervo work done, as it may already send one back, so the owner is not left to close landed results.
- An agent whose model its role chose runs on its current role's tier after a role change, so the launch, the agent list, and a model change all name the same tier
- An agent's merge is no longer refused as unreadable when another agent's merge check runs at the same moment: each check fetches into its own refs and waits briefly for a base another check is updating.
- Fold the knowledge ledger once per open store until a new ledger event arrives, so a tool hook's knowledge delivery replays it once instead of up to four times.
- Hosted Claude Code sessions compact at a 200k-token context budget instead of near the model's 1M window, and ADR-0726's restored working state carries the agent on, cutting the context each call reads by about 70%.
- lervo work done, return, and ask refuse the whole command when the --learned lesson cannot be kept, change no record, and say what to fix, so the retry keeps both; a change of more than 16 files names their directories in the lesson.
- lervo work next takes work the agent asked a question about, whose answer brings it back.
- Let the health projection and attention's cached path read the knowledge lifecycle the last fresh inspection recorded for the revision, instead of always reporting it unavailable.
- Stop teammates' work-record changes from waking the knowledge worker while the owner's messages wait on a record of their own.
- Stop the health prefetch from reading the knowledge lifecycle cache a second time for a value the health projection never used.
- Stop the knowledge worker rerunning document freshness every cycle for debt whose finding is no longer reported.
- Work records are judged by what they wait for (ADR-0737): waiting records stop climbing and re-waking, lervo work wait --for links a record, and owner-held results close when their approved commit lands.
