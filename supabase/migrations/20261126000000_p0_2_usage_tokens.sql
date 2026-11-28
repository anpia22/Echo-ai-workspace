-- P0.2 — token counts on the AI usage log.
--
-- Nullable on purpose: older rows and requests that failed before the provider
-- replied have no counts. Safe to re-run. The app still records status and
-- latency if these columns are missing; it only skips the token update.
--
-- No prompt or response text. Counts only.

ALTER TABLE ai_usage_events
  ADD COLUMN IF NOT EXISTS prompt_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS completion_tokens INTEGER;
