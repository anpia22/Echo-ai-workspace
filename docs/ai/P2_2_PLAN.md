# P2.2 plan: streaming AI responses

Status: **in progress** on branch `p2.2-streaming` (written and agreed 2026-11-28). Steps 1–5 done (steps 4 and 5 not yet seen in a browser); streaming is off unless `AI_STREAMING_ENABLED=true`.

## Goal

- The reply and the new items appear while the model is still answering.
- Others in the room see that the AI is working.
- The final result (canvas, save, undo, sync) is exactly what it is today.

## How it works today

1. The app posts to `/api/analyze` and waits for one JSON reply, `{message, actions}`.
2. The server calls the model once (`max_tokens` 900), parses the whole reply, validates the actions in order and strips them for read-only questions.
3. The app applies all actions in one `applyCanvasActions` call, then records one undo step, broadcasts, saves and adds the chat message.

Two facts shape the design:

- **Layout depends on the whole batch.** New nodes are positioned after all actions are applied. A node placed before its connection arrives would land somewhere else.
- **Node IDs are random on each apply.** Applying the same actions twice gives different IDs.

## Approach: preview while streaming, apply once at the end

While the reply streams, show new nodes as **temporary previews** (faded, not draggable). When the reply is complete, remove them and run today's apply path unchanged.

| | Preview, then apply (recommended) | Apply each action as it arrives |
|---|---|---|
| Undo, save, room sync | Unchanged | Must be reworked to group many small changes |
| Final layout | Same as today | Differs from today |
| Failure halfway | Previews vanish, nothing saved | Half a change is already saved and shared |
| Downside | Previews may move slightly when applied | More code in frozen areas |

## Step 0: measure before building (go / no-go)

A throwaway script with made-up input, in the style of `scratch/probe_embeddings.mjs`:

- Does the model stream with these settings (`reasoning_effort: "none"`)?
- Time to first token, and total time, over about 10 requests.
- Does `message` come before `actions` in the reply?
- Are token counts returned on a stream (`stream_options.include_usage`)?

**Stop and rethink if** most of the wait happens before the first token. Streaming would then add complexity for little gain, and a faster model (P2.3) would help more.

### Result (2026-11-28): go

`scratch/probe_streaming.mjs`, the app's real system prompt and settings, made-up input, 10 of 10 succeeded.

| Request | First text | First action | Done | Actions |
|---|---|---|---|---|
| Typical (median) | 1.5 s | 2.9 s | 5.4 s | |
| 1–2 actions (3 requests) | 1.5 s | 2.5–2.6 s | 2.7–3.1 s | 2 |
| 6–10 actions (2 requests) | 1.4–1.6 s | 2.6–2.9 s | 5.8–6.1 s | 6–10 |
| Large plan (1 request) | 10.9 s | 12.5 s | 27.8 s | 14 |

- `message` came before `actions` every time, and token counts were returned on the stream.
- The reply text shows early. Previews help mostly on larger requests; small changes finish almost as fast as the first preview.
- Two requests behaved differently: one with 3 actions delivered them only at the end, and one with 1 action waited 4.5 s for its first text.
- Limits of this check: one run per request, from one machine, with a two-node canvas. It does not include the app's own server and browser time.

## Build steps

Each step is a separate commit that leaves the app working.

**1. Incremental reply reader** (done: new, pure `src/app/lib/streaming/replyReader.ts`, outside the frozen `lib/ai` folder; checks in `scratch/test_p2_2_reply_reader.ts`)
- Takes text chunks; emits message text and each action object once it is complete.
- Never guesses at incomplete JSON. If it cannot follow the reply, it emits nothing more and the final parse (existing `parseAiResponseContent` recovery) still runs.
- Tests: every possible split point of sample replies, escaped quotes, braces inside strings, code fences, truncated replies.

**2. Server streaming** (done: `src/app/lib/streaming/analyzeStream.ts` and `/api/analyze`; a caller opts in with `Accept: application/x-ndjson`)
- Streams only when the request asks for it and `AI_STREAMING_ENABLED=true`. Otherwise today's JSON reply, so the public demo and old tabs keep working.
- One JSON object per line:

  | Line | Meaning |
  |---|---|
  | `{"type":"message","text":"…"}` | More reply text |
  | `{"type":"action","action":{…}}` | A validated action, for preview only |
  | `{"type":"done","message":"…","actions":[…]}` | **Authoritative result** |
  | `{"type":"error","error":"…","code":"…","retryable":true}` | Failed after streaming began |

