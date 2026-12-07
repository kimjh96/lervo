<!-- lervo-release package="@lervo/cli" version="0.91.0" schema="1" -->

## What's changed

- A normal answer on a provider ends every usage-limit hold on that provider, of any agent, so agents held by a lifted limit are called again; a hold keeps the provider that met the limit.
- A turn judgment reads a turn from its start when a queued prompt replaced its marker, a second Stop records the correction on the held turn and every turn its hold named, and neither it nor the resident undoes the other's judgment.
- An agent can drop or withdraw its own owner question record after the conversation that asked it was removed.
- Give each owner rule an enforcement profile and a daily per-rule report for CLI users.
- Hold a turn once when a named next step is another agent's record that nothing in the turn changed for that agent
- Hold a turn once when its last message promises work that no open work record covers, judged and checked by the turn judgment against the agent's open records and their done-when.
- Judge agent names in every message of a turn, mark the work_mentions line with turn, and log why a turn end could not be saved
- Judge an owner rule with a tool_call point and no narrower scope in every turn that made a call or a checked write, since delivery gives it to each call, instead of never.
- Judging an unchecked turn again keeps every violation an earlier judgment confirmed, and its rule's violated result, whatever the new judgment answers, so a held turn keeps the violation it was held for.
- Keep the knowledge resident's judgment of an earlier turn that it recorded while a session's first Stop judged the same turn, instead of writing the Stop's result over it.
- lervo work counts a merge an agent commits itself as new for what it wrote there, such as a resolved conflict, so a send-back that names it is no longer refused as not new.
- Make a declined document proposal stay declined, and fail a decline that removed nothing instead of printing Declined
- Operating attention and `lervo knowledge rules violations` name each held turn whose correction no judgment reached, with the reason, instead of reading it as not put right.
- Show owner rule scope derivation the files each repository area holds, so a rule about a mechanism is placed from where its code lives instead of left unsure for low confidence, and derive rules left unsure on the old map again at once.
- Stop asking a turn held at Stop to end with the same message again, so the conversation shows it once, and carry the answer the hold followed, named with @ or not, with the work handed over after the hold.
- The knowledge resident judges turns their Stop left unchecked while other turns run, one call at a time outside the foreground share, and a turn with no transcript range reads as unjudged at once.
- Work records read Lervo as a party, a requester that is never a worker, and agent memory that grew four weeks in a row is named in the after-the-fact notice with its largest subjects; growth.json keeps why none merged, was superseded, or retired.
