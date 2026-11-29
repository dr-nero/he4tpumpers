"""HTTP API for the copilot (FastAPI). The web UI in copilot/web uses only these routes."""

from __future__ import annotations

import asyncio
import hmac
import io
import json
import logging
import mimetypes
import re
import shlex
import subprocess
import tempfile
import time
import uuid
import wave
from pathlib import Path
from urllib.parse import quote, urlparse

import httpx
from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ValidationError

from .demo import create_demo_visit, demo_list
from .fields import catalog
from .integrations.vonage_sms import draft_request
from .store import new_visit

MAX_PHOTO = 15 * 1024 * 1024
MAX_AUDIO = 25 * 1024 * 1024
MAX_WEBHOOK_BODY = 64 * 1024
log = logging.getLogger("copilot.api")
EVALS = Path(__file__).resolve().parents[1] / "evals"
VONAGE_MEDIA_HOSTS = {"api.nexmo.com", "api-us.nexmo.com", "api-eu.nexmo.com", "api-ap.nexmo.com"}

RULE_QUERIES = {
    "asbestos": "asbestos roof sheets PV installation Germany rules TRGS 519",
    "meter_cabinet": "Zählerschrank erneuern Pflicht PV Wärmepumpe TAB requirements",
    "service_connection": "Hausanschluss Hauptsicherung 35A Wärmepumpe Wallbox Netzbetreiber",
    "main_fuse": "Hausanschluss Hauptsicherung 35A Wärmepumpe Wallbox Netzbetreiber",
    "neighbour": "TA Lärm Wärmepumpe Abstand Nachbar Grenzwerte nachts",
    "heritage": "Denkmalschutz Photovoltaik Genehmigung Wärmepumpe",
    "no_tank": "heat pump hot water storage tank required combi boiler replacement",
    "scaffolding": "PV installation without scaffolding alternatives aerial platform Germany",
}


class ModeIn(BaseModel):
    mode: str


class CreateVisitIn(BaseModel):
    title: str = "Site visit"


class TranscriptSegmentIn(BaseModel):
    speaker: str = ""
    text: str
    timeSeconds: float | None = None


class TranscriptIn(BaseModel):
    meetingName: str = ""
    segments: list[TranscriptSegmentIn]


class OverrideIn(BaseModel):
    value: str | list[str] | None = None
    note: str = ""
    resolveFlagIds: list[str] = []


class ResolveIn(BaseModel):
    note: str = ""
    reopen: bool = False


class HomeownerIn(BaseModel):
    name: str = ""
    phone: str = ""


class AskIn(BaseModel):
    phone: str = ""
    itemIds: list[str] = []
    text: str = ""


def parse_transcript(raw: bytes, name: str) -> list[dict]:
    text = raw.decode("utf-8", errors="replace")
    if name.lower().endswith(".json") or text.lstrip().startswith(("{", "[")):
        data = json.loads(text)
        segs = data.get("segments", []) if isinstance(data, dict) else data
        return [{"speaker": str(s.get("speaker", "")), "text": str(s.get("text", "")),
                 "timeSeconds": s.get("timeSeconds")} for s in segs if str(s.get("text", "")).strip()]
    segs = []
    for line in text.splitlines():
        m = re.match(r"^\s*(?:\[?[\d:.]+\]?\s*)?([^:]{1,40}):\s*(.+)$", line)
        if m:
            segs.append({"speaker": m.group(1).strip(), "text": m.group(2).strip(), "timeSeconds": None})
        elif line.strip():
            segs.append({"speaker": "", "text": line.strip(), "timeSeconds": None})
    return segs


