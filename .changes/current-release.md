<!-- lervo-release package="@lervo/cli" version="0.97.1" schema="1" -->

## What's changed

- A turn judged after it ended reads a record closed since as open when the turn ended, so a kept promise is no longer held
- Document freshness now judges a finding whose one changed path has a diff over a request alone, by cutting the diff into pieces of hunks or rows on their own pages, instead of deferring it as over budget in every cycle. Long documents also cost far fewer section pages.
- The ADE core keeps running when its work-records wake cannot read an event, such as one a newer CLI wrote; it logs why once and wakes for the change once a read succeeds.
