/**
 * P2.2 step 2: turns a streamed model reply into the lines `/api/analyze` sends.
 *
 * One JSON object per line:
 *   {"type":"message","text":"..."}          more reply text (progress only)
 *   {"type":"action","action":{...}}         a validated action (preview only)
 *   {"type":"done","message":"...","actions":[...]}   the result that counts
 *   {"type":"error","error":"...","code":"...","retryable":true}
 *
 * The stream always ends with exactly one "done" or "error", unless the browser went away.
 * The outcome is recorded exactly once, whichever way it ends. No OpenAI import: server and
 * tests pass in their own source.
 */
import { createReplyReader } from "./replyReader";

export const STREAM_CONTENT_TYPE = "application/x-ndjson";
/** Longest silence between pieces of a reply. */
export const STREAM_IDLE_MS = 20_000;
/** Longest the whole model call may take, matching the non-streaming budget. */
export const STREAM_DEADLINE_MS = 55_000;

export type ModelChunk = {
  choices?: Array<{ delta?: { content?: string | null } }>;
  usage?: unknown;
};

export type OpenedModelStream = {
  /** Text received while opening. */
  first: string;
  /** True when the reply ended during opening. */
  ended: boolean;
  usage: unknown;
  iterator: AsyncIterator<ModelChunk>;
  abort(): void;
};

/** Named so the resilience layer treats it as a timeout. */
function timeoutError(what: string): Error {
  const error = new Error(`The AI ${what} timed out`);
  error.name = "APIConnectionTimeoutError";
  return error;
}

async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(timeoutError(what)), Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const textOf = (chunk: ModelChunk): string => chunk.choices?.[0]?.delta?.content ?? "";

/**
 * Starts the model stream and waits for its first text, so that a failure up to that point
 * can still be retried and answered with a normal HTTP error.
 */
export async function openModelStream(
  create: (signal: AbortSignal) => PromiseLike<AsyncIterable<ModelChunk>>,
  timeoutMs: number
): Promise<OpenedModelStream> {
  const controller = new AbortController();
  const deadline = Date.now() + timeoutMs;
  try {
    const source = await within(Promise.resolve(create(controller.signal)), timeoutMs, "request");
    const iterator = source[Symbol.asyncIterator]();
    let usage: unknown;
    for (;;) {
      const next = await within(iterator.next(), deadline - Date.now(), "reply");
      if (next.done) return { first: "", ended: true, usage, iterator, abort: () => controller.abort() };
      usage = next.value.usage ?? usage;
      const first = textOf(next.value);
      if (first) return { first, ended: false, usage, iterator, abort: () => controller.abort() };
    }
  } catch (error) {
    controller.abort();
    throw error;
  }
}

export type StreamOutcome =
  | { kind: "done"; usage: unknown; errorCode?: string }
  | { kind: "error"; usage: unknown; error: unknown }
  | { kind: "closed"; usage: unknown };

export type ReplyStreamOptions = {
  /** Validates all actions seen so far; returns the ones that would be applied, in order. */
  previewActions: (actions: Array<Record<string, unknown>>) => unknown[];
  /** The same handling a non-streamed reply gets. May throw. */
  finalize: (content: string) => { body: Record<string, unknown>; errorCode?: string };
  /** The user-facing words for a failure after the stream began. */
  describeError: (error: unknown) => { error: string; code: string; retryable: boolean };
  record: (outcome: StreamOutcome) => Promise<void>;
  idleMs?: number;
  deadlineAt?: number;
};

export function createReplyStream(opened: OpenedModelStream, options: ReplyStreamOptions): ReadableStream<Uint8Array> {
  const idleMs = options.idleMs ?? STREAM_IDLE_MS;
  const deadlineAt = options.deadlineAt ?? Date.now() + STREAM_DEADLINE_MS;
  const encoder = new TextEncoder();
  const reader = createReplyReader();
  const actions: Array<Record<string, unknown>> = [];
  let previewed = 0;
  let previewsOff = false;
  let content = "";
  let usage = opened.usage;
  let closed = false;
  let recorded = false;

  const record = async (outcome: StreamOutcome) => {
    if (recorded) return;
    recorded = true;
    try {
      await options.record(outcome);
    } catch {
      // Logging the outcome must never break the reply.
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (line: object) => {
        if (!closed) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      };

      const take = (text: string) => {
        content += text;
        for (const event of reader.push(text)) {
          if (event.type === "message") {
            send(event);
            continue;
          }
          actions.push(event.action);
          if (previewsOff) continue;
          try {
            const valid = options.previewActions(actions);
            for (const action of valid.slice(previewed)) send({ type: "action", action });
            previewed = Math.max(previewed, valid.length);
          } catch {
            // Previews are optional; the final handling decides what happens.
            previewsOff = true;
          }
        }
      };

      const pump = async () => {
        try {
          if (opened.first) take(opened.first);
          let ended = opened.ended;
          while (!ended && !closed) {
            const next = await within(opened.iterator.next(), Math.min(idleMs, deadlineAt - Date.now()), "reply");
            if (next.done) ended = true;
            else {
              usage = next.value.usage ?? usage;
              const text = textOf(next.value);
              if (text) take(text);
            }
          }
          if (closed) return;
          const result = options.finalize(content);
          // Recorded before the last line, so it is not lost if the server stops after replying.
          await record({ kind: "done", usage, errorCode: result.errorCode });
          send({ ...result.body, type: "done" });
        } catch (error) {
          if (closed) return;
          opened.abort();
          await record({ kind: "error", usage, error });
          send({ type: "error", ...options.describeError(error) });
        }
        if (!closed) {
          closed = true;
          controller.close();
        }
      };

      void pump();
    },
    async cancel() {
      closed = true;
      opened.abort();
      await record({ kind: "closed", usage });
    },
  });
}
