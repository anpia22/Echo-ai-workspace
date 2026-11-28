import type { AskSource } from "../../lib/memory/askClient";

type Props = {
  answer: string;
  sources: AskSource[];
  /** Conversations this browser has loaded and can switch to. */
  openableIds: ReadonlySet<string>;
  onOpenConversation: (conversationId: string) => void;
};

function SourceItem({ source, openableIds, onOpenConversation }: { source: AskSource } & Pick<Props, "openableIds" | "onOpenConversation">) {
  const { conversationId } = source;
  const canOpen = conversationId !== null && openableIds.has(conversationId);

  return (
    <li className="rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-800">
      <div className="mb-1 flex items-center gap-2 text-[11px] text-zinc-500">
        <span className="font-semibold text-zinc-700 dark:text-zinc-300">[{source.n}]</span>
        <span>{source.type === "node" ? "Canvas item" : "Message"}</span>
        <span className="min-w-0 flex-1 truncate">{source.conversationTitle ?? ""}</span>
        {canOpen ? (
          <button
            type="button"
            onClick={() => onOpenConversation(conversationId)}
            className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
          >
            Open
          </button>
        ) : (
          <span className="shrink-0">{conversationId ? "Reload to open" : "Not on a canvas"}</span>
        )}
      </div>
      <p className="line-clamp-3 break-words text-xs text-zinc-800 dark:text-zinc-200">{source.text}</p>
    </li>
  );
}

/** The answer as plain text, then the sources it cites, with the rest folded away. */
export function AskResult({ answer, sources, openableIds, onOpenConversation }: Props) {
  const cited = sources.filter((s) => s.cited);
  const others = sources.filter((s) => !s.cited);
  const item = (s: AskSource) => (
    <SourceItem key={s.n} source={s} openableIds={openableIds} onOpenConversation={onOpenConversation} />
  );

  return (
    <div className="mt-4">
      <p className="whitespace-pre-wrap break-words text-sm text-zinc-900 dark:text-zinc-100">{answer}</p>

      {cited.length > 0 && (
        <section className="mt-4">
          <h3 className="mb-2 text-xs font-semibold text-zinc-900 dark:text-white">Sources</h3>
          <ul className="space-y-2">{cited.map(item)}</ul>
        </section>
      )}

      {others.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs text-zinc-500">
            {others.length} other {others.length === 1 ? "item" : "items"} searched, not used in the answer
          </summary>
          <ul className="mt-2 space-y-2">{others.map(item)}</ul>
        </details>
      )}
    </div>
  );
}
