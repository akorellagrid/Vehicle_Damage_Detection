"""
Live group chat: user ↔ AI ↔ operator.

The stateless single-shot assistant (assistant.py) answers one question at a
time with no memory and no escalation path. This is the "room" model: a
persistent (in-memory) conversation the AI answers until a question needs a
human, at which point it hands off to an operator and goes silent unless
summoned with "#AI".

Escalation happens two ways:

  A. Model-decided (see _ROOM_SYSTEM_TEMPLATE) — gated on TWO conditions, both
     required:
       1. The question is out of the chatbot's scope — it can't be answered
          from the claim analysis and genuinely needs a human (policy terms,
          payout disputes, approval overrides, legal/medical, etc.).
       2. The question is actually relevant to THIS claim or vehicle.
     A question that's simply irrelevant (small talk, general knowledge,
     anything unrelated to the claim) must NOT escalate — the AI declines it
     directly. This keeps the operator queue reserved for real claim
     questions a human is actually needed for, not noise.

  B. Explicit user request (see _wants_operator) — when the user directly asks
     to speak with a human/operator ("can I talk to the operator", "connect me
     to an agent"), escalation is DETERMINISTIC pattern matching, not left to
     the model. The model was observed asking clarifying questions instead of
     connecting the user even after being asked directly, twice in a row — a
     request this explicit has to work every time, not "usually".

Once escalated, the AI keeps auto-answering in-scope questions (group chat —
see _run_ai_turn) rather than going silent; it only defers quietly on things
it can't answer, unless summoned with "#AI".

Endpoints:
  POST /chat/{room_id}/message              — user sends a message
  GET  /chat/{room_id}?after={id}            — poll for new messages
  GET  /chat/operator/inbox                  — admin: list escalated rooms
  POST /chat/{room_id}/operator/join         — admin: join a room
  POST /chat/{room_id}/operator/message      — admin: send a message
"""

import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from .. import state
from ..auth_admin import current_admin
from ..core import config
from ..models import AdminUsers
from .assistant import AssistantContext, _build_grounding

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/chat", tags=["chat"])


# ── Request / response contracts ────────────────────────────────────────────────

class UserMessageIn(BaseModel):
    content: str
    claim_id: Optional[str] = None
    context: Optional[AssistantContext] = None   # inline grounding (findings/costs/etc.)


class OperatorMessageIn(BaseModel):
    content: str


# ── Prompts ──────────────────────────────────────────────────────────────────────

_ESCALATE_TOKEN = "[[ESCALATE]]"

_ROOM_SYSTEM_TEMPLATE = """\
You are an insurance claim assistant in a live chat with a customer about THIS ONE
vehicle damage claim. Answer using ONLY the claim analysis below. All amounts are INR.

Rules:
- Use only the facts in the claim analysis. Never invent damages, parts, costs, or
  severities not stated below.
- Be concise and plain-language. You may use **bold** and simple bullet lists.
- Call in a human operator ONLY when BOTH of these are true at once:
    1. The question CANNOT be answered from this claim analysis because it genuinely
       needs a human — e.g. policy terms, payout/settlement disputes, approval
       overrides, legal or medical questions, or any claim-specific fact not stated
       in the findings below.
    2. AND the question IS relevant to this claim or this vehicle — it's actually
       about this claim's damage, repair, cost, approval, or the vehicle itself,
       just something this analysis doesn't cover.
  When BOTH hold, reply with EXACTLY this token on the first line and nothing else:
  {escalate_token}
  Do NOT try to answer such questions yourself. A human operator will take over.
- If the question is NOT relevant to this claim or vehicle at all — small talk,
  general knowledge, or anything unrelated to this claim — do NOT escalate. In one
  short sentence, say you can only help with this claim's damage assessment.
- Questions about the detected damage, parts, severities, repair costs, totals, or
  the approval decision ARE in scope — answer those directly, never escalate them.
- If the analysis has a "Human adjuster changes" section, a human reviewer edited
  this claim: when asked what the admin/adjuster changed or added, describe those
  changes exactly as listed. Never say no changes were made if that section lists any.

=== CLAIM ANALYSIS (the only source you may use) ===
{grounding}
=== END CLAIM ANALYSIS ==="""

_SUMMARY_PROMPT = """\
A human operator is taking over this insurance-claim chat. In 2-3 sentences, write a
handoff summary for the operator: what the claim/vehicle is, what the customer is
asking, and why it needs a human. Plain text, no preamble."""


# ── Model helpers ──────────────────────────────────────────────────────────────

def _model_cfg() -> tuple[str, str]:
    cfg = config.load_config()
    vlm = cfg.get("vlm", {})
    return vlm.get("model_id", "qwen3.5:9b"), vlm.get("ollama_base_url", "http://localhost:11434")


def _convo_for_model(room: Dict[str, Any]) -> List[dict]:
    """Map room messages to a model conversation. `system` notices are omitted —
    they're UI-only join notices, not conversational content."""
    out: List[dict] = []
    for m in room["messages"][-12:]:
        if m["role"] == "user":
            out.append({"role": "user", "content": m["content"]})
        elif m["role"] == "assistant":
            out.append({"role": "assistant", "content": m["content"]})
        elif m["role"] == "operator":
            out.append({"role": "user", "content": f"[Human operator]: {m['content']}"})
        # "system" omitted
    return out


