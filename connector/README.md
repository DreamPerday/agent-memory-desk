# DSH Project Memory Team Connector

This Host component connects the independent Memory Desk app to actual DSH Agent Teams. One project maps to one Tencent memory space. Lead and teammates share recall; each exact Agent/session has a separate durable sync ledger. No Tencent agent is created per teammate.

Run `node prepare-connector.mjs` from the parent application on the target Windows/Linux machine, then install this folder through DSH Plugin Manager. Package: @local/dsh-project-memory-team-connect 1.3.0. No install/build scripts or DSH Client UI. Node24 required.

The connector exposes `memory_project` (list/status/connect/disconnect) on eligible live Agents. Agent self-selection is explicitly authorized by the user's enabled app setting. Team members follow the runtime Lead project from agentTeams.tryMembership; unrelated roots and one-shot subagents are not silently connected. Bare UUID DSH member IDs and session-prefixed conversation IDs are both supported. The scoped tencent_memory_search tool searches only the connected project's authorized sources. Credentials and pairing token never enter browser or model output.

Starts only at the immutable activation boundary, at/after first own event offset. No inherited parent history or previous turns are imported. Consistent native GPT/Claude/Gemini-style user/model text is eligible; legacy training stays GPT-only. Existing deepseek-official MemoryProxy writes remain in its configured account-default space and are skipped by this connector to avoid duplication. Project selection does not automatically reroute that old proxy. All tools/reasoning/system/attachments/derived surfaces are excluded; secret screening is heuristic.

DSH creation waits for the first metadata heartbeat. Normal Agent scope teardown drains its final authorized durable sync before detachment. Explicit disconnect aborts/revokes subsequent requests, retains saved history, cascades automatically connected members, and suppresses auto-rejoining a manually disconnected member. Reconnection creates a fresh generation and ledger. App offline for30s removes scoped recall tools; each private request checks the binding/generation again.

SQLite WAL/FULL plus a separate across-await lock protect durable pending. Ambiguous writes recover by lookup only and never blind resend. No exactly-once guarantee is made. Preserve ledgers, especially pending ones. Old @local/dsh-gpt-session-memory-live remains disabled; do not run both against the legacy ledger.

The versioned physical Host entry avoids stale Node module URLs during live installation. Verify live app heartbeat and actual model tool calls independently of Plugin Manager's installation flag. This release's browser visuals were statically reviewed, not simulated or screenshot-certified.
