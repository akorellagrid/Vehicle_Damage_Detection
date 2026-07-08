import { useEffect, useRef, useState } from "react";
import { MessageSquare, Headphones, Bot, Send } from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { Markdown } from "../../components/Markdown";
import {
  listChatInbox, pollChatRoom, joinChatRoom, sendOperatorMessage,
  type OperatorInboxRoom, type ChatRoomMessage,
} from "./adminApi";

const INK = "#232323", SUB = "#685D54", FAINT = "#9a978f", LINE = "#EAE0D2", SOFT = "#EFE8DC";
const AMBER = "#ea8a16", GREEN = "#16a34a";

interface Props {
  adminName: string;
  onNavigate: (p: string) => void;
  onLogout: () => void;
}

const INBOX_POLL_MS = 3000;
const ROOM_POLL_MS = 2500;

function fmtRelative(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? "" : "s"} ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function AdminChatPage({ adminName, onNavigate, onLogout }: Props) {
  const [rooms, setRooms] = useState<OperatorInboxRoom[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatRoomMessage[]>([]);
  const [summary, setSummary] = useState<string | null>(null);
  const [operatorJoined, setOperatorJoined] = useState(false);
  const [aiThinking, setAiThinking] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hasSelectedRef = useRef(false);

  // Inbox — the operator's work queue of escalated rooms.
  useEffect(() => {
    let cancelled = false;
    async function tick() {
      try {
        const list = await listChatInbox();
        if (cancelled) return;
        setRooms(list);
        if (!hasSelectedRef.current && list.length > 0) {
          hasSelectedRef.current = true;
          setActiveId(list[0].room_id);
        }
      } catch {
        // transient poll failure — try again next tick
      }
    }
    tick();
    const id = setInterval(tick, INBOX_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // Active room transcript.
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    async function tick() {
      try {
        const snap = await pollChatRoom(activeId!, 0);
        if (cancelled) return;
        setMessages(snap.messages);
        setSummary(snap.summary);
        setOperatorJoined(snap.operator_joined);
        setAiThinking(snap.ai_thinking);
      } catch {
        // transient poll failure — try again next tick
      }
    }
    tick();
    const id = setInterval(tick, ROOM_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [activeId]);

  useEffect(() => {
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  }, [messages, aiThinking]);

  async function handleJoin() {
    if (!activeId) return;
    setBusy(true);
    try {
      const snap = await joinChatRoom(activeId);
      setMessages(snap.messages);
      setOperatorJoined(snap.operator_joined);
    } finally {
      setBusy(false);
    }
  }

  async function handleSend() {
    const text = input.trim();
    if (!text || !activeId || busy) return;
    setInput("");
    setBusy(true);
    try {
      const snap = await sendOperatorMessage(activeId, text);
      setMessages(snap.messages);
      setOperatorJoined(snap.operator_joined);
    } finally {
      setBusy(false);
    }
  }

  const active = rooms.find((r) => r.room_id === activeId) ?? null;

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: "#FBF7F4" }}>
      <AdminSidebar adminName={adminName} activePage="chats" onNavigate={onNavigate} onLogout={onLogout} />

      <div className="anim-page" style={{ flex: 1, display: "flex", overflow: "hidden" }}>
        {/* ── Inbox pane ─────────────────────────────────────────────────────── */}
        <div style={{ width: "320px", flexShrink: 0, borderRight: `1px solid ${LINE}`, display: "flex", flexDirection: "column", background: "#fff" }}>
          <div style={{ height: "60px", display: "flex", alignItems: "center", padding: "0 20px", gap: "10px", borderBottom: `1px solid ${LINE}`, flexShrink: 0 }}>
            <MessageSquare size={17} color={INK} />
            <span style={{ fontSize: "15px", fontWeight: 700, color: INK }}>Live Chats</span>
          </div>

          <div style={{ flex: 1, overflowY: "auto" }}>
            {rooms.length === 0 ? (
              <div style={{ padding: "32px 20px", textAlign: "center" }}>
                <p style={{ fontSize: "12.5px", color: SUB }}>No chats waiting for an operator right now.</p>
              </div>
            ) : (
              rooms.map((r) => {
                const isActive = r.room_id === activeId;
                return (
                  <div key={r.room_id} onClick={() => { hasSelectedRef.current = true; setActiveId(r.room_id); }}
                    style={{
                      padding: "14px 20px", cursor: "pointer",
                      background: isActive ? SOFT : "transparent",
                      borderLeft: isActive ? `3px solid ${INK}` : "3px solid transparent",
                      borderBottom: `1px solid ${LINE}`,
                    }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                      <span style={{ fontSize: "13px", fontWeight: 600, color: INK, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r.claim_id ?? r.room_id.slice(0, 10)}
                      </span>
                      <span style={{ fontSize: "10.5px", color: FAINT, whiteSpace: "nowrap", flexShrink: 0 }}>{fmtRelative(r.updated_at)}</span>
                    </div>
                    <p style={{ fontSize: "12px", color: SUB, marginTop: "4px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {r.last_message || "—"}
                    </p>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "7px" }}>
                      <span style={{
                        display: "inline-block", fontSize: "9.5px", fontWeight: 700,
                        letterSpacing: "0.04em", padding: "3px 8px", borderRadius: "999px",
                        background: r.operator_joined ? "#eef7f0" : "#fffbeb",
                        color: r.operator_joined ? GREEN : AMBER,
                      }}>
                        {r.operator_joined ? "OPERATOR JOINED" : "AWAITING OPERATOR"}
                      </span>
                      {r.ai_thinking && (
                        <span title="AI is thinking" style={{ fontSize: "9.5px", fontWeight: 700, color: SUB, fontStyle: "italic" }}>
                          AI thinking…
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* ── Room pane ──────────────────────────────────────────────────────── */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          {!active ? (
            <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <p style={{ fontSize: "13px", color: SUB }}>Select a chat from the left to view it.</p>
            </div>
          ) : (
            <>
              <div style={{ padding: "16px 24px", borderBottom: `1px solid ${LINE}`, background: "#fff", flexShrink: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <span style={{ fontSize: "15px", fontWeight: 700, color: INK }}>{active.claim_id ?? active.room_id}</span>
                  {operatorJoined && (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "10.5px", fontWeight: 700, color: GREEN, background: "#eef7f0", padding: "3px 9px", borderRadius: "999px" }}>
                      <Headphones size={11} /> JOINED
                    </span>
                  )}
                </div>
                {summary && (
                  <div style={{ marginTop: "10px", fontSize: "12px", color: SUB, background: SOFT, borderRadius: "10px", padding: "10px 13px", lineHeight: 1.5 }}>
                    <strong style={{ color: INK }}>AI handoff summary: </strong>{summary}
                  </div>
                )}
              </div>

              <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", padding: "20px 24px", display: "flex", flexDirection: "column", gap: "12px" }}>
                {messages.map((m) => {
                  if (m.role === "system") {
                    return (
                      <div key={m.id} style={{ textAlign: "center", fontSize: "11px", color: FAINT, fontStyle: "italic" }}>
                        {m.content}
                      </div>
                    );
                  }
                  const isOperator = m.role === "operator";
                  const isAssistant = m.role === "assistant";
                  const label = isOperator ? "YOU" : isAssistant ? "AI ASSISTANT" : "CUSTOMER";
                  const alignRight = isOperator;
                  return (
                    <div key={m.id} style={{ display: "flex", flexDirection: "column", alignItems: alignRight ? "flex-end" : "flex-start" }}>
                      <span style={{ fontSize: "9.5px", fontWeight: 700, letterSpacing: "0.05em", color: FAINT, marginBottom: "3px" }}>
                        {label}
                      </span>
                      <div style={{
                        maxWidth: "70%", padding: "10px 14px", borderRadius: "12px",
                        background: isOperator ? INK : isAssistant ? SOFT : "#fff",
                        border: isAssistant ? "none" : isOperator ? "none" : `1px solid ${LINE}`,
                        color: isOperator ? "#fff" : INK,
                        fontSize: "13px", lineHeight: 1.55,
                        whiteSpace: isOperator ? "pre-wrap" : "normal", wordBreak: "break-word",
                      }}>
                        {isOperator ? m.content : <Markdown text={m.content} />}
                      </div>
                    </div>
                  );
                })}
                {messages.length === 0 && !aiThinking && (
                  <p style={{ fontSize: "12.5px", color: SUB, textAlign: "center" }}>No messages yet.</p>
                )}
                {aiThinking && (
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", alignSelf: "flex-start" }}>
                    <span style={{ width: "24px", height: "24px", borderRadius: "50%", background: SOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                      <Bot size={13} color={INK} />
                    </span>
                    <span style={{ fontSize: "12px", color: SUB, fontStyle: "italic" }}>AI is thinking…</span>
                  </div>
                )}
              </div>

              <div style={{ padding: "14px 24px", borderTop: `1px solid ${LINE}`, background: "#fff", flexShrink: 0 }}>
                {!operatorJoined ? (
                  <button onClick={handleJoin} disabled={busy}
                    style={{ width: "100%", padding: "11px", borderRadius: "10px", border: "none", background: INK, color: "#fff", fontSize: "13px", fontWeight: 700, cursor: busy ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" }}>
                    <Headphones size={15} /> Join this chat as operator
                  </button>
                ) : (
                  <>
                    <form onSubmit={(e) => { e.preventDefault(); handleSend(); }} style={{ display: "flex", gap: "8px" }}>
                      <input
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        placeholder="Reply to the customer…"
                        disabled={busy}
                        style={{ flex: 1, padding: "10px 14px", border: `1px solid ${LINE}`, borderRadius: "10px", fontSize: "13px", color: INK, outline: "none", boxSizing: "border-box" }}
                      />
                      <button type="submit" disabled={busy || !input.trim()}
                        style={{ width: "42px", borderRadius: "10px", border: "none", background: busy || !input.trim() ? SOFT : INK, color: "#fff", cursor: busy || !input.trim() ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                        <Send size={16} />
                      </button>
                    </form>
                    <p style={{ fontSize: "10.5px", color: FAINT, marginTop: "7px" }}>
                      <Bot size={11} style={{ verticalAlign: "-2px", marginRight: "3px" }} />
                      The AI still auto-answers claim questions in this chat — send "#AI ..." to ask it something directly.
                    </p>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