def _ai_generate(room: Dict[str, Any]) -> str:
    from models.vlm_reasoning.ollama_client import chat as ollama_chat

    model, base_url = _model_cfg()
    ctx = AssistantContext(**room["context"]) if room.get("context") else None
    grounding = _build_grounding(ctx, room.get("claim_id"))
    system_prompt = _ROOM_SYSTEM_TEMPLATE.format(escalate_token=_ESCALATE_TOKEN, grounding=grounding)

    messages = [{"role": "system", "content": system_prompt}, *_convo_for_model(room)]
    reply = ollama_chat(
        messages=messages, model=model, base_url=base_url,
        temperature=0.3, num_predict=600, think=False,
    )
    return (reply or "").strip()


def _ai_summary(room: Dict[str, Any]) -> str:
    """Best-effort handoff summary — falls back to a default sentence on error."""
    try:
        from models.vlm_reasoning.ollama_client import chat as ollama_chat

        model, base_url = _model_cfg()
        ctx = AssistantContext(**room["context"]) if room.get("context") else None
        grounding = _build_grounding(ctx, room.get("claim_id"))
        system_prompt = _ROOM_SYSTEM_TEMPLATE.format(escalate_token=_ESCALATE_TOKEN, grounding=grounding)

        messages = [
            {"role": "system", "content": system_prompt},
            *_convo_for_model(room),
            {"role": "user", "content": _SUMMARY_PROMPT},
        ]
        summary = ollama_chat(
            messages=messages, model=model, base_url=base_url,
            temperature=0.3, num_predict=220, think=False,
        )
        return (summary or "").strip() or "Customer has a question this chat could not resolve automatically."
    except Exception as e:
        logger.warning(f"Handoff summary failed: {e}")
        return "Customer has a question this chat could not resolve automatically."


def _run_ai_turn(room: Dict[str, Any], *, force: bool = False) -> None:
    """
    Generate the AI's turn and apply it to the room — this is the group-chat
    behavior: the AI keeps listening even after an operator has joined, and
    speaks up on its own whenever it can actually answer (in-scope), while
    staying silent and deferring to the operator on anything it can't.

    Not escalated yet:
      - Can answer  -> reply directly.
      - Can't AND is relevant to the claim -> escalate (first time only):
        write the handoff summary, flip status, post the handoff message.
      - Can't AND is irrelevant -> reply directly (the model's own polite
        decline — see _ROOM_SYSTEM_TEMPLATE) — requirement: never escalate
        on irrelevant questions.

    Already escalated (operator owns the room):
      - Can answer  -> reply directly, automatically, same as above. The
        operator being present doesn't mute the AI on things it knows.
      - Can't answer, NOT explicitly summoned ("#AI") -> stay silent. No
        message posted at all — this is a normal turn the operator should
        take, not a re-escalation.
      - Can't answer, explicitly summoned -> post a short note that the
        operator is already on it, so the user knows the summon landed.

    Before any of that: if the LAST user message is an explicit, unambiguous
    request to speak with a human (_wants_operator), escalate immediately —
    no model call, no scope judgment. This must be reliable every time, so
    it's plain pattern matching, not something the model can talk its way out
    of (it was observed doing exactly that: asking clarifying questions
    instead of connecting the user after being asked directly, twice).
    """
    already_escalated = room["status"] == "escalated"

    # Flagged for the whole turn (including the explicit-request/summary path
    # below, which still calls the model) so a concurrent poll — the
    # operator's, most importantly — can show "AI is thinking…" while this
    # request is blocked on Ollama. Always cleared in `finally`, including on
    # the early-return / exception paths.
    state.set_thinking(room, True)
    try:
        if not already_escalated:
            last_user = next((m for m in reversed(room["messages"]) if m["role"] == "user"), None)
            if last_user and _wants_operator(last_user["content"]):
                room["summary"] = _ai_summary(room)
                room["status"] = "escalated"
                state.append_message(room, "assistant",
                    "Sure — connecting you with a human operator now. They'll be with you shortly.")
                return

        try:
            raw = _ai_generate(room)
        except Exception as e:
            logger.error(f"AI turn failed for room {room['room_id']}: {e}")
            if force or not already_escalated:
                state.append_message(room, "assistant",
                    "The assistant is temporarily unavailable (the local model could not be "
                    "reached). Please try again in a moment.")
            return

        if _ESCALATE_TOKEN in raw:
            if not already_escalated:
                room["summary"] = _ai_summary(room)
                room["status"] = "escalated"
                state.append_message(room, "assistant",
                    "That's beyond what I can answer here — I'm bringing in a human "
                    "operator to help with this. They'll be with you shortly.")
            elif force:
                state.append_message(room, "assistant",
                    "A human operator is already on this chat and best placed to help with that.")
            else:
                pass  # already escalated, not summoned -> silently defer, no message.
        else:
            state.append_message(room, "assistant", raw)
    finally:
        state.set_thinking(room, False)


