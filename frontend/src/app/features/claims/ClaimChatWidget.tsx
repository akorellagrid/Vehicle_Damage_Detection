import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bot, Send, User, X, MessageCircle, Headphones, ImageIcon } from "lucide-react";
import {
  postChatMessage,
  pollChatRoom,
  type ChatRoomMessage,
  type AssistantClaimContext,
} from "../../lib/dataApi";
import { Markdown } from "../../components/Markdown";
import { useNarrow } from "../../lib/useNarrow";
import { AnnotatedImage } from "../inspections/AnnotatedImage";
import { prettifyLabel } from "../../lib/api";
import type { Claim } from "../../lib/claimsStore";

const SUGGESTIONS = [
  "What damage was found?",
  "Show me the annotated damage image",
  "Why is the repair cost this much?",
  "Is this claim auto-approved?",
];

// User intent: "show me the image / annotated photo / damage picture / masks".
const IMAGE_INTENT = /\b(image|images|photo|photos|picture|pictures|pic|pics|annotat\w*|visual|overlay|mask|masks|show me|see the|damage (photo|image|pic))\b/i;

// Stale backend refusals about images (stored in rooms before image requests were
// handled client-side). We now show images ourselves, so these are just noise —
// hide them from the transcript.
const IMAGE_REFUSAL = /cannot (provide|display|show|generate|include).{0,40}(image|annotation|visual)/i;

const POLL_MS = 2500;

// The assistant's persona name. Swap for any you like:
// "Lens" · "Dex" · "Auto" · "Sherlock" · "Pixel" · "Ada".
const ASSISTANT_NAME = "Lens";

/** An assistant "message" that shows the claim's annotated damage image(s) —
 *  the same boxed photo(s) the Reports view renders. Multi-view claims show one
 *  per view; single-photo claims show the one annotated image. */
