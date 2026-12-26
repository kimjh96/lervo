<!-- lervo-release package="@lervo/cli" version="0.106.1" schema="1" -->

## What's changed

- Check agents' memory against the owner rules beside the knowledge cycles, one call every 30 seconds, so the check keeps pace with what agents write
- Judge each line of a session once when a turn's Stop was never observed, and refuse a --learned-path that nothing is at.
- Keep a lesson's path in the form delivery matches, and refuse the whole repository or a place outside it
- Read the owner rules and their state in groups of sixteen files instead of one by one, so each tool hook does about half the file operations
- Tell a written break on any branch that holds its commit, and keep the first 64 breaks when a judgment names more