def _strip_summon(content: str) -> tuple[str, bool]:
    """(text, is_summon) — is_summon when the message starts with "#AI"."""
    stripped = content.strip()
    if stripped[:3].lower() == "#ai":
        text = stripped[3:].lstrip()
        if text.startswith(":"):
            text = text[1:].lstrip()
        return text, True
    return content, False


# Explicit, unambiguous requests to speak with a human — checked with plain
# substring matching rather than left to the model (see module docstring,
# escalation path B). Deliberately broad: a false positive just means an
# operator gets pinged on an unambiguous phrase; a false negative means the
# user gets ignored after directly asking for help, which is the actual bug
# this exists to fix.
_OPERATOR_REQUEST_PHRASES = (
    "talk to the operator", "talk to an operator", "talk to operator",
    "talk with the operator", "talk with an operator", "talk with operator",
    "talk to a human", "talk with a human", "talk to someone", "talk with someone",
    "speak to the operator", "speak to an operator", "speak to operator",
    "speak with the operator", "speak with an operator", "speak with operator",
    "speak to a human", "speak with a human", "speak to someone", "speak with someone",
    "connect me to", "connect me with", "put me through to",
    "want to talk to the operator", "want an operator", "want a human",
    "want a real person", "want to speak to a human", "want to speak with a human",
    "human agent", "live agent", "real person", "actual person", "real human",
    "can i talk to the operator", "can i talk to an operator", "can i talk to operator",
    "can i speak to the operator", "can i speak to an operator", "can i speak with",
    "could i talk to", "could i speak to",
    "escalate this", "escalate me", "get me a human", "get me an operator",
    "transfer me to", "hand this over to",
)


def _wants_operator(text: str) -> bool:
    """True when the message is an explicit request to speak with a human."""
    t = text.lower()
    return any(p in t for p in _OPERATOR_REQUEST_PHRASES)


# ── Endpoints ──────────────────────────────────────────────────────────────────

@router.post("/{room_id}/message")
def send_user_message(room_id: str, body: UserMessageIn) -> dict:
    context = body.context.model_dump() if body.context else None
    room = state.get_or_create_room(room_id, claim_id=body.claim_id, context=context)

    text, is_summon = _strip_summon(body.content)
    state.append_message(room, "user", text if is_summon else body.content)

    # Group chat: the AI evaluates every user message, even once an operator
    # has joined — it just stays silent (unless summoned) when the answer
    # isn't in its scope. See _run_ai_turn.
    _run_ai_turn(room, force=is_summon)

    return state.room_snapshot(room)


@router.get("/operator/inbox")
def list_operator_rooms(admin: AdminUsers = Depends(current_admin)) -> List[dict]:
    rooms = [r for r in state.chat_rooms.values() if r["status"] == "escalated"]
    rooms.sort(key=lambda r: r["updated_at"], reverse=True)
    out = []
    for r in rooms:
        last = r["messages"][-1]["content"] if r["messages"] else ""
        out.append({
            "room_id": r["room_id"], "claim_id": r.get("claim_id"), "status": r["status"],
            "operator_joined": r["operator_joined"], "operator_name": r.get("operator_name"),
            "summary": r.get("summary"), "updated_at": r["updated_at"],
            "message_count": len(r["messages"]), "last_message": last[:120],
            "ai_thinking": r.get("thinking", False),
        })
    return out


@router.get("/{room_id}")
def poll_room(room_id: str, after: int = 0) -> dict:
    room = state.chat_rooms.get(room_id)
    if room is None:
        # No messages yet — let the client poll before the first message exists.
        return {
            "room_id": room_id, "claim_id": None, "status": "bot",
            "operator_joined": False, "operator_name": None, "summary": None,
            "ai_thinking": False,
            "messages": [],
        }
    return state.room_snapshot(room, after=after)


@router.post("/{room_id}/operator/join")
def operator_join(room_id: str, admin: AdminUsers = Depends(current_admin)) -> dict:
    room = state.get_or_create_room(room_id)
    room["operator_joined"] = True
    room["operator_name"] = admin.name
    state.append_message(room, "system", f"{admin.name} (operator) joined the chat.")
    return state.room_snapshot(room)


@router.post("/{room_id}/operator/message")
def operator_message(
    room_id: str, body: OperatorMessageIn, admin: AdminUsers = Depends(current_admin),
) -> dict:
    room = state.get_or_create_room(room_id)
    if not room["operator_joined"]:
        room["operator_joined"] = True
        room["operator_name"] = admin.name
        state.append_message(room, "system", f"{admin.name} (operator) joined the chat.")

    text, is_summon = _strip_summon(body.content)
    state.append_message(room, "operator", text if is_summon else body.content, name=admin.name)

    # Unlike the user endpoint, the operator's own messages don't auto-trigger
    # the AI — they're a human already answering. Only an explicit "#AI" summon
    # calls it in, and that summon always gets an acknowledgment either way.
    if is_summon:
        _run_ai_turn(room, force=True)

    return state.room_snapshot(room)