function MediaImageCard({ claim }: { claim: Claim }) {
  const views = claim.views && claim.views.length > 0 ? claim.views : null;
  return (
    <div style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}>
      <div style={{ width: "26px", height: "26px", borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#232323" }}>
        <Bot size={14} color="#ffffff" />
      </div>
      <div style={{ maxWidth: "88%", background: "#F2ECE3", border: "1px solid rgba(0,0,0,0.05)", borderRadius: "12px 12px 12px 2px", padding: "8px 8px 6px" }}>
        <div style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
          <ImageIcon size={11} /> Annotated damage image
        </div>
        {views ? (
          views.map((v) => (
            <div key={v.name} style={{ marginBottom: "8px" }}>
              <div style={{ fontSize: "10px", color: "#685D54", marginBottom: "4px", textTransform: "capitalize" }}>{v.classifiedView ? prettifyLabel(v.classifiedView) : v.name} view</div>
              <AnnotatedImage src={v.thumbnail} detections={v.detections} naturalSize={{ w: v.imgW, h: v.imgH }} />
            </div>
          ))
        ) : (
          <AnnotatedImage src={claim.thumbnail} detections={claim.detections} naturalSize={{ w: claim.imgW, h: claim.imgH }} />
        )}
      </div>
    </div>
  );
}

interface ClaimChatWidgetProps {
  /** Title shown in the widget header (e.g. the claim id). */
  title: string;
  /** Originating assessment job — unlocks full VLM reasoning when present. */
  jobId?: string;
  claimId?: string;
  /** Inline grounding context (claim findings) for when no jobId is available. */
  context: AssistantClaimContext;
  /** The full claim — lets the assistant show the annotated image on request. */
  claim?: Claim;
  /** Notifies the parent when the panel opens/closes so it can make room. */
  onOpenChange?: (open: boolean) => void;
}

/**
 * Floating chat widget (Swiggy-style) for the Claims detail view. A launcher
 * bubble sits bottom-right; clicking it opens a compact chat panel grounded in
 * the claim's AI findings. Lives in the same room model as AssistantChat, so
 * escalation to a human operator works here too.
 */
export function ClaimChatWidget({ title, jobId, claimId, context, claim, onOpenChange }: ClaimChatWidgetProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatRoomMessage[]>([]);
  const [status, setStatus] = useState<"bot" | "escalated">("bot");
  const [operatorName, setOperatorName] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Locally-injected chat items (the user's image request + the claim's annotated
  // photos). Image requests are answered fully client-side, so these live here —
  // separate from the server message stream so the 2.5s poll never wipes them.
  // Merged with server messages by timestamp at render.
  const [localItems, setLocalItems] = useState<Array<{ id: string; ts: string; kind: "user" | "image" | "note"; text?: string }>>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const narrow = useNarrow(720);
  // Whether the view is pinned to the newest message. Goes false the moment the
  // user scrolls up to re-read, so the 2.5s poll can't yank them back down.
  const stickRef = useRef(true);
  // The panel is portaled to <body> (outside the app shell's `zoom` + scrolling
  // <main>) to avoid fixed-in-zoom scroll artifacts. We re-apply the app's UI
  // scale and dock the top to the MEASURED bottom of the real top bar, so it
  // aligns exactly regardless of zoom mode — no magic pixel offset.
  const [dock, setDock] = useState({ topUnits: 64, scale: 1 });

  useLayoutEffect(() => {
    if (!open || narrow) return;
    const measure = () => {
      const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1;
      // Anchor to the TOP of <main> — that edge IS exactly the navbar's bottom,
      // so the panel sits flush against the top bar with no gap and no overlap.
      // (Measuring the <header> box was landing a few px low → a visible gap.)
      const main = document.querySelector("main");
      const topPx = main ? main.getBoundingClientRect().top : 64 * scale;
      // top is expressed in the panel's own (zoomed) units → divide out the scale.
      setDock({ topUnits: topPx / scale, scale });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, narrow]);

  const roomId = jobId ?? (claimId ? `claim_${claimId}` : `claim_${title}`);

  // Switching to a different claim = a different room. Clear the previous claim's
  // messages and locally-injected image/notes so nothing bleeds across claims.
  useEffect(() => {
    setMessages([]);
    setLocalItems([]);
  }, [roomId]);

  function scrollToEnd() {
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  }

  // A poll/new message only forces the view to the bottom when the user is
  // already near it. Scrolling up unpins; scrolling back down re-pins.
  function onMessagesScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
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
    if (open && stickRef.current) scrollToEnd();
  }, [open, messages, busy]);

  // Focus the composer when the panel opens — but WITHOUT letting the browser
  // scroll the page's scroll container to reach it (that shifts the claim layout).
  useEffect(() => {
    if (open) {
      stickRef.current = true;   // always land at the newest message on open
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  // Let the parent reserve space so the panel never covers the claim info.
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  // Does this claim have any image to show? (single photo or multi-view.)
  const hasImages = !!(claim && (claim.thumbnail || (claim.views && claim.views.length > 0)));

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;

    stickRef.current = true;   // sending your own message always scrolls to it

    // Image requests are handled ENTIRELY client-side and NEVER hit the backend —
    // its text model would otherwise reply "I cannot provide images…" and, worse,
    // that reply gets stored in the room and reappears every time the claim is
    // reopened. So we always intercept: show the photo if the claim has one, or a
    // clean local note if it doesn't.
    if (IMAGE_INTENT.test(question)) {
      const now = Date.now();
      setLocalItems((prev) => [
        ...prev,
        { id: `u-${now}`, ts: new Date(now).toISOString(), kind: "user", text: question },
        hasImages
          ? { id: `img-${now}`, ts: new Date(now + 1).toISOString(), kind: "image" }
          : { id: `note-${now}`, ts: new Date(now + 1).toISOString(), kind: "note", text: "There's no annotated image on file for this claim yet — I can still help with the damage findings and costs." },
      ]);
      setInput("");
      return;
    }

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

  // Reuses the existing deterministic escalation path (_wants_operator in
  // backend/app/routers/chat.py) rather than a dedicated endpoint — sending
  // this exact phrasing always matches it, so it hands off to the admin
  // Live Chats inbox (AdminChatPage) immediately, no model judgment call.
  function connectToAdjuster() {
    if (isEscalated || busy) return;
    send("I'd like to speak with a human adjuster, please.");
  }

  // ── Launcher bubble (closed) ────────────────────────────────────────────────
  if (!open) {
    return createPortal(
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
        {!narrow && <span style={{ fontSize: "13px", fontWeight: 700 }}>Ask {ASSISTANT_NAME} about this claim</span>}
      </button>,
      document.body,
    );
  }

  // One rendered chat message (system note or a role bubble).
  const renderMsg = (m: ChatRoomMessage) => {
    if (m.role === "system") {
      return (
        <div style={{ textAlign: "center", fontSize: "11px", color: "#685D54", fontStyle: "italic", padding: "2px 0" }}>
          {m.content}
        </div>
      );
    }
    const isUser = m.role === "user";
    const isOperator = m.role === "operator";
    return (
      <div style={{ display: "flex", gap: "8px", flexDirection: isUser ? "row-reverse" : "row", alignItems: "flex-start" }}>
        <div style={{
          width: "26px", height: "26px", borderRadius: "50%", flexShrink: 0,
          display: "flex", alignItems: "center", justifyContent: "center",
          background: isUser ? "#232323" : isOperator ? "#fffbeb" : "#232323",
          border: isOperator ? "1px solid #232323" : "none",
        }}>
          {isUser ? <User size={14} color="#ffffff" /> : isOperator ? <Headphones size={14} color="#854d0e" /> : <Bot size={14} color="#ffffff" />}
        </div>
        <div style={{
          maxWidth: "80%", padding: "9px 13px",
          borderRadius: isUser ? "12px 12px 2px 12px" : "12px 12px 12px 2px",
          background: isUser ? "#232323" : isOperator ? "#fffbeb" : "#F2ECE3",
          border: isOperator ? "1px solid #232323" : isUser ? "none" : "1px solid rgba(0,0,0,0.05)",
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
  };

  // Merge server messages with locally-injected items (image request + photo),
  // ordered by time.
  const timeline: Array<{ key: string; ts: number; node: React.ReactNode }> = [
    ...messages
      .filter((m) => !(m.role === "assistant" && IMAGE_REFUSAL.test(m.content)))
      .map((m, i) => ({ key: `m-${m.id}-${i}`, ts: Date.parse(m.ts || "") || i, node: renderMsg(m) })),
    ...localItems.map((it) => ({
      key: it.id,
      ts: Date.parse(it.ts) || 0,
      node: it.kind === "image"
        ? (claim ? <MediaImageCard claim={claim} /> : null)
        : it.kind === "note"
        ? renderMsg({ id: -1, role: "assistant", content: it.text || "", ts: it.ts } as ChatRoomMessage)
        : renderMsg({ id: -1, role: "user", content: it.text || "", ts: it.ts } as ChatRoomMessage),
    })),
  ].sort((a, b) => a.ts - b.ts);

  const suggestions = SUGGESTIONS.filter((s) => hasImages || !/image|photo|picture/i.test(s));

  // ── Chat panel (open) — docked full-height at the right edge ─────────────────
  // Portaled to <body>, re-scaled to the app's UI zoom, and docked to the MEASURED
  // bottom of the top bar (dock.topUnits) so it never overlaps or gaps the navbar.
  // On small screens it's a full-width, unscaled overlay.
  return createPortal(
    <div
      style={{
        position: "fixed", top: narrow ? 0 : `${dock.topUnits}px`, bottom: 0, right: 0, zIndex: 1000,
        width: narrow ? "100vw" : "400px", maxWidth: "100vw",
        zoom: narrow ? 1 : (dock.scale as unknown as number),
        display: "flex", flexDirection: "column",
        background: "#ffffff", overflow: "hidden",
        borderLeft: "1px solid rgba(0,0,0,0.1)", boxShadow: "-14px 0 44px rgba(0,0,0,0.16)",
      }}
    >
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "13px 16px", background: "var(--accent, #232323)", flexShrink: 0 }}>
        <div style={{ width: "32px", height: "32px", borderRadius: "9px", background: "var(--accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Bot size={18} color="var(--accent-foreground, #ffffff)" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: "var(--accent-foreground, #ffffff)" }}>{ASSISTANT_NAME} · Claim AI</div>
          <div style={{ fontSize: "10px", color: "#685D54", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {title} · grounded in this claim's analysis
          </div>
        </div>
        {!isEscalated && (
          <button
            onClick={connectToAdjuster}
            disabled={busy}
            title="Connect with a human adjuster"
            style={{
              display: "flex", alignItems: "center", gap: "6px", flexShrink: 0,
              padding: "6px 11px", borderRadius: "999px", border: "1px solid rgba(255,255,255,0.25)",
              background: "rgba(255,255,255,0.08)", color: "var(--accent-foreground, #ffffff)",
              fontSize: "11px", fontWeight: 700, cursor: busy ? "default" : "pointer",
            }}
          >
            <Headphones size={13} /> Adjuster
          </button>
        )}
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

      {/* Messages — pure white scroll body (ChatGPT-style) */}
      <div ref={scrollRef} onScroll={onMessagesScroll} style={{ flex: 1, overflowY: "auto", padding: "16px", display: "flex", flexDirection: "column", gap: "12px", background: "#ffffff" }}>
        {messages.length === 0 && localItems.length === 0 && (
          <div style={{ textAlign: "center", padding: "8px 0" }}>
            <div style={{ width: "44px", height: "44px", borderRadius: "12px", background: "var(--accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 10px" }}>
              <Bot size={22} color="var(--accent-foreground, #ffffff)" />
            </div>
            <p style={{ fontSize: "12px", color: "#685D54", marginBottom: "12px", lineHeight: 1.5 }}>
              Hi, I'm {ASSISTANT_NAME} — ask me about the damage, repair costs, or this claim's status.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", justifyContent: "center" }}>
              {suggestions.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  disabled={busy}
                  style={{ fontSize: "11px", color: "#232323", background: "#F2ECE3", border: "1px solid rgba(0,0,0,0.06)", borderRadius: "16px", padding: "6px 12px", cursor: busy ? "default" : "pointer" }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {timeline.map((it) => (
          <div key={it.key}>{it.node}</div>
        ))}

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
          style={{ width: "42px", borderRadius: "10px", border: "none", background: busy || !input.trim() ? "#E5DED2" : "#232323", color: busy || !input.trim() ? "#A39382" : "#ffffff", cursor: busy || !input.trim() ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}
        >
          <Send size={16} />
        </button>
      </form>
    </div>,
    document.body,
  );
}
