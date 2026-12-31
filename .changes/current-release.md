<!-- lervo-release package="@lervo/cli" version="0.111.9" schema="1" -->

## What's changed

- After an edit, lervo knowledge lint, lervo terminal status, a declaration, and the resident read only the files that changed, and no longer build every source and unit of the repository again
- Ask a stale-document question that needs too many requests in smaller ones, each finished within its document's turns, so one large document no longer takes most of the daily token budget for weeks
- Find who reached a checkout first while a prompt renames the notes, and say with a code when the check of committed text could not go on
- Knowledge of one repository gets the same snapshot ID from processes that run in different locales.
- Lervo commands keep Git's answer about a checkout for the next command, so each one starts one or two Git processes less while the checkout's Git files are unchanged.
- Lervo no longer collects work records to learn skills from practice; skills people write, their observed use, rules, and lessons stay, and owner-turn assessments read fewer tokens.
- Lervo no longer reads each agent turn again to record what followed a lesson. Nothing read those records, and the checks they held were always wrong. Records that a store already holds stay readable.
- Let an agent record the result of its own work after that work went one step up because its turns ended without a result, and say so in its list of work.
- Redact a password or token in a failed check's output also when it stands behind another name, as in "Error: password=...", or its name is in quotes.
- Start a session that takes over past the transcript bound with the context of the one it continues, and say with a code why when it cannot.
- The session host contract that the CLI carries names the code of a page of a conversation that cannot be answered once, for the ADE to use. What the CLI does and answers stays the same.
