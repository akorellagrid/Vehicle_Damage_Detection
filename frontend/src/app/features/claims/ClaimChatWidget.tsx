import { useEffect, useRef, useState } from "react";
import { Bot, Send, User, X, MessageCircle, Headphones } from "lucide-react";
import {
  postChatMessage,
  pollChatRoom,
  type ChatRoomMessage,
  type AssistantClaimContext,
} from "../../lib/dataApi";
import { Markdown } from "../../components/Markdown";

const SUGGESTIONS = [
  "What damage was found?",
  "Why is the repair cost this much?",
  "Is this claim auto-approved?",
];

const POLL_MS = 2500;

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
 * the claim's AI findings. Lives in the same room model as AssistantChat, so
 * escalation to a human operator works here too.
 */
export function ClaimChatWidget({ title, jobId, claimId, context, onOpenChange }: ClaimChatWidgetProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatRoomMessage[]>([]);
  const [status, setStatus] = useState<"bot" | "escalated">("bot");
  const [operatorName, setOperatorName] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const roomId = jobId ?? (claimId ? `claim_${claimId}` : `claim_${title}`);

  function scrollToEnd() {
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  }

  function apply(snap: { messages: ChatRoomMessage[]; status: "bot" | "escalated"; operator_name: string | null }) {
    setMessages(snap.messages);
    setStatus(snap.status);
    setOperatorName(snap.operator_name);
  }

  // Poll only while the panel is open — no point hitting the API for a closed widget.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    async function tick() {
      try {
        const snap = await pollChatRoom(roomId, 0);
        if (!cancelled) apply(snap);
      } catch {
        // transient poll failure — try again next tick
      }
    }
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [open, roomId]);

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

    setMessages((prev) => [...prev, { id: -1, role: "user", content: question, ts: new Date().toISOString() }]);
    setInput("");
    setError(null);
    setBusy(true);

    try {
      const snap = await postChatMessage(roomId, question, { claimId, context });
      apply(snap);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach the assistant.");
    } finally {
      setBusy(false);
    }
  }

  // Once an operator joins, the AI keeps auto-answering in-scope questions
  // (group chat) — it's not silenced, it just defers quietly on anything it
  // can't answer. So this only gates the banner/placeholder copy now, not
  // whether a reply might arrive.
  const isEscalated = status === "escalated";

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

      {isEscalated && (
        <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "9px 16px", background: "#fffbeb", borderBottom: "1px solid #fde68a", flexShrink: 0 }}>
          <Headphones size={14} color="#854d0e" />
          <span style={{ fontSize: "11px", color: "#854d0e" }}>
            {operatorName
              ? `${operatorName} has joined this chat. The AI still answers claim questions automatically — start with "#AI" to ask it something else directly.`
              : "Connecting you to a human operator…"}
          </span>
        </div>
      )}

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

        {messages.map((m) => {
          if (m.role === "system") {
            return (
              <div key={m.id} style={{ textAlign: "center", fontSize: "11px", color: "#685D54", fontStyle: "italic", padding: "2px 0" }}>
                {m.content}
              </div>
            );
          }
          const isUser = m.role === "user";
          const isOperator = m.role === "operator";
          return (
            <div key={m.id} style={{ display: "flex", gap: "8px", flexDirection: isUser ? "row-reverse" : "row", alignItems: "flex-start" }}>
              <div style={{
                width: "26px", height: "26px", borderRadius: "50%", flexShrink: 0,
                display: "flex", alignItems: "center", justifyContent: "center",
                background: isUser ? "#232323" : isOperator ? "#fffbeb" : "#232323",
                border: isOperator ? "1px solid #232323" : "none",
              }}>
                {isUser ? <User size={14} color="var(--accent-foreground, #ffffff)" /> : isOperator ? <Headphones size={14} color="#854d0e" /> : <Bot size={14} color="var(--accent-foreground, #ffffff)" />}
              </div>
              <div style={{
                maxWidth: "80%", padding: "9px 13px",
                borderRadius: isUser ? "12px 12px 2px 12px" : "12px 12px 12px 2px",
                background: isUser ? "#232323" : isOperator ? "#fffbeb" : "#ffffff",
                border: isOperator ? "1px solid #232323" : "1px solid rgba(0,0,0,0.06)",
                fontSize: "12.5px", lineHeight: 1.6,
                color: isUser ? "#ffffff" : "#232323",
                whiteSpace: isUser ? "pre-wrap" : "normal", wordBreak: "break-word",
              }}>
                {isOperator && (
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "#854d0e", marginBottom: "4px", letterSpacing: "0.04em" }}>
                    {(m.name ?? "OPERATOR").toUpperCase()}
                  </div>
                )}
                {isUser ? m.content : <Markdown text={m.content} />}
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
          placeholder={isEscalated ? "Ask about the claim, or message the operator…" : "Type your question…"}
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
