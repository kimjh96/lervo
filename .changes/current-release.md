<!-- lervo-release package="@lervo/cli" version="0.102.11" schema="1" -->

## What's changed

- A command loads only the schema validators it uses, each from its own file on first use, instead of loading all of them the first time it needs one outside a fixed list; a knowledge query no longer loads 8.4 MB of validators.
