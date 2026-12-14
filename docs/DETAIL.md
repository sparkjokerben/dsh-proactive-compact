# Proactive Context Compaction

Gives the model a `summary` tool: one call compacts earlier history into a
summary and the turn continues, so long tasks do not wait for the context
window to fill.

- Nothing to do in the chat; the model decides when to call it. Use `/compact`
  to compact manually.
- An optional `handoff` records what the next step must keep; `focus` appears
  only when the backend supports summary guidance.
- Automatic compaction keeps working unchanged.