- Authorization, rate limit and validation errors still return normal HTTP statuses before the stream starts.
- Previews go through the same validation and the same read-only stripping as the final list.
- Retries and the fallback model apply only until the first line is sent. After that, send `error`.
- Add an overall deadline and a no-data timeout; the current per-call timeout may not cover a stalled stream.
- If the browser disconnects, cancel the model request.

**3. Usage tracking** (done together with step 2; the guard itself did not need to change)
- `guard.tracker.finish(response)` runs when the response is returned, which for a stream is before the work is done. Let it be called at the end with the final status, latency and token counts.
- Every exit records exactly once: done, error, timeout, disconnect.

**4. Browser** (done: `analyzeClient.ts`, `preview.ts`, a display-only `preview` prop on `EchoCanvas`; new nodes and connections are previewed, other changes appear when applied)
- Reader in a separate client module; `page.tsx` only wires it in.
- Previews live in their own state. They are never put in `canvasRef`, so they cannot be saved, broadcast, recorded for undo or sent to a peer syncing in.
- On `done`: clear previews, then run the existing apply path.
- On error, conversation switch or leaving the page: abort and clear previews. Keep the existing Retry and limit-reached states.
- If streaming fails to start, show the usual error. Do not silently resend, because that spends quota twice.

**5. "AI is working" for collaborators** (done: `lib/collaboration/aiActivity.ts`; someone who joins mid-request does not see it)
- A room message scoped to the conversation (same labelling as `conversationScope.ts`): started, finished.
- Expires on its own after the deadline, so a closed tab never leaves it stuck.
- Collaborators see the indicator only, not the previews.

**6. Verify and turn on**
- Automated: parser, server line order and error cases with a fake model, usage recorded once, previews never reach saves.
- In a browser: long reply, read-only question, switch conversation mid-reply, disconnect mid-reply, two browsers in one room, viewer.
- On the deployed host: confirm chunks arrive progressively (proxies and compression can buffer) and the function time limit is long enough.
- Turn on `AI_STREAMING_ENABLED`; turning it off restores today's behaviour.

### Step 6 so far (2026-11-28): single browser done, the rest open

Headless Chrome against a local production build, with every API call and the model faked (nothing reached a real database or model), light and dark: previews draw faded with dashed connections; the reply text shows while streaming; they turn into the applied items; one Undo removes the change and Redo restores it; a reload matches; a question adds nothing; a failure part-way removes the preview and offers Retry; switching conversation cancels the request with no error; no page errors.

**Found and fixed:** with the view zoomed in on existing items, new items appeared off screen. The canvas now zooms out just enough to show them (never in), except while following someone or after you have panned or zoomed during that reply. Following is covered only by a code check.

**Still open:** two browsers (indicator, room scoping), the real model through the browser, the hosted site (progressive delivery, function time limit), then turning the flag on.

## Frozen areas this touches

| Area | Change |
|---|---|
| Phase 14 (`/api/analyze`) | Reply handling only. Context assembly and prompt budgeting stay untouched. |
| Phase 10 (collaboration) | One new indicator message (step 5). |
| Phase 8 (action engine) | No change. |
| Canvas view (`EchoCanvas`) | One optional display-only `preview` prop (step 4). |

## Risks

- The model may produce actions late in the reply, so previews appear only near the end. Step 0 shows this.
- A preview can disappear if the final validation or deduplication differs. `done` always wins.
- The prompt asks for JSON only. Changing the output format to make streaming easier would change model behaviour, so this plan does not.

## Not in this plan

Streaming for the public demo or the Ask dialog, reviewing changes before they apply (P2.4), and other model providers (P2.3).

## Decisions (2026-11-28)

1. Preview while streaming, apply once at the end.
2. Collaborators see only an indicator.
3. The frozen areas listed above may be changed for this work.

## Before starting

This branch starts from `p2.1-search-and-fixes`. Merge the P2.1 pull request before this one.