def summary_text(res: dict, language: str = "en") -> str:
    s = res["summary"]
    highs = [f["title"] for f in res["flags"] if f["level"] == "high" and not f["resolved"]]
    if language == "de":
        parts = [f"{res['title']}. {s['filledCount']} Antworten ausgefüllt, "
                 f"{s['missingCount']} fehlen, {s['conflictCount']} Konflikte."]
        if highs:
            parts.append(f"{len(highs)} wichtige Risiken: " + "; ".join(highs[:3]) + ".")
        if s.get("pendingPhotos"):
            parts.append(f"{s['pendingPhotos']} Fotos warten auf Analyse.")
        parts.append("Bereit für das Angebot." if s["readyForQuote"] else "Noch nicht bereit für das Angebot.")
    else:
        parts = [f"{res['title']}. {s['filledCount']} answers filled, {s['missingCount']} missing, "
                 f"{s['conflictCount']} conflicts."]
        if highs:
            parts.append(f"{len(highs)} high cost risks: " + "; ".join(highs[:3]) + ".")
        if s.get("pendingPhotos"):
            parts.append(f"{s['pendingPhotos']} photos wait for analysis.")
        parts.append("Ready for the quote." if s["readyForQuote"] else "Not ready for the quote yet.")
    return " ".join(parts)


def voice_language(language: str) -> str:
    if language not in {"en", "de"}:
        raise HTTPException(400, "language must be en or de")
    return language


def normalize_phone(phone: str) -> str:
    return re.sub(r"\D", "", phone)


def inbound_sender(payload: dict) -> str:
    sender = payload.get("from", "")
    return str(sender.get("number", "")) if isinstance(sender, dict) else str(sender)


def inbound_image_url(payload: dict) -> str:
    image = payload.get("image")
    if isinstance(image, dict):
        return str(image.get("url", ""))
    media = payload.get("media")
    if isinstance(media, dict):
        return str(media.get("url", ""))
    return str(payload.get("media_url", ""))


async def download_vonage_media(url: str, settings) -> tuple[bytes, str]:
    parsed = urlparse(url)
    if (parsed.scheme != "https" or parsed.hostname not in VONAGE_MEDIA_HOSTS
            or parsed.port not in (None, 443) or parsed.username or parsed.password
            or not re.fullmatch(r"/v[13]/media/[A-Za-z0-9._-]+", parsed.path)):
        raise ValueError("untrusted Vonage media URL")
    async with httpx.AsyncClient(
        timeout=20,
        follow_redirects=False,
        auth=(settings.vonage_api_key, settings.vonage_api_secret),
    ) as client:
        async with client.stream("GET", url) as response:
            response.raise_for_status()
            mime = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            if mime not in {"image/jpeg", "image/png", "image/webp", "image/gif"}:
                raise ValueError("Vonage media is not an image")
            data = bytearray()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > MAX_PHOTO:
                    raise ValueError("Vonage image exceeds 15 MB")
    if not data:
        raise ValueError("Vonage image is empty")
    return bytes(data), mime


async def read_webhook_body(request: Request) -> bytes | None:
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_WEBHOOK_BODY:
            return None
    return bytes(data)


def whisper_transcribe(data: bytes, language: str, settings) -> str:
    with wave.open(io.BytesIO(data), "rb") as audio:
        params = audio.getparams()
        frame_rate = params.framerate
        duration = params.nframes / frame_rate
        if duration > 28:
            frames_per_chunk = frame_rate * 25
            chunks = []
            while frames := audio.readframes(frames_per_chunk):
                chunk = io.BytesIO()
                with wave.open(chunk, "wb") as chunk_audio:
                    chunk_audio.setparams(params)
                    chunk_audio.writeframes(frames)
                chunk_duration = len(frames) // (params.nchannels * params.sampwidth) / frame_rate
                chunks.append((chunk.getvalue(), chunk_duration))
        else:
            chunks = [(data, duration)]

    transcripts = []
    for chunk_data, chunk_duration in chunks:
        transcripts.append(_whisper_transcribe_chunk(
            chunk_data, chunk_duration, language, settings,
        ))
    transcript = " ".join(text for text in transcripts if text).strip()
    if not transcript:
        raise RuntimeError("Whisper returned an empty transcript")
    return transcript


