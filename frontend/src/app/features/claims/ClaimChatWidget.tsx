import { useEffect, useRef, useState } from "react";
import { Bot, Send, User, X, MessageCircle, Headphones } from "lucide-react";
import {
  apiAssistantChat,
  type AssistantChatMessage,
  type AssistantClaimContext,
} from "../../lib/dataApi";

interface ChatTurn extends AssistantChatMessage {
  escalated?: boolean;
}

const SUGGESTIONS = [
  "What damage was found?",
  "Why is the repair cost this much?",
  "Is this claim auto-approved?",
];

interface ClaimChatWidgetProps {
  /** Title shown in the widget header (e.g. the claim id). */
  title: string;
  /** Originating assessment job — unlocks full VLM reasoning when present. */
  jobId?: string;
  claimId?: string;
  /** Inline grounding context (claim findings) for when no jobId is available. */
  context: AssistantClaimContext;
  /** Notifies the parent when the panel opens/closes so it can make room. */
  onOpenChange?: (open: boolean) => void;
}

/**
 * Floating chat widget (Swiggy-style) for the Claims detail view. A launcher
 * bubble sits bottom-right; clicking it opens a compact chat panel grounded in
 * the claim's AI findings. Talks to POST /assistant/chat.
 */
export function ClaimChatWidget({ title, jobId, claimId, context, onOpenChange }: ClaimChatWidgetProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function scrollToEnd() {
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  }

  useEffect(() => {
    if (open) scrollToEnd();
  }, [open, messages, busy]);

  // Focus the composer when the panel opens — but WITHOUT letting the browser
  // scroll the page's scroll container to reach it (that shifts the claim layout).
  useEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Let the parent reserve space so the panel never covers the claim info.
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;

    const history = [...messages, { role: "user" as const, content: question }];
    setMessages(history);
    setInput("");
    setError(null);
    setBusy(true);

    try {
      const res = await apiAssistantChat({
        jobId,
        claimId,
        context,
        messages: history.map((m) => ({ role: m.role, content: m.content })),
      });
      setMessages((prev) => [...prev, { role: "assistant", content: res.reply, escalated: res.escalated }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach the assistant.");
    } finally {
      setBusy(false);
    }
  }

  // ── Launcher bubble (closed) ────────────────────────────────────────────────
  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        aria-label="Open AI assistant"
        style={{
          position: "fixed", right: "24px", bottom: "24px", zIndex: 1000,
          display: "flex", alignItems: "center", gap: "10px",
          padding: "12px 18px 12px 14px", borderRadius: "30px", border: "none",
          background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", cursor: "pointer",
          boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
        }}
        onMouseEnter={(e) => (e.currentTarget.style.transform = "translateY(-1px)")}
        onMouseLeave={(e) => (e.currentTarget.style.transform = "translateY(0)")}
      >
        <span style={{ width: "30px", height: "30px", borderRadius: "50%", background: "var(--accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <MessageCircle size={17} color="var(--accent-foreground, #ffffff)" />
        </span>
        <span style={{ fontSize: "13px", fontWeight: 700 }}>Ask AI about this claim</span>
      </button>
    );
  }

  // ── Chat panel (open) ───────────────────────────────────────────────────────
  return (
    <div
      style={{
        position: "fixed", right: "24px", bottom: "24px", zIndex: 1000,
        width: "370px", maxWidth: "calc(100vw - 32px)", height: "520px", maxHeight: "calc(100vh - 48px)",
        display: "flex", flexDirection: "column",
        background: "#ffffff", borderRadius: "16px", overflow: "hidden",
        border: "1px solid rgba(0,0,0,0.08)", boxShadow: "0 16px 48px rgba(0,0,0,0.3)",
      }}
    >
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "13px 16px", background: "var(--accent, #232323)", flexShrink: 0 }}>
        <div style={{ width: "32px", height: "32px", borderRadius: "9px", background: "var(--accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Bot size={18} color="var(--accent-foreground, #ffffff)" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: "var(--accent-foreground, #ffffff)" }}>AI Claim Assistant</div>
          <div style={{ fontSize: "10px", color: "#685D54", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {title} · grounded in this claim's analysis
          </div>
        </div>
        <button
          onClick={() => setOpen(false)}
          aria-label="Close"
          style={{ background: "transparent", border: "none", cursor: "pointer", color: "#685D54", display: "flex", padding: "4px" }}
          onMouseEnter={(e) => (e.currentTarget.style.color = "#ffffff")}
          onMouseLeave={(e) => (e.currentTarget.style.color = "#685D54")}
        >
          <X size={18} />
        </button>
      </div>

      {/* Messages */}
      <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", padding: "16px", display: "flex", flexDirection: "column", gap: "12px", background: "#EFE8DC" }}>
        {messages.length === 0 && (
          <div style={{ textAlign: "center", padding: "8px 0" }}>
            <div style={{ width: "44px", height: "44px", borderRadius: "12px", background: "var(--accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 10px" }}>
              <Bot size={22} color="var(--accent-foreground, #ffffff)" />
            </div>
            <p style={{ fontSize: "12px", color: "#685D54", marginBottom: "12px", lineHeight: 1.5 }}>
              Ask me about the damage, repair costs, or this claim's status.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", justifyContent: "center" }}>
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  disabled={busy}
                  style={{ fontSize: "11px", color: "#232323", background: "#ffffff", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "16px", padding: "6px 12px", cursor: busy ? "default" : "pointer" }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, i) => {
          const isUser = m.role === "user";
          return (
            <div key={i} style={{ display: "flex", gap: "8px", flexDirection: isUser ? "row-reverse" : "row", alignItems: "flex-start" }}>
              <div style={{
                width: "26px", height: "26px", borderRadius: "50%", flexShrink: 0,
                display: "flex", alignItems: "center", justifyContent: "center",
                background: isUser ? "#232323" : m.escalated ? "#fffbeb" : "#232323",
                border: m.escalated ? "1px solid #232323" : "none",
              }}>
                {isUser ? <User size={14} color="var(--accent-foreground, #ffffff)" /> : m.escalated ? <Headphones size={14} color="#854d0e" /> : <Bot size={14} color="var(--accent-foreground, #ffffff)" />}
              </div>
              <div style={{
                maxWidth: "80%", padding: "9px 13px",
                borderRadius: isUser ? "12px 12px 2px 12px" : "12px 12px 12px 2px",
                background: isUser ? "#232323" : m.escalated ? "#fffbeb" : "#ffffff",
                border: m.escalated ? "1px solid #232323" : "1px solid rgba(0,0,0,0.06)",
                fontSize: "12.5px", lineHeight: 1.6,
                color: isUser ? "#ffffff" : "#232323",
                whiteSpace: "pre-wrap", wordBreak: "break-word",
              }}>
                {m.escalated && (
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "#854d0e", marginBottom: "4px", letterSpacing: "0.04em" }}>
                    CONNECTING TO HUMAN OPERATOR
                  </div>
                )}
                {m.content}
              </div>
            </div>
          );
        })}

        {busy && (
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <div style={{ width: "26px", height: "26px", borderRadius: "50%", background: "var(--accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Bot size={14} color="var(--accent-foreground, #ffffff)" />
            </div>
            <div style={{ fontSize: "12px", color: "#685D54", fontStyle: "italic" }}>Thinking…</div>
          </div>
        )}

        {error && (
          <div style={{ fontSize: "11px", color: "#991b1b", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "8px 12px" }}>
            {error}
          </div>
        )}
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => { e.preventDefault(); send(input); }}
        style={{ display: "flex", gap: "8px", padding: "12px", borderTop: "1px solid rgba(0,0,0,0.06)", background: "#ffffff", flexShrink: 0 }}
      >
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type your question…"
          disabled={busy}
          style={{ flex: 1, padding: "10px 14px", border: "1px solid rgba(0,0,0,0.12)", borderRadius: "10px", fontSize: "13px", color: "#232323", background: "#ffffff", outline: "none", boxSizing: "border-box" }}
          onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
          onBlur={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.12)")}
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          aria-label="Send"
          style={{ width: "42px", borderRadius: "10px", border: "none", background: busy || !input.trim() ? "#E5DED2" : "#232323", color: "var(--accent-foreground, #ffffff)", cursor: busy || !input.trim() ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}
        >
          <Send size={16} />
        </button>
      </form>
    </div>
  );
}
