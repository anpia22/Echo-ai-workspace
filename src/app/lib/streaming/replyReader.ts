/**
 * P2.2: reads the model's `{"message": "...", "actions": [...]}` reply while it is still arriving.
 *
 * Feed it text chunks of any size. It returns the new part of `message` as it grows and each
 * action once that action is complete.
 *
 * It never guesses. If the reply is not shaped as expected it stops for good and returns nothing
 * more. What it returns is only for showing progress: the finished reply is still parsed and
 * validated as a whole, and that result is the one that counts.
 */

export type ReplyEvent =
  | { type: "message"; text: string }
  | { type: "action"; action: Record<string, unknown> };

export type ReplyReader = {
  push(chunk: string): ReplyEvent[];
  /** The top-level object was closed. */
  isComplete(): boolean;
  /** The reply could not be followed; nothing more will be returned. */
  isBroken(): boolean;
};

type State =
  | "preamble" // before the opening brace
  | "key" // expecting a key or the closing brace
  | "inKey"
  | "colon"
  | "value" // expecting the first character of a value
  | "message" // inside the message string
  | "actions" // inside the actions array, between items
  | "action" // inside one action object
  | "skip" // inside a value that is not needed
  | "afterValue"
  | "done"
  | "broken";

const SPACE = /\s/;
/** Allowed before the opening brace: nothing, or a markdown code fence. */
const PREAMBLE = /^\s*(```(json)?\s*)?$/i;
const MAX_PREAMBLE = 32;
const ESCAPES: Record<string, string> = {
  '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t",
};

export function createReplyReader(): ReplyReader {
  let state: State = "preamble";
  let preamble = "";
  let key = "";
  const seen = new Set<string>();

  // String handling shared by the states that are inside a string.
  let inString = false;
  let escaped = false;
  /** Characters of an unfinished \uXXXX escape in the message, or null. */
  let unicode: string | null = null;
  /** A first half of a surrogate pair, held until its second half arrives. */
  let highSurrogate = "";

  let depth = 0; // nesting inside the action or skipped value
  let actionText = "";
  let expectItem = true; // inside "actions": an object may come next (not after another object)

  let message = "";
  let events: ReplyEvent[] = [];

  function emitMessage(text: string) {
    const code = text.charCodeAt(0);
    if (code >= 0xd800 && code <= 0xdbff && text.length === 1) {
      message += highSurrogate;
      highSurrogate = text;
      return;
    }
    message += highSurrogate + text;
    highSurrogate = "";
  }

  function flushMessage() {
    if (message) events.push({ type: "message", text: message });
    message = "";
  }

  function readMessage(ch: string) {
    if (unicode !== null) {
      unicode += ch;
      if (unicode.length < 4) return;
      if (!/^[0-9a-f]{4}$/i.test(unicode)) {
        state = "broken";
        return;
      }
      emitMessage(String.fromCharCode(parseInt(unicode, 16)));
      unicode = null;
    } else if (escaped) {
      escaped = false;
      if (ch === "u") unicode = "";
      else if (ch in ESCAPES) emitMessage(ESCAPES[ch]);
      else state = "broken";
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === '"') {
      emitMessage("");
      state = "afterValue";
    } else if (ch < " ") {
      state = "broken";
    } else {
      emitMessage(ch);
    }
  }

  /** Tracks strings and brackets; returns true when the bracket that opened the value closes. */
  function nest(ch: string): boolean {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      return false;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") return --depth === 0;
    return false;
  }

  function finishAction() {
    try {
      const value: unknown = JSON.parse(actionText);
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("not an object");
      events.push({ type: "action", action: value as Record<string, unknown> });
      state = "actions";
      expectItem = false;
    } catch {
      state = "broken";
    }
    actionText = "";
  }

  function read(ch: string) {
    switch (state) {
      case "preamble":
        if (ch === "{") {
          state = PREAMBLE.test(preamble) ? "key" : "broken";
          return;
        }
        preamble += ch;
        if (preamble.trim().length > 0 && preamble.length > MAX_PREAMBLE) state = "broken";
        return;

      case "key":
        if (ch === '"') {
          key = "";
          state = "inKey";
        } else if (ch === "}") state = "done";
        else if (!SPACE.test(ch)) state = "broken";
        return;

      case "inKey":
        if (escaped) {
          escaped = false;
          key += ch;
        } else if (ch === "\\") escaped = true;
        else if (ch === '"') state = "colon";
        else key += ch;
        return;

      case "colon":
        if (ch === ":") state = "value";
        else if (!SPACE.test(ch)) state = "broken";
        return;

      case "value": {
        if (SPACE.test(ch)) return;
        // A repeated key would replace what was already shown: stop instead.
        if (seen.has(key)) {
          state = "broken";
          return;
        }
        seen.add(key);
        if (key === "message" && ch === '"') state = "message";
        else if (key === "actions" && ch === "[") {
          state = "actions";
          expectItem = true;
        } else {
          state = "skip";
          depth = 0;
          inString = false;
          skip(ch);
        }
        return;
      }

      case "message":
        readMessage(ch);
        return;

      case "actions":
        if (SPACE.test(ch)) return;
        if (ch === "{" && expectItem) {
          state = "action";
          depth = 1;
          inString = false;
          actionText = ch;
        } else if (ch === "," && !expectItem) expectItem = true;
        else if (ch === "]") state = "afterValue";
        else state = "broken";
        return;

      case "action":
        actionText += ch;
        if (nest(ch)) finishAction();
        return;

      case "skip":
        skip(ch);
        return;

      case "afterValue":
        if (ch === ",") state = "key";
        else if (ch === "}") state = "done";
        else if (!SPACE.test(ch)) state = "broken";
        return;

      default:
        // "done" ignores a closing code fence; "broken" ignores everything.
        return;
    }
  }

  /** Passes over a value we do not use: a string, object, array, number or literal. */
  function skip(ch: string) {
    if (depth === 0 && !inString) {
      if (ch === ",") {
        state = "key";
        return;
      }
      if (ch === "}") {
        state = "done";
        return;
      }
    }
    const wasString = inString;
    const closed = nest(ch);
    if (closed || (depth === 0 && wasString && !inString)) state = "afterValue";
  }

  return {
    push(chunk) {
      events = [];
      for (let i = 0; i < chunk.length && state !== "broken"; i++) {
        const before: State = state;
        read(chunk[i]);
        // Keep the order: message text goes out before whatever follows it.
        if (before === "message" && (state as State) !== "message") flushMessage();
      }
      flushMessage();
      return events;
    },
    isComplete: () => state === "done",
    isBroken: () => state === "broken",
  };
}
