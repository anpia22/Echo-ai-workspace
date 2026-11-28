"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "@/lib/useIsClient";
import { MAX_QUESTION_CHARS } from "../../lib/memory/config";
import { askWorkspace, type AskOutcome } from "../../lib/memory/askClient";
import { AskResult } from "./AskResult";

type Props = {
  workspaceId: string;
  openableIds: ReadonlySet<string>;
  onOpenConversation: (conversationId: string) => void;
};

/**
 * P2.1: header button plus the "ask this workspace" dialog. The question and answer stay here
 * while the dialog is closed, so someone can open a source and come back to the answer.
 */
export function AskDialog({ workspaceId, openableIds, onOpenConversation }: Props) {
  const titleId = useId();
  const mounted = useIsClient();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [outcome, setOutcome] = useState<AskOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [limited, setLimited] = useState(false);
  const limitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(
    () => () => {
      if (limitTimerRef.current !== null) clearTimeout(limitTimerRef.current);
    },
    []
  );

  const canAsk = !busy && !limited && question.trim().length >= 3;

  const ask = async () => {
    if (!canAsk) return;
    const text = question.trim();
    setBusy(true);
    setOutcome(null);
    setAsked(text);
    const result = await askWorkspace(workspaceId, text);
    setOutcome(result);
    setBusy(false);
    if (!result.ok && result.limited) {
      // Stay disabled until the window opens again.
      setLimited(true);
      limitTimerRef.current = setTimeout(() => {
        setLimited(false);
        setOutcome(null);
      }, (result.waitSeconds ?? 60) * 1000);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        title="Ask this workspace"
        aria-label="Ask this workspace"
        className="flex shrink-0 items-center gap-1.5 rounded-xl border border-zinc-200 px-2 py-1.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 sm:px-3 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" strokeLinecap="round" />
        </svg>
        <span className="hidden sm:inline">Ask</span>
      </button>

      {mounted && open &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
            onMouseDown={(e) => e.target === e.currentTarget && close()}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="mb-1 flex items-center justify-between">
                <h2 id={titleId} className="text-sm font-semibold text-zinc-900 dark:text-white">
                  Ask this workspace
                </h2>
                <button type="button" onClick={close} className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white">
                  Close
                </button>
              </div>
              <p className="mb-3 text-xs text-zinc-500">
                Answers come from saved canvas items and messages across this workspace&apos;s conversations.
              </p>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void ask();
                }}
              >
                <textarea
                  autoFocus
                  rows={2}
                  maxLength={MAX_QUESTION_CHARS}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void ask();
                    }
                  }}
                  aria-label="Your question"
                  placeholder="What did we decide about…?"
                  className="w-full resize-none rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                />
                <div className="mt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={!canAsk}
                    className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {busy ? "Searching…" : "Ask"}
                  </button>
                </div>
              </form>

              <div aria-live="polite">
                {asked && (busy || outcome) && <p className="mt-3 break-words text-xs text-zinc-500">You asked: {asked}</p>}

                {outcome && !outcome.ok && (
                  <div
                    role="alert"
                    className={`mt-3 rounded-lg px-3 py-2 text-xs ${
                      outcome.limited
                        ? "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                        : "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300"
                    }`}
                  >
                    {outcome.message}
                    {outcome.retryable && (
                      <button type="button" onClick={() => void ask()} className="ml-2 font-semibold underline">
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {outcome?.ok && (
                  <AskResult
                    answer={outcome.answer}
                    sources={outcome.sources}
                    openableIds={openableIds}
                    onOpenConversation={(id) => {
                      close();
                      onOpenConversation(id);
                    }}
                  />
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
