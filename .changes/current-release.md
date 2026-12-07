<!-- lervo-release package="@lervo/cli" version="0.92.0" schema="1" -->

## What's changed

- A lesson kept with lervo work done --learned no longer drops another session's text kept beside the lesson it replaces, and names its session as memory records do.
- A release pull request refused for being behind main is told to rerun the ADE preparation workflow when its tip is the release bot's ADE preparation, and to update the branch for a preparation committed by hand.
- Add lervo agent memory report, which measures how often committed work is corrected with and without a lesson on its paths, and how often lessons are used, over a window.
- An agent's calls now go out in the order they fell due, so a new assignment reaches a busy agent whose older records keep changing.
- Background knowledge convergence leaves a stage queued, instead of waiting on host capacity, when the resident's turn spent its one provider call, and asks again in the same turn for a rejected answer, including a rejected normalization shard split into one-document calls.
- Escalate an agent's repeated owner-rule violations: from a second turn in a day its prompts quote them, and from a third the owner's attention names the repeat and the resident records each turn as weight evidence, raising a normal rule to required until 30 days pass without one.
- Judge a session's first turn from the start of the transcript its prompt found absent, so a check it leaves unfinished stays unchecked and a later Stop or the knowledge resident judges it, instead of reading as unjudged at once.
- The Stop check now reads every message of a Claude turn, so a name in an earlier message that no work reached keeps the turn open once, instead of only the last message being checked.
