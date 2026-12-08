<!-- lervo-release package="@lervo/cli" version="0.94.0" schema="1" -->

## What's changed

- A --learned-path that is a directory in the checkout names that directory as the lesson's subject, with or without a trailing slash, instead of its parent.
- A lesson kept with --learned and paths alone joins only a lesson whose subject Lervo named from its paths, now recorded on each lesson and backfilled once for older ones, and never replaces a topic the agent named.
- A lesson kept with --learned on root files or .changes alone is refused before the work changes, naming --learned-new-subject; a release intent beside a package's files no longer names the subject.
- A rule violation recorded after its turn's Stop, or written by a held turn after its hold, is sent back at the session's next Stop, and lervo knowledge rules violations shows it as not held yet until then.
- Agent memory lessons now record whether the agent or Lervo named their subject, so another checkout's backfill never marks a subject the agent named as one paths can join.
- An agent can give or hand a step of its own record to its own sub-conversation without work_upward, and work moved up under a closed record, by a hand-back, a repeated question, or a removed conversation, goes to the owner instead of that record's requester.
- Background knowledge maintenance recovers when the owner deletes the verification suite its delegation binds: the delegation rebinds to the suite seeding selects now, or to Lervo's default suite, and a missing suite directory is reported as a missing suite.
- Background verification and provider discovery now use the PATH of the owner's interactive login shell, so tools added only in ~/.zshrc, such as bunx, resolve
- Document freshness asks a finding whose changed-path diffs are over the request bound page by page, each page with whole diffs, so it can settle no_change_needed or propose an edit instead of being deferred.
- Estimate a document freshness cross-check round and an assessment without usage at the measured per-call cost, 7,500 tokens plus 0.375 per request byte, instead of four bytes per token.
- Join a lesson to a path only when the path is the lesson's own path or lies under it as a directory, not when it merely shares a name prefix.
- Judge a turn answered without its context from the prompt that started it, so its second Stop and a later rejudgment find it.
- Keep a turn judgment record that cannot be read: Lervo never writes over it, reads it as empty, or writes one too large to read, and the attention report asks first for lervo host upgrade --follow --apply --once when a newer CLI may have written it (turn_judgments_unreadable).
- lervo upgrade --knowledge-store resumes a local knowledge store move whose cleanup commit was held, such as by a stale Git index lock, instead of reporting the verified move as current; unasked, the stage reports knowledge_store_cleanup_pending.
- lervo upgrade activates event schema 24, the newest schema the release reads, once every configured reader reads it, so turn rule checks, launch deliveries, and memory measures are recorded; the rollback floor is 0.93.0.
- Name a crossed peer message's parent or sub relation from the conversation links again, live and when a transcript is read back.
- Name an agent's memory as growing only when four back-to-back weekly rises each pass every earlier week, judged once an earlier week has been dropped, so neither a level memory whose lessons are rewritten nor a new agent's first weeks trigger the growth notice.
- Owner-rule intake now derives the new rule's enforcement profile with a proposal and an independent check, stores it in the same knowledge version as the rule, and prints an enforcement line; a profile it could not derive leaves the rule visible as no_profile.
- Owner-turn capture keeps an assessment whose cross-check waits instead of assessing the turn again, and while turns run the foreground share alternates between capture and knowledge convergence, so convergence no longer waits behind capture indefinitely.
- Owner-turn capture reads the instruction catalog and practice state only after its provider call is admitted, so a cycle deferred while a turn runs no longer scans the repository.
- Refusals and calls for an unapproved result name each reviewer's word that holds it, including a problem kept through a handed-on review
- State that a tool hook's memory selection time rides the first delivery recorded after its calls chose, and pin that a served hook never starts beside warming.
- The knowledge resident now derives and stores the enforcement profile of an owner rule in force that has none for its current text, one rule per cycle, so a rule intake could not place does not stay no_profile until the owner sets one.
- The operating attention contract no longer promises a lervo upgrade blocker for a stale Git index lock; the attention item is where it shows, and the unused fixed-text form of its instruction is removed.
- When an agent's memory grows four weeks running, Lervo opens one work record for the maintainer of the ways out, sends back a result that did not stop the growth, and closes the record once a week ends without growing.
- Write one not-given mark per revision for an owner's message a restarted core still finds unsure.
