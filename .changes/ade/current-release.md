<!-- lervo-release package="@lervo/ade" version="0.27.11" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A resident core that cannot be started now writes its cause to the session host's diagnostics log as core.not_started, and the sidebar's Lervo could not start detail names that code, such as core_program_not_found, instead of only core_unavailable.
- A session host started without the login shell's PATH, as after a slow boot, is replaced once the shell answers, and a slow shell is asked again instead of leaving Lervo unable to find lervo.
- Each unsaved-work line in the conversation now shows the failure's fixed code, or says that no code says why, instead of only the turn-end line doing so.
- The unrecorded-turn notice shows the core's fixed code beside its words, or says that no code says why.
