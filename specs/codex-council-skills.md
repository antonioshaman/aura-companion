# Council commands in Codex

When I type a Council command in Aura, I want the selected Codex session to run the actual skill so I can plan, implement and review using the same workflow as in Claude Code.

- Given an enabled Council skill in the current Codex workspace, when I send its slash command, Codex receives an explicit skill invocation and the original request.
- Given a disabled or missing skill, when I send its slash command, Aura explains how to get a session with the toolkit and does not start an ordinary model turn.
- Given the plan command, the workflow produces a plan without implementing it. Implementation uses the selected plan and records its checks. Review reports evidence and distinguishes independent reviewers from a single-agent fallback.
- The existing aliases and Claude workflow remain available. Existing session skill-pack decisions and user-owned files are respected.
- Given a recorded Codex read-state notification, Aura accepts its known shape without a drift warning. Unknown notifications still surface drift.
