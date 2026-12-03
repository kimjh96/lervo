<!-- lervo-release package="@lervo/cli" version="0.81.1" schema="1" -->

## What's changed

- Count a review's approval for a result when it names the commit the result's merge landed, or names no commit and speaks of that result, so the requester's normal turn end closes it; the call names each such approval.
- Count owner rules written to the knowledge store in the learned notice, and say when the store cannot be read.
- Count the Lervo store's owner rules in reports, query, and attention where the rule folder is gone, and name lervo knowledge rules instead of the removed folder.
- Decide whether the Lervo store holds a repository's owner rules from the store's own record, so a checkout behind main never lists its old rule files.
- lervo knowledge instruction retire follows the store's own record, so it retires a stored rule from a checkout whose policy predates the move
- Owner-rule capture sees the rules the knowledge store holds, so a statement replaces a stored rule instead of standing beside it
- Work given out in a turn for one record no longer goes under it and keeps it from closing: lervo work assign and workspace start --started-by nest work only with --parent, or under the caller's record that --reviews or --after names.
