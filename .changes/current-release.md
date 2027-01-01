<!-- lervo-release package="@lervo/cli" version="0.111.14" schema="1" -->

## What's changed

- A verification of a run now refuses a checkout whose Git file changed after the run ended, before it starts a command.
- A write to a file no conversation holds is allowed sooner. Lervo no longer opens the records of removed workspaces before it, and looks up who holds the file only when it refuses a write.
- Lervo writes its own files less often: it leaves a file alone when nothing in it changed and keeps busy ones open, so macOS's file event service has less to handle.
- Lervo's background services start again however their process ended, and one agent is told when one stays off.
- Let tool hooks and Stop hooks wait up to 350 ms for a context server slot, as prompts do, so fewer start cold in their own process
- On a busy Mac, the lervo commands an agent runs most, such as work list and agent memory recall, no longer wait behind the checks and builds of the host. In a built CLI the p95 of recall went from 954 ms to 228 ms at a load of 30 to 37 on 10 cores.
- Say when an old provider transcript stays because Lervo could not read which processes run, instead of calling it a failed removal.
- The background document check goes on where the last one stopped: a moved base no longer makes it read Git's histories whole, it asks Git only what no earlier check was answered, and a check whose turn is over gives way between its questions.