def _whisper_transcribe_chunk(data: bytes, duration: float, language: str, settings) -> str:
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as audio_file:
            audio_file.write(data)
            temp_path = audio_file.name
        audio_context = min(1500, max(256, int(duration * 50) + 100))
        result = subprocess.run(
            [
                settings.whisper_bin,
                "-m", settings.whisper_model,
                "-t", str(settings.whisper_threads),
                "-ac", str(audio_context),
                *shlex.split(settings.whisper_extra_args),
                "-f", temp_path,
                "-l", language,
                "-nt",
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        lines = []
        for line in result.stdout.splitlines():
            cleaned = re.sub(r"^\s*\[?\d{2}:\d{2}:\d{2}(?:\.\d+)?\s*-->\s*"
                             r"\d{2}:\d{2}:\d{2}(?:\.\d+)?\]?\s*", "", line).strip()
            if cleaned:
                lines.append(cleaned)
        return " ".join(lines).strip()
    finally:
        if temp_path is not None:
            Path(temp_path).unlink(missing_ok=True)


def build_router(ctx) -> APIRouter:
    """ctx has: settings, copilot, store, events, research, voice, messenger."""
    r = APIRouter(prefix="/api")
    cop, store = ctx.copilot, ctx.store

    def get_visit(vid: str) -> dict:
        try:
            return store.get(vid)
        except KeyError:
            raise HTTPException(404, "visit not found") from None

    async def online_or_409(what: str) -> None:
        if await cop.resolve_mode() != "online":
            raise HTTPException(409, f"{what} needs the online mode")

    def authorize_vonage_webhook(request: Request) -> None:
        expected = ctx.settings.webhook_token
        provided = request.query_params.get("token", "")
        if not expected or not hmac.compare_digest(provided, expected):
            raise HTTPException(401, "invalid webhook token")

    def find_homeowner_visit(phone: str) -> dict | None:
        sender = normalize_phone(phone)
        if not sender:
            return None
        matching = []
        for item in store.list():
            visit = store.get(item["id"])
            if normalize_phone(visit.get("homeowner", {}).get("phone", "")) == sender:
                matching.append(visit)
        return max(matching, key=lambda visit: visit.get("createdAt", 0), default=None)

    async def process_vonage_inbound(payload: dict) -> None:
        sender = inbound_sender(payload)
        visit = find_homeowner_visit(sender)
        if visit is None:
            ctx.events.log("vonage_inbound", status=404, result="visit_not_found",
                           channel=payload.get("channel", ""), message_type=payload.get("message_type", ""))
            return

        message_type = payload.get("message_type", "")
        try:
            if message_type == "text":
                text = payload.get("text", "")
                if isinstance(text, dict):
                    text = text.get("body", "")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("empty inbound WhatsApp text")
                await cop.add_voice_note(
                    visit["id"], text, via="whatsapp-homeowner", speaker="Homeowner (WhatsApp)"
                )
                await cop.run(visit["id"])
            elif message_type == "image":
                image = payload.get("image") if isinstance(payload.get("image"), dict) else {}
                media_url = inbound_image_url(payload)
                data, mime = await download_vonage_media(media_url, ctx.settings)
                ext = (mimetypes.guess_extension(mime) or ".img").lstrip(".")
                filename = image.get("name") or f"whatsapp-{uuid.uuid4().hex[:8]}.{ext}"
                await cop.add_photo(visit["id"], filename, data, mime)
                await cop.run(visit["id"])
            else:
                raise ValueError("unsupported inbound WhatsApp message type")
        except Exception as e:
            log.error("Vonage inbound processing failed for visit %s (%s)",
                      visit["id"], type(e).__name__)
            ctx.events.log("vonage_inbound", path=visit["id"], status=500, result="processing_failed",
                           error_type=type(e).__name__, channel=payload.get("channel", ""),
                           message_type=message_type)
            return

        ctx.events.log("vonage_inbound", path=visit["id"], status=200, result="processed",
                       channel=payload.get("channel", ""), message_type=message_type)

    @r.get("/health")
    async def health():
        s = ctx.settings
        reachable, local_ok = await asyncio.gather(
            cop.check_online_reachable(force=True),
            cop.local_health(),
        )
        return {"ok": True, "mode": cop.effective_mode(), "requestedMode": cop.requested_mode,
                "onlineAvailable": cop.online_available(),
                "networkReachable": reachable,
                "fallbackActive": cop.fallback_active,
                "fallbackReason": cop.fallback_reason,
                "localModel": {"url": s.local_llm_url, "model": s.local_llm_model,
                               "reachable": local_ok},
                "demoVision": s.demo_vision,
                "partners": {"gemini": bool(s.gemini_api_key), "gradium": ctx.voice.enabled,
                             "tavily": ctx.research.enabled, "vonage": ctx.messenger.live,
                             "vonageDraftOnly": not ctx.messenger.live, "clickhouse": ctx.events.enabled}}

    @r.post("/mode")
    async def set_mode(body: ModeIn):
        try:
            cop.set_mode(body.mode)
        except ValueError:
            raise HTTPException(400, "mode must be online, offline or auto") from None
        mode = await cop.resolve_mode(force_probe=True) if cop.requested_mode == "auto" else cop.effective_mode()
        return {"mode": mode, "requestedMode": cop.requested_mode,
                "fallbackActive": cop.fallback_active, "fallbackReason": cop.fallback_reason}

    @r.post("/webhooks/vonage/inbound")
    async def vonage_inbound(request: Request, background_tasks: BackgroundTasks):
        authorize_vonage_webhook(request)
        raw = await read_webhook_body(request)
        if raw is None:
            ctx.events.log("vonage_inbound", status=413, result="payload_too_large")
            return {"accepted": False}
        try:
            payload = json.loads(raw)
        except (json.JSONDecodeError, UnicodeDecodeError):
            ctx.events.log("vonage_inbound", status=400, result="invalid_json")
            return {"accepted": False}
        if not isinstance(payload, dict) or payload.get("channel") not in (None, "whatsapp"):
            ctx.events.log("vonage_inbound", status=400, result="invalid_payload")
            return {"accepted": False}
        background_tasks.add_task(process_vonage_inbound, payload)
        return {"accepted": True}

    @r.post("/webhooks/vonage/status")
    async def vonage_status(request: Request):
        authorize_vonage_webhook(request)
        raw = await read_webhook_body(request)
        if raw is None:
            ctx.events.log("vonage_status", status=413, result="payload_too_large")
            return {"accepted": False}
        try:
            payload = json.loads(raw)
        except (json.JSONDecodeError, UnicodeDecodeError):
            ctx.events.log("vonage_status", status=400, result="invalid_json")
            return {"accepted": False}
        if not isinstance(payload, dict):
            ctx.events.log("vonage_status", status=400, result="invalid_payload")
            return {"accepted": False}
        ctx.events.log("vonage_status", status=200, result=str(payload.get("status", "unknown")),
                       message_uuid=str(payload.get("message_uuid", "")))
        return {"accepted": True}

    @r.get("/checklist")
    async def checklist():
        c = catalog()
        out = []
        for b in c.raw["blocks"]:
            out.append({"name": b["name"], "segments": [
                {"name": s["name"], "items": [{"id": i["id"], "type": i["type"], "title": i.get("title", ""),
                                               "required": bool(i.get("required")),
                                               "description": i.get("description") or ""}
                                              for i in s["items"]]} for s in b["segments"]]})
        return {"name": c.raw.get("name"), "blocks": out}

    @r.get("/demo")
    async def demos():
        return demo_list()

    @r.post("/demo/{fixture}")
    async def make_demo(fixture: str, photos: bool = True, run: bool = True):
        try:
            v = create_demo_visit(store, fixture, with_photos=photos)
        except KeyError:
            raise HTTPException(404, "unknown demo visit") from None
        return await cop.run(v["id"]) if run else cop.result(v)

    @r.get("/visits")
    async def visits():
        return store.list()

    @r.post("/visits")
    async def create_visit(request: Request):
        content_type = request.headers.get("content-type", "")
        if "application/json" in content_type:
            try:
                body = CreateVisitIn.model_validate(await request.json())
            except (ValueError, ValidationError):
                raise HTTPException(400, "visit body must be a JSON object with an optional title") from None
            visit = store.save(new_visit(body.title[:120]))
            return {"visitId": visit["id"]}

        if not content_type.startswith(("multipart/form-data", "application/x-www-form-urlencoded")):
            raise HTTPException(415, "visit must be JSON or form data")
        form = await request.form()
        title = str(form.get("title") or "Site visit")
        transcript = form.get("transcript")
        photos = form.getlist("photos")
        run_after_upload = str(form.get("run", "true")).lower() not in ("false", "0", "no")
        segs = []
        if transcript is not None:
            if not hasattr(transcript, "read"):
                raise HTTPException(400, "transcript must be an uploaded file")
            try:
                segs = parse_transcript(await transcript.read(), transcript.filename or "")
            except (ValueError, json.JSONDecodeError):
                raise HTTPException(400, "transcript must be JSON {segments:[...]} or 'Speaker: text' lines") from None
        v = store.save(new_visit(title[:120], segs))
        for f in photos or []:
            if not hasattr(f, "read"):
                raise HTTPException(400, "photos must be uploaded files")
            data = await f.read()
            if len(data) > MAX_PHOTO:
                raise HTTPException(413, f"{f.filename} is larger than 15 MB")
            await cop.add_photo(v["id"], f.filename or "photo.jpg", data, f.content_type or "image/jpeg")
        return await cop.run(v["id"]) if run_after_upload else cop.result(store.get(v["id"]))

    @r.post("/visits/{vid}/transcript")
    async def replace_transcript(vid: str, body: TranscriptIn):
        visit = get_visit(vid)
        visit["transcript"] = {
            "meetingName": body.meetingName,
            "segments": [segment.model_dump() for segment in body.segments],
        }
        visit["transcriptFacts"] = []
        visit["factsModel"] = None
        visit["factsMode"] = None
        store.save(visit)
        return await cop.run(vid, recheck_transcript=True)

    @r.get("/visits/{vid}")
    async def visit(vid: str):
        return cop.result(get_visit(vid))

    @r.get("/visits/{vid}/progress")
    async def visit_progress(vid: str):
        get_visit(vid)
        return cop.progress(vid)

    @r.get("/visits/{vid}/transcript")
    async def visit_transcript(vid: str):
        return {"segments": get_visit(vid)["transcript"]["segments"]}

    @r.delete("/visits/{vid}")
    async def delete_visit(vid: str):
        get_visit(vid)
        store.delete(vid)
        return {"deleted": vid}

    @r.post("/visits/{vid}/run")
    async def run(vid: str, recheck: bool = False):
        get_visit(vid)
        return await cop.run(vid, recheck_transcript=recheck)

    @r.post("/visits/{vid}/sync")
    async def sync(vid: str, recheck: bool = True):
        get_visit(vid)
        try:
            res = await cop.sync(vid, recheck_transcript=recheck)
        except RuntimeError as e:
            raise HTTPException(409, str(e)) from None
        v = store.get(vid)  # send SMS queued while offline
        sent = 0
        for m in v.get("messages", []):
            if m.get("status") == "queued" and m.get("to"):
                out = ctx.messenger.send(m["to"], m["text"])
                m.update(status="sent" if out.get("sent") else "draft", note=out.get("reason") or "", sentAt=time.time())
                sent += 1
        if sent:
            store.save(v)
            res = cop.result(v)
        return res

    @r.patch("/visits/{vid}/items/{item_id}")
    async def override(vid: str, item_id: str, body: OverrideIn):
        get_visit(vid)
        try:
            return cop.override(vid, item_id, body.value, body.note, body.resolveFlagIds)
        except KeyError:
            raise HTTPException(404, "item not editable") from None
        except ValueError as e:
            raise HTTPException(400, str(e)) from None

    @r.post("/visits/{vid}/flags/{flag_id}/resolve")
    async def resolve(vid: str, flag_id: str, body: ResolveIn):
        get_visit(vid)
        return cop.resolve_flag(vid, flag_id, body.note, body.reopen)

    @r.patch("/visits/{vid}/homeowner")
    async def homeowner(vid: str, body: HomeownerIn):
        v = get_visit(vid)
        v["homeowner"] = {"name": body.name[:80], "phone": body.phone[:30]}
        store.save(v)
        return v["homeowner"]

    @r.post("/visits/{vid}/photos")
    async def add_photos(vid: str, photos: list[UploadFile] = File(...)):
        get_visit(vid)
        for f in photos:
            data = await f.read()
            if len(data) > MAX_PHOTO:
                raise HTTPException(413, f"{f.filename} is larger than 15 MB")
            if not (f.content_type or "").startswith("image/"):
                raise HTTPException(415, f"{f.filename} is not an image")
            await cop.add_photo(vid, f.filename or "photo.jpg", data, f.content_type)
        return cop.result(store.get(vid))

    @r.get("/visits/{vid}/photos/{file}")
    async def photo(vid: str, file: str):
        p = store.photo_path(get_visit(vid), file)
        if p is None:
            raise HTTPException(404, "photo not found")
        return FileResponse(p, media_type=mimetypes.guess_type(p.name)[0] or "image/jpeg")

    @r.post("/visits/{vid}/voice-notes")
    @r.post("/visits/{vid}/voice-note")
    async def voice_note(vid: str, text: str = Form(""), language: str = Form("en"),
                         audio: UploadFile | None = File(None)):
        get_visit(vid)
        language = voice_language(language)
        via = "text"
        if audio is not None:
            data = await audio.read()
            safe_content_type = (audio.content_type or "").replace("\r", "").replace("\n", "")
            log.info("voice_note_audio_received content_type=%s size_bytes=%d",
                     safe_content_type, len(data))
            if len(data) > MAX_AUDIO:
                raise HTTPException(413, "audio larger than 25 MB")
            try:
                with wave.open(io.BytesIO(data), "rb") as wav:
                    is_pcm_16 = (
                        wav.getcomptype() == "NONE"
                        and wav.getsampwidth() == 2
                        and wav.getnframes() > 0
                    )
            except (wave.Error, EOFError, ValueError):
                is_pcm_16 = False
            if not (audio.filename or "").lower().endswith(".wav") or not is_pcm_16:
                raise HTTPException(400, "audio upload must be a PCM 16-bit WAV (.wav) file")
            stt_error = None
            mode = await cop.resolve_mode()
            if mode == "online" and ctx.voice.enabled:
                try:
                    text = ctx.voice.stt(data, "audio/wav", language=language)
                    via = "gradium-stt"
                    log.info("voice_note_stt_used engine=gradium language=%s", language)
                except Exception as e:  # noqa: BLE001
                    stt_error = e
                    log.warning("Gradium STT failed; trying local Whisper (%s)", type(e).__name__)
            if via != "gradium-stt":
                try:
                    text = whisper_transcribe(data, language, ctx.settings)
                    via = "whisper-stt"
                    log.info("voice_note_stt_used engine=whisper language=%s", language)
                except Exception as e:  # noqa: BLE001
                    reason = f"; Gradium: {stt_error}" if stt_error is not None else ""
                    raise HTTPException(502, f"speech-to-text failed{reason}; Whisper: {e}") from None
        try:
            note = await cop.add_voice_note(vid, text, via=via)
        except ValueError:
            raise HTTPException(400, "empty note") from None
        except RuntimeError as e:
            raise HTTPException(503, f"no text model available: {e}") from None
        return {"note": note, "result": cop.result(store.get(vid))}

    @r.get("/visits/{vid}/speak")
    @r.post("/visits/{vid}/speak")
    async def speak(vid: str, language: str = "en"):
        language = voice_language(language)
        res = cop.result(get_visit(vid))
        text = summary_text(res, language)
        if await cop.resolve_mode() == "online" and ctx.voice.enabled:
            try:
                return Response(ctx.voice.tts(text, language=language), media_type="audio/wav",
                                headers={"X-Summary": quote(text[:900])})
            except Exception:  # noqa: BLE001  fall back to the browser's own (offline) voice
                pass
        return {"text": text, "engine": "browser"}

    @r.post("/visits/{vid}/ask-homeowner")
    async def ask(vid: str, body: AskIn):
        v = get_visit(vid)
        res = cop.result(v)
        ids = body.itemIds or [i for f in res["flags"] if f["id"] == "missing_required" for i in f["relatedItemIds"]]
        titles = [res["items"][i]["title"] for i in ids if i in res["items"]]
        if "service_connection" in {f["id"] for f in res["flags"] if not f["resolved"]}:
            titles.insert(0, "a photo of the house connection box (HAK) with the main fuse")
        text = body.text or draft_request(titles, v.get("homeowner", {}).get("name", ""))
        phone = body.phone or v.get("homeowner", {}).get("phone", "")
        msg = {"at": time.time(), "to": phone, "text": text}
        if await cop.resolve_mode() != "online":
            msg.update(status="queued", note="offline: sent on next sync")
        elif not phone:
            msg.update(status="draft", note="no phone number")
        else:
            out = ctx.messenger.send(phone, text)
            msg.update(status="sent" if out.get("sent") else "draft", note=out.get("reason") or out.get("status", ""))
        v["messages"].append(msg)
        store.save(v)
        ctx.events.log("ask_homeowner", path=vid, status=200, result=msg["status"])
        return msg

    @r.get("/visits/{vid}/flags/{flag_id}/rules")
    async def rules_lookup(vid: str, flag_id: str):
        v = get_visit(vid)
        key = flag_id.split(":")[0]
        if key in v.get("ruleLookups", {}):
            return {"cached": True, "results": v["ruleLookups"][key]}
        await online_or_409("Rule lookup (Tavily)")
        if not ctx.research.enabled:
            raise HTTPException(409, "Tavily is not configured (TAVILY_API_KEY)")
        q = RULE_QUERIES.get(key)
        if not q:
            raise HTTPException(404, "no rule lookup for this flag")
        try:
            out = ctx.research.search(q, max_results=3)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, f"search failed: {e}") from None
        results = [{"title": x.get("title", ""), "url": x.get("url", ""), "snippet": x.get("content", "")[:400]}
                   for x in out.get("results", [])][:3]
        v.setdefault("ruleLookups", {})[key] = results
        store.save(v)
        return {"cached": False, "query": q, "answer": out.get("answer"), "results": results}

    @r.get("/evals")
    async def evals():
        out = []
        for p in sorted(EVALS.glob("report_*.json")):
            try:
                d = json.loads(p.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            out.append({"file": p.name, "label": d.get("label"), "createdAt": d.get("createdAt"),
                        "mean": d.get("mean"), "transcriptItemsCorrect": d.get("transcriptItemsCorrect"),
                        "readyForQuoteMatches": d.get("readyForQuoteMatches"), "visits": d.get("visits"),
                        "totalSeconds": d.get("totalSeconds")})
        return out

    @r.get("/events")
    async def events(request: Request):
        if not ctx.events.enabled:
            return {"enabled": False, "events": []}
        return {"enabled": True, "events": ctx.events.recent_events(30), "counts": ctx.events.event_counts(60)}

    return r
