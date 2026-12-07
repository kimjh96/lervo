<!-- lervo-release package="@lervo/cli" version="0.93.0" schema="1" -->

## What's changed

- A turn that ends on the core process being replaced no longer holds the new process's calls for that agent until the session ends
- Freshness reads its state from the store view it writes, and bounds each generation request by the candidate's token budget before the call, so a large document no longer pays for a call it then rejects.
- Knowledge store reads fold only the ledger events after their last fold, and agent memory entries are parsed once per open store, so a long-lived store no longer slows every write.
- lervo knowledge rules enforcement set --from <file> stores many owner rules' enforcement profiles as one knowledge version, so each session acknowledges the change once.
- Read event schema 24 and, once selected, record each delivery's memory characters and a tool hook's memory selection time; `lervo agent memory report` now judges delivery size, selection cost, weekly store size, and flatness.
