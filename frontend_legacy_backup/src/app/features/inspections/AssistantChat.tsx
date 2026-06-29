import { useRef, useState } from "react";
import { Bot, Send, User, Sparkles, Headphones } from "lucide-react";
import { apiAssistantChat, type AssistantChatMessage } from "../../lib/dataApi";

interface ChatTurn extends AssistantChatMessage {
  escalated?: boolean;
}

const SUGGESTIONS = [
  "What damage was found?",
  "Is there any suspected internal damage?",
  "Why is the repair cost this much?",
];

interface AssistantChatProps {
  jobId: string;
}

/**
 * Grounded Q&A assistant over the completed assessment's VLM reasoning.
 * Talks to POST /assistant/chat — answers are limited to what the VLM analyzed,
 * and the backend can escalate the conversation to a human operator.
 */
export function AssistantChat({ jobId }: AssistantChatProps) {
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  function scrollToEnd() {
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  }

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;

    const history = [...messages, { role: "user" as const, content: question }];
    setMessages(history);
    setInput("");
    setError(null);
    setBusy(true);
    scrollToEnd();

    try {
      const res = await apiAssistantChat({
        jobId,
        messages: history.map((m) => ({ role: m.role, content: m.content })),
      });
      setMessages((prev) => [...prev, { role: "assistant", content: res.reply, escalated: res.escalated }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach the assistant.");
    } finally {
      setBusy(false);
      scrollToEnd();
    }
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
        <Sparkles size={15} color="var(--accent)" />
      </div>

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

        {messages.map((m, i) => {
          const isUser = m.role === "user";
          return (
            <div key={i} style={{ display: "flex", gap: "8px", flexDirection: isUser ? "row-reverse" : "row", alignItems: "flex-start" }}>
              <div style={{
                width: "26px", height: "26px", borderRadius: "50%", flexShrink: 0,
                display: "flex", alignItems: "center", justifyContent: "center",
                background: isUser ? "#0a0a0a" : m.escalated ? "#fffbeb" : "var(--accent)",
                border: m.escalated ? "1px solid var(--accent)" : "none",
              }}>
                {isUser ? <User size={14} color="#ffffff" /> : m.escalated ? <Headphones size={14} color="#854d0e" /> : <Bot size={14} color="#0a0a0a" />}
              </div>
              <div style={{
                maxWidth: "78%",
                padding: "9px 13px",
                borderRadius: isUser ? "12px 12px 2px 12px" : "12px 12px 12px 2px",
                background: isUser ? "#0a0a0a" : m.escalated ? "#fffbeb" : "#f5f5f0",
                border: m.escalated ? "1px solid var(--accent)" : "1px solid rgba(0,0,0,0.05)",
                fontSize: "12.5px", lineHeight: 1.6,
                color: isUser ? "#ffffff" : "#0a0a0a",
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
          placeholder="Ask about the damage or repair cost…"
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
