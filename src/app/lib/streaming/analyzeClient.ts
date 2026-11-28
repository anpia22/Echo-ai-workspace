/**
 * P2.2 step 4: the browser side of `/api/analyze`. Client safe.
 *
 * Asks for a streamed reply and accepts an ordinary one. Either way the caller gets the same
 * `{ok, status, data}` it got before streaming existed; progress arrives through the handlers.
 */
export type AnalyzeResult = {
  ok: boolean;
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the reply body, as response.json() typed it
  data: any;
};

export type AnalyzeHandlers = {
  /** The whole reply text so far. */
  onMessage?: (text: string) => void;
  /** One more action that will probably be applied. For preview only. */
  onAction?: (action: Record<string, unknown>) => void;
};

const STREAM_TYPE = "application/x-ndjson";

/** The reply body is the line without the field that only says which kind of line it is. */
function withoutType(event: Record<string, unknown>): Record<string, unknown> {
  const data = { ...event };
  delete data.type;
  return data;
}

/** Throws if the connection fails, is aborted, or ends without a result. */
export async function requestAnalyze(
  body: unknown,
  handlers: AnalyzeHandlers = {},
  options: { signal?: AbortSignal; fetcher?: typeof fetch } = {}
): Promise<AnalyzeResult> {
  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: `${STREAM_TYPE}, application/json` },
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!(response.headers.get("content-type") ?? "").includes(STREAM_TYPE) || !response.body) {
    return { ok: response.ok, status: response.status, data: await response.json() };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let message = "";

  /** The final result, or null if this line was only progress. */
  const take = (line: string): AnalyzeResult | null => {
    if (!line.trim()) return null;
    const event = JSON.parse(line) as Record<string, unknown>;
    if (event.type === "message" && typeof event.text === "string") {
      message += event.text;
      handlers.onMessage?.(message);
    } else if (event.type === "action" && typeof event.action === "object" && event.action !== null) {
      handlers.onAction?.(event.action as Record<string, unknown>);
    } else if (event.type === "done") {
      return { ok: true, status: 200, data: withoutType(event) };
    } else if (event.type === "error") {
      // The HTTP status was already 200 when the failure happened.
      return { ok: false, status: 503, data: withoutType(event) };
    }
    return null;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop() ?? "";
      for (const line of lines) {
        const result = take(line);
        if (result) return result;
      }
      if (done) throw new Error("The reply ended before it was finished");
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
