<!-- lervo-release package="@lervo/cli" version="0.102.10" schema="1" -->

## What's changed

- A late turn end's log lines now name the steps it waited behind by what each is for, as ahead_by.
- A served Stop answers once its turn judgment knows no earlier turn is left to hold, instead of waiting 15 to 30 seconds for the turn's own model calls; a violation they confirm is held at the session's next Stop.
- The owner's delegate sends back or hands on work with the owner even after moving it before; another agent whose repeat sent it up is refused with work_with_owner.
