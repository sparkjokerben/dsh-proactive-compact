# Proactive Context Compaction

Gives the model a `summary` tool: the first call previews context usage
without creating a summary; calling it again in the immediately following
assistant step compacts earlier history and the turn continues, so long tasks
do not wait for the context window to fill.

- Nothing to do in the chat; the model decides when to call it. Use `/compact`
  to compact manually.
- An optional `handoff` records what the next step must keep; `focus` appears
  only when the backend supports summary guidance. Both can be set in the
  preview and are reused on confirmation; values passed on confirmation
  override the preview and return a `warning`.
- A preview expires if it is not confirmed in the next step. It creates no
  summary and consumes no summary request.
- Fixed summary guidance is inserted at system-prompt order 2100. The text is
  built in, with no config or panel control.
- The **Proactive compact** tab in the right sidebar shows calls, previews,
  executions, errors, and per-call context percentage.
- Automatic compaction keeps working unchanged.
