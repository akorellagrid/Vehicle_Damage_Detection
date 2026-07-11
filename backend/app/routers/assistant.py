"""
Grounded AI claim assistant.

  POST /assistant/chat — answer a user's question about ONE claim, using ONLY that
                         claim's stored assessment (findings + cost + approval).

The assistant is deliberately GROUNDED: it may only use the claim analysis passed
in the request (the same anti-hallucination contract as the assessment pipeline —
it never invents damages, costs, or facts the VLM did not produce). Questions
outside the claim's scope get a polite "I can only discuss this claim" reply.

The frontend (AssistantChat.tsx / ClaimChatWidget.tsx) posts:
  { job_id?, claim_id?, context?: {vehicle, findings[], total_min, total_max,
    approval, status}, messages: [{role, content}] }
and expects:
  { reply: str, escalated: bool, escalation_id: int | null }
"""

import logging
from typing import List, Optional

from fastapi import APIRouter
from pydantic import BaseModel

from ..core import config

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/assistant", tags=["assistant"])


# ── Request / response contract (mirrors frontend dataApi.ts) ──────────────────

class AssistantFinding(BaseModel):
    area: str = ""
    damage: str = ""
    severity: str = ""
    confidence: float = 0.0
    costMin: int = 0
    costMax: int = 0
    # Human-adjuster provenance — mirrors the "ADMIN ASSESSMENT" badge in the UI.
    # adminEdited=True means a human reviewer added or changed this finding;
    # editKind describes how (e.g. "added", "reclassified", "bbox").
    adminEdited: bool = False
    editKind: str = ""


class AssistantContext(BaseModel):
    vehicle: Optional[str] = None
    findings: Optional[List[AssistantFinding]] = None
    total_min: Optional[int] = None
    total_max: Optional[int] = None
    approval: Optional[str] = None
    status: Optional[str] = None


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    job_id: Optional[str] = None
    claim_id: Optional[str] = None
    context: Optional[AssistantContext] = None
    messages: List[ChatMessage] = []


class ChatResponse(BaseModel):
    reply: str
    escalated: bool = False
    escalation_id: Optional[int] = None


# ── Grounding ──────────────────────────────────────────────────────────────────

def _build_grounding(ctx: Optional[AssistantContext], claim_id: Optional[str]) -> str:
    """Render the claim analysis into a compact text block the model may cite."""
    if ctx is None:
        return "No assessment data is available for this claim."

    lines: List[str] = []
    if claim_id:
        lines.append(f"Claim ID: {claim_id}")
    if ctx.vehicle:
        lines.append(f"Vehicle: {ctx.vehicle}")
    if ctx.approval:
        lines.append(f"Approval decision: {ctx.approval}")
    if ctx.status:
        lines.append(f"Status: {ctx.status}")
    if ctx.total_min is not None and ctx.total_max is not None:
        lines.append(f"Estimated total repair cost: INR {ctx.total_min:,} - {ctx.total_max:,}")

    findings = ctx.findings or []
    if findings:
        lines.append(f"\nFindings ({len(findings)}):")
        for i, f in enumerate(findings, 1):
            conf = f" ({int(f.confidence)}% confidence)" if f.confidence else ""
            tag = ""
            if f.adminEdited:
                kind = f.editKind or "adjusted"
                tag = f"  [human adjuster: {kind}]"
            lines.append(
                f"  {i}. {f.area or 'unknown part'} — {f.damage or 'damage'}"
                f"{conf} — INR {f.costMin:,}-{f.costMax:,}{tag}"
            )
    else:
        lines.append("\nNo individual damage findings are recorded for this claim.")

    # Dedicated summary of what a human reviewer changed, so the assistant can
    # answer "what did the admin change?" precisely instead of denying any changes.
    edited = [f for f in findings if f.adminEdited]
    if edited:
        lines.append(f"\nHuman adjuster changes ({len(edited)}):")
        for f in edited:
            kind = f.editKind or "adjusted"
            lines.append(
                f"  - {f.area or 'unknown part'}: {kind} — now recorded as "
                f"{f.damage or 'damage'} ({f.severity or 'unknown'} severity), "
                f"INR {f.costMin:,}-{f.costMax:,}"
            )
        lines.append(
            "This claim was reviewed and updated by a human adjuster; the changes "
            "above are part of the current assessment."
        )
    else:
        lines.append(
            "\nHuman adjuster changes: none — every finding above is the AI's "
            "original assessment, not altered by a human reviewer."
        )

    return "\n".join(lines)


_SYSTEM_TEMPLATE = """\
You are an insurance claim assistant. Answer the user's questions about THIS ONE
vehicle damage claim using ONLY the claim analysis below. All amounts are in INR.

Rules:
- Use only the facts in the claim analysis. Never invent damages, parts, costs,
  severities, or any detail that is not stated below.
- Be concise, clear, and plain-language. A short paragraph or a tight list is ideal.
- If asked about something not covered by this analysis (other claims, legal/medical
  advice, policy terms, or any fact not in the findings), say you can only discuss
  this claim's damage assessment and suggest contacting a human agent.
- Do not re-run or second-guess the assessment; explain what it already found.
- If the analysis has a "Human adjuster changes" section, a human reviewer edited
  this claim: when asked what the admin/adjuster changed or added, describe those
  changes exactly as listed. Never say no changes were made if that section lists any.

=== CLAIM ANALYSIS (the only source you may use) ===
{grounding}
=== END CLAIM ANALYSIS ==="""


@router.post("/chat", response_model=ChatResponse)
async def assistant_chat(request: ChatRequest) -> ChatResponse:
    """Answer a grounded question about one claim via the local VLM (text-only)."""
    from models.vlm_reasoning.ollama_client import chat as ollama_chat

    cfg = config.load_config()
    vlm = cfg.get("vlm", {})
    model = vlm.get("model_id", "qwen3.5:9b")
    base_url = vlm.get("ollama_base_url", "http://localhost:11434")

    grounding = _build_grounding(request.context, request.claim_id)
    system_prompt = _SYSTEM_TEMPLATE.format(grounding=grounding)

    # Keep only valid user/assistant turns; cap history so context stays bounded.
    convo = [
        {"role": m.role, "content": m.content}
        for m in request.messages
        if m.role in ("user", "assistant") and m.content.strip()
    ][-12:]
    if not convo:
        return ChatResponse(reply="Ask me anything about this claim's damage assessment.")

    messages = [{"role": "system", "content": system_prompt}, *convo]

    try:
        reply = ollama_chat(
            messages=messages,
            model=model,
            base_url=base_url,
            temperature=0.3,        # grounded Q&A — keep it factual, low drift
            num_predict=600,
            think=False,
        )
    except Exception as e:
        logger.error(f"Assistant chat failed: {e}")
        return ChatResponse(
            reply="The assistant is temporarily unavailable (the local model could "
                  "not be reached). Please try again in a moment."
        )

    reply = (reply or "").strip() or "I don't have anything to add on that for this claim."
    logger.info(f"Assistant answered claim={request.claim_id} ({len(reply)} chars)")
    return ChatResponse(reply=reply, escalated=False, escalation_id=None)
