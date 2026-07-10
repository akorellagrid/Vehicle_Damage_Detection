import { useEffect, useRef, useState } from "react";
import { Bot, Send, User, Sparkles, Headphones } from "lucide-react";
import { postChatMessage, pollChatRoom, type ChatRoomMessage, type AssistantClaimContext } from "../../lib/dataApi";
import { Markdown } from "../../components/Markdown";

const SUGGESTIONS = [
  "What damage was found?",
  "Is there any suspected internal damage?",
  "Why is the repair cost this much?",
];

const POLL_MS = 2500;

interface AssistantChatProps {
  jobId: string;
  claimId?: string;
  context?: AssistantClaimContext;
}

/**
 * Live claim chat, grounded in this completed assessment's VLM reasoning.
 * Uses jobId as the chat room id. The AI answers until a question is both
 * out of its scope AND relevant to the claim — then it hands off to a human
 * operator and goes silent until summoned with "#AI".
 */
export function AssistantChat({ jobId, claimId, context }: AssistantChatProps) {
  const [messages, setMessages] = useState<ChatRoomMessage[]>([]);
  const [status, setStatus] = useState<"bot" | "escalated">("bot");
  const [operatorName, setOperatorName] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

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

  // Poll for new messages (operator replies, join notices) so the chat stays live.
  useEffect(() => {
    let cancelled = false;
    async function tick() {
      try {
        const snap = await pollChatRoom(jobId, 0);
        if (!cancelled) apply(snap);
      } catch {
        // transient poll failure — try again next tick
      }
    }
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [jobId]);

  useEffect(scrollToEnd, [messages, busy]);

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;

    // Optimistic echo — negative id so it never collides with a real server id.
    setMessages((prev) => [...prev, { id: -1, role: "user", content: question, ts: new Date().toISOString() }]);
    setInput("");
    setError(null);
    setBusy(true);
    scrollToEnd();

    try {
      const snap = await postChatMessage(jobId, question, { claimId, context });
      apply(snap);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach the assistant.");
    } finally {
      setBusy(false);
      scrollToEnd();
    }
  }

  // Once an operator joins, the AI keeps auto-answering in-scope questions
  // (group chat) — it's not silenced, it just defers quietly on anything it
  // can't answer. So this only gates the banner/placeholder copy now, not
  // whether a reply might arrive.
  const isEscalated = status === "escalated";

  // Reuses the existing deterministic escalation path (_wants_operator in
  // backend/app/routers/chat.py) rather than a dedicated endpoint — this exact
  // phrasing always matches it, handing off to the admin Live Chats inbox
  // (AdminChatPage) immediately, no model judgment call.
  function connectToAdjuster() {
    if (isEscalated || busy) return;
    send("I'd like to speak with a human adjuster, please.");
  }

  return (
    <div style={{ marginTop: "16px", background: "#ffffff", border: "1px solid rgba(0,0,0,0.08)", borderRadius: "12px", overflow: "hidden" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "12px 16px", background: "#0a0a0a" }}>
        <div style={{ width: "30px", height: "30px", borderRadius: "8px", background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Bot size={17} color="#0a0a0a" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: "#ffffff" }}>Ask the AI Assistant</div>
          <div style={{ fontSize: "10px", color: "#888882" }}>Answers are based only on this vehicle's AI analysis</div>
        </div>
        {!isEscalated && (
          <button
            onClick={connectToAdjuster}
            disabled={busy}
            title="Connect with a human adjuster"
            style={{
              display: "flex", alignItems: "center", gap: "6px", flexShrink: 0,
              padding: "6px 11px", borderRadius: "999px", border: "1px solid rgba(255,255,255,0.2)",
              background: "rgba(255,255,255,0.06)", color: "#ffffff",
              fontSize: "11px", fontWeight: 700, cursor: busy ? "default" : "pointer",
            }}
          >
            <Headphones size={13} /> Adjuster
          </button>
        )}
        <Sparkles size={15} color="var(--accent)" />
      </div>

      {isEscalated && (
        <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "9px 16px", background: "#fffbeb", borderBottom: "1px solid #fde68a" }}>
          <Headphones size={14} color="#854d0e" />
          <span style={{ fontSize: "11.5px", color: "#854d0e" }}>
            {operatorName
              ? `${operatorName} has joined this chat. The AI still answers claim questions automatically — start with "#AI" to ask it something else directly.`
              : "Connecting you to a human operator…"}
          </span>
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} style={{ maxHeight: "320px", overflowY: "auto", padding: "16px", display: "flex", flexDirection: "column", gap: "12px" }}>
        {messages.length === 0 && (
          <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
            <p style={{ fontSize: "12px", color: "#888882", marginBottom: "12px" }}>
              Ask about the findings, suspected internal damage, or repair costs.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", justifyContent: "center" }}>
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  disabled={busy}
                  style={{
                    fontSize: "11px", color: "#0a0a0a", background: "#f5f5f0",
                    border: "1px solid rgba(0,0,0,0.08)", borderRadius: "16px",
                    padding: "6px 12px", cursor: busy ? "default" : "pointer",
                  }}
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
              <div key={m.id} style={{ textAlign: "center", fontSize: "11px", color: "#888882", fontStyle: "italic", padding: "2px 0" }}>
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
                background: isUser ? "#0a0a0a" : isOperator ? "#fffbeb" : "var(--accent)",
                border: isOperator ? "1px solid var(--accent)" : "none",
              }}>
                {isUser ? <User size={14} color="#ffffff" /> : isOperator ? <Headphones size={14} color="#854d0e" /> : <Bot size={14} color="#0a0a0a" />}
              </div>
              <div style={{
                maxWidth: "78%",
                padding: "9px 13px",
                borderRadius: isUser ? "12px 12px 2px 12px" : "12px 12px 12px 2px",
                background: isUser ? "#0a0a0a" : isOperator ? "#fffbeb" : "#f5f5f0",
                border: isOperator ? "1px solid var(--accent)" : "1px solid rgba(0,0,0,0.05)",
                fontSize: "12.5px", lineHeight: 1.6,
                color: isUser ? "#ffffff" : "#0a0a0a",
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
            <div style={{ width: "26px", height: "26px", borderRadius: "50%", background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Bot size={14} color="#0a0a0a" />
            </div>
            <div style={{ fontSize: "12px", color: "#888882", fontStyle: "italic" }}>Thinking…</div>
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
        style={{ display: "flex", gap: "8px", padding: "12px 16px", borderTop: "1px solid rgba(0,0,0,0.06)" }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={isEscalated ? "Ask about the claim, or message the operator…" : "Ask about the damage or repair cost…"}
          disabled={busy}
          style={{
            flex: 1, padding: "10px 14px", border: "1px solid rgba(0,0,0,0.12)",
            borderRadius: "10px", fontSize: "13px", color: "#0a0a0a", background: "#ffffff",
            outline: "none", boxSizing: "border-box",
          }}
          onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
          onBlur={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.12)")}
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          style={{
            width: "42px", borderRadius: "10px", border: "none",
            background: busy || !input.trim() ? "#e8e8e3" : "var(--accent)",
            color: "#0a0a0a", cursor: busy || !input.trim() ? "default" : "pointer",
            display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
          }}
        >
          <Send size={16} />
        </button>
      </form>
    </div>
  );
}
