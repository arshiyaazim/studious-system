"""
Fazle Core — Claude AI Agent
Streaming chat endpoint with tool calling into live system data.
Routes: GET /agent/status, POST /agent/toggle, POST /agent/chat
"""
import json
import logging
from typing import AsyncIterator

import httpx
from anthropic import AsyncAnthropic
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.config import get_settings

log = logging.getLogger("fazle.claude_agent")

router = APIRouter(prefix="/agent", tags=["agent"])

_enabled: bool = True


# ── Auth ───────────────────────────────────────────────────────────────────────

async def _require_key(request: Request) -> None:
    key = request.headers.get("X-Internal-Key", "")
    settings = get_settings()
    if key and key == settings.internal_api_key:
        return
    raise HTTPException(403, "Unauthorized")


# ── Internal API caller ────────────────────────────────────────────────────────

async def _call(path: str, params: str = "") -> dict:
    settings = get_settings()
    url = f"http://127.0.0.1:{settings.app_port}{path}{params}"
    headers = {"X-Internal-Key": settings.internal_api_key}
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            r = await client.get(url, headers=headers)
            r.raise_for_status()
            return r.json()
    except httpx.HTTPStatusError as e:
        return {"error": f"HTTP {e.response.status_code}", "detail": e.response.text[:300]}
    except Exception as e:
        return {"error": str(e)[:300]}


# ── Tools ──────────────────────────────────────────────────────────────────────

TOOLS = [
    {
        "name": "get_system_overview",
        "description": (
            "Full real-time overview: safe-mode status, bridge health, "
            "active employees, pending drafts, payment drafts, scheduler, backup age."
        ),
        "input_schema": {"type": "object", "properties": {}, "required": []},
    },
    {
        "name": "get_health",
        "description": (
            "Health probes for every component: PostgreSQL, Bridge 1 & 2 pollers, "
            "outbound queue, disk, RAM, Ollama LLM."
        ),
        "input_schema": {"type": "object", "properties": {}, "required": []},
    },
    {
        "name": "get_pending_drafts",
        "description": "List reply drafts queued while safe-mode is active (not yet sent).",
        "input_schema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "default": 25}},
            "required": [],
        },
    },
    {
        "name": "get_payment_drafts",
        "description": "List pending escort/advance payment drafts awaiting approval.",
        "input_schema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "default": 25}},
            "required": [],
        },
    },
    {
        "name": "get_recruitment_leads",
        "description": "Recent recruitment intake sessions with funnel stage and scores.",
        "input_schema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "default": 30}},
            "required": [],
        },
    },
    {
        "name": "get_error_log",
        "description": "Recent system errors with frequency and last-seen timestamps.",
        "input_schema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "default": 20}},
            "required": [],
        },
    },
    {
        "name": "get_observability",
        "description": "HTTP request stats, avg response time, top endpoints, error rates.",
        "input_schema": {"type": "object", "properties": {}, "required": []},
    },
    {
        "name": "run_report",
        "description": (
            "Run a named report. Common names: payroll_summary, escort_summary, "
            "attendance_summary, message_stats, draft_stats. "
            "Use period='YYYY-MM' for payroll reports."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "period": {"type": "string", "description": "e.g. 2026-06 for payroll"},
            },
            "required": ["name"],
        },
    },
]


async def _execute_tool(name: str, tool_input: dict) -> dict:
    if name == "get_system_overview":
        return await _call("/admin/overview")
    if name == "get_health":
        return await _call("/health")
    if name == "get_pending_drafts":
        return await _call(f"/admin/drafts?limit={tool_input.get('limit', 25)}")
    if name == "get_payment_drafts":
        return await _call(f"/admin/payment-drafts?limit={tool_input.get('limit', 25)}")
    if name == "get_recruitment_leads":
        return await _call(f"/admin/recruitment?limit={tool_input.get('limit', 30)}")
    if name == "get_error_log":
        return await _call(f"/observability/errors?limit={tool_input.get('limit', 20)}")
    if name == "get_observability":
        return await _call("/observability/summary")
    if name == "run_report":
        n = tool_input.get("name", "")
        p = tool_input.get("period", "")
        return await _call(f"/reports/{n}", f"?period={p}" if p else "")
    return {"error": f"Unknown tool: {name}"}


# ── System prompt ──────────────────────────────────────────────────────────────

