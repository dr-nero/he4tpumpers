"""Vonage SMS and WhatsApp: ask the homeowner for a missing photo or answer.

Off by default (VONAGE_SMS_ENABLED=false): the app shows the drafted message and logs
it. WhatsApp uses the Vonage Messages API, optionally against its sandbox.
"""

from __future__ import annotations

import logging
import re

import httpx

from app.config import Settings

log = logging.getLogger(__name__)


class HomeownerMessenger:
    def __init__(self, settings: Settings):
        self.s = settings

    @property
    def live(self) -> bool:
        return bool(self.s.vonage_sms_enabled and self.s.vonage_api_key and self.s.vonage_api_secret)

    def send(self, to: str, text: str) -> dict:
        if not self.live:
            log.info("SMS draft (not sent) to %s: %s", to, text)
            return {"sent": False, "draft": text, "reason": "VONAGE_SMS_ENABLED is false or keys missing"}
        if self.s.vonage_channel == "whatsapp":
            whatsapp = self._send_whatsapp(to, text)
            if whatsapp["sent"]:
                return {"sent": True, "channel": "whatsapp", "message_uuid": whatsapp["message_uuid"],
                        "draft": text, "whatsapp": whatsapp}

            sms = self._send_sms(to, text)
            sms_result = {"sent": sms["sent"]}
            if "status" in sms:
                sms_result["status"] = sms["status"]
            if "reason" in sms:
                sms_result["reason"] = sms["reason"]
            fallback = "succeeded" if sms["sent"] else "failed"
            fallback_detail = sms.get("status", sms.get("reason", "unknown error"))
            return {
                "sent": sms["sent"],
                "channel": "sms",
                "draft": text,
                "reason": f"WhatsApp failed: {whatsapp['reason']}; SMS fallback {fallback}: {fallback_detail}",
                "whatsapp": whatsapp,
                "sms": sms_result,
            }

        sms = self._send_sms(to, text)
        if not sms["sent"] and "reason" in sms:
            return {"sent": False, "draft": text, "reason": sms["reason"]}
        return {"sent": sms["sent"], "status": sms["status"], "draft": text}

    def _send_whatsapp(self, to: str, text: str) -> dict:
        try:
            if self.s.vonage_messages_sandbox:
                resp = httpx.post(
                    "https://messages-sandbox.nexmo.com/v1/messages",
                    auth=(self.s.vonage_api_key, self.s.vonage_api_secret),
                    json={
                        "from": self.s.vonage_whatsapp_from,
                        "to": self._whatsapp_number(to),
                        "message_type": "text",
                        "text": text,
                        "channel": "whatsapp",
                    },
                    timeout=20,
                )
                if resp.status_code != 202:
                    detail = resp.text.strip()
                    reason = f"WhatsApp API returned HTTP {resp.status_code}"
                    return {"sent": False, "reason": f"{reason}: {detail}" if detail else reason}
                message_uuid = resp.json().get("message_uuid")
                if not message_uuid:
                    return {"sent": False, "reason": "WhatsApp API response missing message_uuid"}
                return {"sent": True, "message_uuid": message_uuid}

            from vonage import Auth, Vonage
            from vonage_http_client import HttpClientOptions
            from vonage_messages import WhatsappText

            options = HttpClientOptions(api_host="api.nexmo.com")
            client = Vonage(
                Auth(api_key=self.s.vonage_api_key, api_secret=self.s.vonage_api_secret),
                http_client_options=options,
            )
            resp = client.messages.send(WhatsappText(
                to=self._whatsapp_number(to),
                from_=self._whatsapp_number(self.s.vonage_whatsapp_from),
                text=text,
            ))
            return {"sent": True, "message_uuid": resp.message_uuid}
        except Exception as e:
            reason = str(e) or type(e).__name__
            log.warning("WhatsApp send failed; falling back to SMS: %s", reason)
            return {"sent": False, "reason": reason}

    @staticmethod
    def _whatsapp_number(number: str) -> str:
        value = number.strip()
        if not re.fullmatch(r"\+?[0-9\s().-]+", value):
            raise ValueError("WhatsApp numbers must contain only digits and phone formatting")
        return re.sub(r"\D", "", value)

    def _send_sms(self, to: str, text: str) -> dict:
        try:
            from vonage import Auth, Vonage
            from vonage_sms import SmsMessage

            client = Vonage(Auth(api_key=self.s.vonage_api_key, api_secret=self.s.vonage_api_secret))
            resp = client.sms.send(SmsMessage(to=to, from_=self.s.vonage_from, text=text))
            msg = resp.messages[0]
            return {"sent": msg.status == "0", "status": msg.status}
        except Exception as e:
            reason = str(e) or type(e).__name__
            return {"sent": False, "reason": reason}


def draft_request(missing_titles: list[str], homeowner: str = "") -> str:
    hello = f"Hello {homeowner}," if homeowner else "Hello,"
    items = "; ".join(missing_titles[:4])
    return (f"{hello} thanks for today's visit. To finish your offer we still need: {items}. "
            "Could you reply with a photo or a short answer? Thank you!")
