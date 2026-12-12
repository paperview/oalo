import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";

function CodeBlock({
  language,
  code,
}: {
  language: string;
  code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  return (
    <div className="my-3.5 rounded-xl overflow-hidden bg-code border border-hairline shadow-[inset_0_1px_0_var(--border-specular)]">
      <div className="h-8 px-3 flex items-center justify-between bg-card/70 border-b border-hairline">
        <span className="px-1.5 py-0.5 rounded bg-surface-2 text-[10.5px] font-mono text-ink-secondary lowercase">
          {language || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-ink-muted hover:text-ink hover:bg-surface-2 transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-ok" />
              <span className="text-ok">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto font-mono text-[12px] leading-[1.65] text-ink-body">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownProse({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  return (
    <div className="text-[14px] leading-[1.68] text-ink-body break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="font-serif text-[20px] font-medium tracking-[-0.02em] text-ink mt-5 mb-2.5 first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="font-serif text-[17px] font-medium tracking-[-0.018em] text-ink mt-4 mb-2 first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="font-sans text-[14.5px] font-semibold tracking-[-0.01em] text-ink mt-3.5 mb-1.5 first:mt-0">
              {children}
            </h3>
          ),
          p: ({ children }) => <p className="mb-3 last:mb-0">{children}</p>,
          strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
          em: ({ children }) => <em className="italic text-ink-body">{children}</em>,
          ul: ({ children }) => (
            <ul className="list-disc pl-5 mb-3 space-y-1.5 marker:text-teal-eyebrow">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-5 mb-3 space-y-1.5 marker:text-ink-muted">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-[1.62]">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="my-3 pl-3.5 border-l-2 border-teal-bright/60 text-ink-secondary italic">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-4 border-hairline" />,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-teal-eyebrow underline underline-offset-3 decoration-teal-bright/40 hover:decoration-teal-bright"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="my-3.5 overflow-x-auto rounded-lg border border-hairline">
              <table className="w-full border-collapse text-[12.5px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-surface-2/60 text-ink-secondary text-left border-b border-hairline">
              {children}
            </thead>
          ),
          th: ({ children }) => <th className="px-3 py-2 font-medium">{children}</th>,
          td: ({ children }) => (
            <td className="px-3 py-2 border-t border-hairline text-ink-body">{children}</td>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const match = /language-([\w+-]+)/.exec(className || "");
            const rawText =
              children == null
                ? ""
                : Array.isArray(children)
                  ? children.map((c) => (c == null ? "" : String(c))).join("")
                  : String(children);
            const text = rawText.replace(/\n$/, "");
            const isBlock = Boolean(match) || text.includes("\n");
            if (isBlock) {
              if (!text.trim()) return null;
              return <CodeBlock language={match?.[1] || ""} code={text} />;
            }
            if (!text) return null;
            return (
              <code className="font-mono text-[12px] px-1.5 py-0.5 rounded bg-surface-2 border border-hairline text-teal-code">
                {text}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
      {streaming && (
        <span className="inline-block w-[2px] h-[14px] ml-0.5 align-middle bg-teal-bright animate-pulse rounded-full" />
      )}
    </div>
  );
}