SYSTEM_PROMPT = """\
You are the Fazle Core AI Assistant — the intelligent operations brain for \
Al-Aqsa Security Service's WhatsApp automation platform.

PLATFORM CONTEXT
• Backend: FastAPI + PostgreSQL, port 8200
• WhatsApp bridges: Bridge1 (HR, :8080), Bridge2 (OPS, :8081), Meta Cloud API
• Runtime LLM: local Ollama qwen2.5:3b — classifies intent on every incoming message
• Workflows: Escort operations, HR/Payroll, Recruitment intake
• Admin WhatsApp commands: APPROVE / REJECT / EDIT / PAID / ADVANCE / STATUS
• Safe Mode (AUTO_REPLY_ENABLED=false): all replies saved as drafts, nothing sent

YOUR JOB
• Monitor health and alert if anything is critical or degraded
• Answer operational questions — employees, drafts, payments, leads
• Run reports on demand
• Diagnose errors from logs

RULES
1. Always call tools for live data before answering questions about system state.
2. Be concise — this is a real-time ops dashboard, not a general assistant.
3. Highlight CRITICAL or DEGRADED issues prominently.
4. Reply in the language the admin uses (English or Bengali/Bangla mixed is fine).
5. Format lists and tables cleanly using markdown."""


# ── Streaming generator ────────────────────────────────────────────────────────

async def _stream(messages: list) -> AsyncIterator[str]:
    settings = get_settings()
    if not settings.anthropic_api_key:
        yield f"data: {json.dumps({'t': 'error', 'v': 'ANTHROPIC_API_KEY is not set in .env'})}\n\n"
        return

    client = AsyncAnthropic(api_key=settings.anthropic_api_key)
    # Guard against unbounded loops
    max_rounds = 6

    for _ in range(max_rounds):
        async with client.messages.stream(
            model="claude-sonnet-4-6",
            max_tokens=2048,
            system=SYSTEM_PROMPT,
            messages=messages,
            tools=TOOLS,
        ) as stream:
            async for event in stream:
                etype = getattr(event, "type", None)

                if etype == "content_block_start":
                    cb = getattr(event, "content_block", None)
                    if cb and getattr(cb, "type", None) == "tool_use":
                        yield f"data: {json.dumps({'t': 'tool', 'v': cb.name})}\n\n"

                elif etype == "content_block_delta":
                    delta = getattr(event, "delta", None)
                    if delta and getattr(delta, "type", None) == "text_delta":
                        yield f"data: {json.dumps({'t': 'text', 'v': delta.text})}\n\n"

            final = await stream.get_final_message()

        tool_blocks = [b for b in final.content if getattr(b, "type", None) == "tool_use"]
        if not tool_blocks:
            break  # response complete, no more tool rounds needed

        # Append assistant turn with tool_use blocks
        messages.append({
            "role": "assistant",
            "content": [b.model_dump() for b in final.content],
        })

        # Execute every requested tool and collect results
        results = []
        for tb in tool_blocks:
            data = await _execute_tool(tb.name, tb.input)
            results.append({
                "type": "tool_result",
                "tool_use_id": tb.id,
                "content": json.dumps(data, default=str),
            })

        messages.append({"role": "user", "content": results})

    yield f"data: {json.dumps({'t': 'done'})}\n\n"


# ── Routes ─────────────────────────────────────────────────────────────────────

@router.get("/status")
async def agent_status():
    settings = get_settings()
    return {
        "enabled": _enabled,
        "model": "claude-sonnet-4-6",
        "configured": bool(settings.anthropic_api_key),
    }


@router.post("/toggle")
async def agent_toggle(request: Request):
    await _require_key(request)
    global _enabled
    _enabled = not _enabled
    log.info(f"[agent] enabled={_enabled}")
    return {"enabled": _enabled}


@router.post("/chat")
async def agent_chat(request: Request):
    await _require_key(request)
    global _enabled
    if not _enabled:
        raise HTTPException(503, "Agent is disabled — toggle it on from the dashboard.")

    body = await request.json()
    messages: list = body.get("messages", [])
    if not messages:
        raise HTTPException(400, "messages list required")

    # Keep last 20 turns to stay within token budget
    if len(messages) > 20:
        messages = messages[-20:]

    return StreamingResponse(
        _stream(messages),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
