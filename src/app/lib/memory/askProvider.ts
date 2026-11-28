/**
 * P2.1: the real NVIDIA calls behind the ask endpoint. Server only.
 */
import OpenAI from "openai";
import { runWithResilience } from "../ai/resilience";
import type { AskDeps } from "./ask";
import { embedTexts } from "./embeddings";

export const MEMORY_ASK_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";

export function createAskDeps(apiKey: string = process.env.NVIDIA_API_KEY || "mock-nvidia-key"): AskDeps {
  const client = new OpenAI({ baseURL: "https://integrate.api.nvidia.com/v1", apiKey });

  return {
    async embedQuestion(question) {
      // Someone is waiting: fewer and shorter attempts than background indexing uses.
      const [vector] = await embedTexts([question], "query", { apiKey, maxAttempts: 2, timeoutMs: 8_000 });
      return vector;
    },
    async complete(messages) {
      const result = await runWithResilience({
        deadlineMs: 35_000,
        attemptTimeoutMs: 25_000,
        primary: (timeoutMs) =>
          client.chat.completions.create(
            {
              model: MEMORY_ASK_MODEL,
              messages,
              temperature: 0.2,
              max_tokens: 500,
              reasoning_effort: "none",
            },
            { timeout: timeoutMs, maxRetries: 0 }
          ),
      });
      return { text: result.value.choices[0]?.message?.content ?? "", usage: result.value.usage };
    },
  };
}
