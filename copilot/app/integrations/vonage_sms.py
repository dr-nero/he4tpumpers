"""Vonage SMS: ask the homeowner for a missing photo or answer.

Off by default (VONAGE_SMS_ENABLED=false): the app shows the drafted message and logs
it. Vonage trial accounts can only text numbers verified in the dashboard.
"""

from __future__ import annotations

import logging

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
        try:
            from vonage import Auth, Vonage
            from vonage_sms import SmsMessage

            client = Vonage(Auth(api_key=self.s.vonage_api_key, api_secret=self.s.vonage_api_secret))
            resp = client.sms.send(SmsMessage(to=to, from_=self.s.vonage_from, text=text))
            msg = resp.messages[0]
        except Exception as e:
            reason = str(e) or type(e).__name__
            return {"sent": False, "draft": text, "reason": reason}
        return {"sent": msg.status == "0", "status": msg.status, "draft": text}


def draft_request(missing_titles: list[str], homeowner: str = "") -> str:
    hello = f"Hello {homeowner}," if homeowner else "Hello,"
    items = "; ".join(missing_titles[:4])
    return (f"{hello} thanks for today's visit. To finish your offer we still need: {items}. "
            "Could you reply with a photo or a short answer? Thank you!")
