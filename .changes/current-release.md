<!-- lervo-release package="@lervo/cli" version="0.73.0" schema="1" -->

## What's changed

- An agent can send work to another conversation it leads from a different conversation's session, with a backstop on two sessions waking each other.
- lervo upgrade moves a registered Node to another registered checkout of the same project. It freezes the running work at the old root, restarts the Node at the new one, restores registry, configuration, and service on any failure, and leaves the old checkout as it was.
- Read event schema 17: a turn answered from the cached base and a turn whose change was unobserved or that expired. Launcher 9 records the base digest for the Stop. Writers wait for schema 17; activation stays at 16.
