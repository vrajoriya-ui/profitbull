"""
audit_logger.py — Structured Cloud Run JSON Audit Logger & Alert Payload Builder.

Outputs Cloud Logging-compatible structured JSON lines for every:
- Stage 1 session/market/quality gate rejection
- Stage 2 confluence score breakdown & Single-Best-Trade selection
- Stage 3 position sizing decision & atomic order placement
- Stage 4 exit phase transition (Stagnation Cut, Breakeven Lock, Momentum Trail, EOD)
- Stage 5 Firestore circuit breaker trigger (Cooldown, Daily Lock, Drawdown, Profit Ratchet)
- Outbound alert payloads formatted for WhatsApp Cloud API and Firebase Cloud Messaging (FCM)

Security Guarantees:
- Never logs credentials, tokens, MPINs, TOTP secrets, or full API keys.
- Outbound alert dispatch strictly allowlists official Meta Graph API and FCM endpoints.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Callable, Dict, List, Mapping, Optional, TextIO

ALLOWED_ALERT_HOSTS = frozenset({
    "graph.facebook.com",
    "fcm.googleapis.com",
})

REDACTED_KEYS = frozenset({
    "api_key",
    "apikey",
    "mpin",
    "pin",
    "password",
    "totp",
    "totp_secret",
    "jwt",
    "token",
    "access_token",
    "refresh_token",
    "feed_token",
    "authorization",
    "secret",
})


class AlertChannel(str, Enum):
    WHATSAPP = "WHATSAPP"
    FCM = "FCM"


@dataclass(frozen=True)
class AlertPayload:
    """Normalized notification payload convertible to WhatsApp Cloud API or FCM JSON."""

    channel: AlertChannel
    event_type: str
    title: str
    body: str
    severity: str
    uid: str
    session_date: str
    data: Dict[str, Any] = field(default_factory=dict)
    created_at_utc: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )

    def to_whatsapp_payload(self, recipient_e164: str) -> Dict[str, Any]:
        """Formats payload for Meta WhatsApp Business Cloud API v20.0."""
        clean_phone = "".join(ch for ch in recipient_e164 if ch.isdigit())
        return {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": clean_phone,
            "type": "text",
            "text": {
                "preview_url": False,
                "body": f"[{self.severity}] {self.title}\n{self.body}",
            },
        }

    def to_fcm_payload(self, device_token: str) -> Dict[str, Any]:
        """Formats payload for Firebase Cloud Messaging HTTP v1 API."""
        stringified_data = {
            "event_type": self.event_type,
            "severity": self.severity,
            "uid": self.uid,
            "session_date": self.session_date,
            "created_at_utc": self.created_at_utc,
        }
        for key, value in self.data.items():
            if key.lower() not in REDACTED_KEYS:
                stringified_data[str(key)] = (
                    json.dumps(value, default=str)
                    if isinstance(value, (dict, list))
                    else str(value)
                )

        return {
            "message": {
                "token": device_token,
                "notification": {
                    "title": self.title,
                    "body": self.body,
                },
                "data": stringified_data,
                "android": {
                    "priority": "HIGH",
                    "notification": {
                        "channel_id": "profitbull_scalping_alerts",
                        "sound": "default",
                    },
                },
            }
        }


def _sanitize_value(key: str, value: Any) -> Any:
    """Recursively redacts sensitive fields before writing to logs."""
    if key.lower() in REDACTED_KEYS:
        return "[REDACTED]"
    if isinstance(value, Mapping):
        return {str(k): _sanitize_value(str(k), v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_value("", item) for item in value]
    if isinstance(value, Enum):
        return value.value
    return value


class AuditLogger:
    """Structured JSON logger tailored for Google Cloud Run / Cloud Logging."""

    def __init__(
        self,
        service_name: str = "profitbull-scalping-module",
        stream: Optional[TextIO] = None,
        sink: Optional[Callable[[Dict[str, Any]], None]] = None,
        alert_sink: Optional[Callable[[AlertPayload], None]] = None,
    ) -> None:
        self._service_name = service_name
        self._stream = stream or sys.stdout
        self._sink = sink
        self._alert_sink = alert_sink
        self._records: List[Dict[str, Any]] = []
        self._alerts: List[AlertPayload] = []

        self._logger = logging.getLogger(service_name)
        self._logger.setLevel(logging.INFO)
        self._logger.propagate = False

    @property
    def records(self) -> List[Dict[str, Any]]:
        """In-memory copy of emitted audit records for deterministic inspection/testing."""
        return list(self._records)

    @property
    def alerts(self) -> List[AlertPayload]:
        """In-memory copy of emitted alert payloads."""
        return list(self._alerts)

    def emit(
        self,
        event: str,
        severity: str = "INFO",
        *,
        uid: str = "",
        session_date: str = "",
        stage: str = "",
        details: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Writes one atomic Cloud Logging-compatible JSON line."""
        sanitized_details = _sanitize_value("details", details or {})
        record: Dict[str, Any] = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "severity": severity.upper(),
            "service": self._service_name,
            "event": event,
            "stage": stage,
            "uid": uid,
            "session_date": session_date,
            "details": sanitized_details,
        }
        self._records.append(record)
        if self._sink is not None:
            self._sink(record)
        else:
            self._stream.write(json.dumps(record, default=str, separators=(",", ":")) + "\n")
            self._stream.flush()
        return record

    def log_gate_rejection(
        self,
        *,
        uid: str,
        session_date: str,
        segment: str,
        reason_code: str,
        message: str,
        metrics: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        return self.emit(
            "GATE_REJECTED",
            severity="INFO",
            uid=uid,
            session_date=session_date,
            stage="STAGE_1_SESSION_GATE",
            details={
                "segment": segment,
                "reason_code": reason_code,
                "message": message,
                "metrics": metrics or {},
            },
        )

    def log_score_breakdown(
        self,
        *,
        uid: str,
        session_date: str,
        symbol: str,
        side: str,
        total_score: int,
        qualified: bool,
        selected_as_best: bool,
        components: Dict[str, Any],
    ) -> Dict[str, Any]:
        return self.emit(
            "CONFLUENCE_SCORE_EVALUATED",
            severity="INFO",
            uid=uid,
            session_date=session_date,
            stage="STAGE_2_CONFLUENCE_SIGNAL",
            details={
                "symbol": symbol,
                "side": side,
                "total_score": total_score,
                "qualified": qualified,
                "selected_as_best": selected_as_best,
                "components": components,
            },
        )

    def log_trade_entry(
        self,
        *,
        uid: str,
        session_date: str,
        symbol: str,
        side: str,
        entry_price: float,
        initial_sl: float,
        sl_points: float,
        lots: int,
        quantity: int,
        risk_amount_inr: float,
        entry_order_id: str,
        sl_order_id: str,
        score: int,
    ) -> Dict[str, Any]:
        record = self.emit(
            "TRADE_ENTERED_ATOMIC",
            severity="NOTICE",
            uid=uid,
            session_date=session_date,
            stage="STAGE_3_RISK_SIZED_ENTRY",
            details={
                "symbol": symbol,
                "side": side,
                "entry_price": round(entry_price, 2),
                "initial_sl": round(initial_sl, 2),
                "sl_points": round(sl_points, 2),
                "lots": lots,
                "quantity": quantity,
                "risk_amount_inr": round(risk_amount_inr, 2),
                "entry_order_id": entry_order_id,
                "sl_order_id": sl_order_id,
                "score": score,
            },
        )
        self._publish_dual_alerts(
            event_type="TRADE_ENTERED",
            title=f"Scalp Entry: {side} {symbol} (Score {score}/100)",
            body=(
                f"Entry: {entry_price:.2f} | Hard SL: {initial_sl:.2f} "
                f"({sl_points:.2f} pts) | Lots: {lots} (Qty {quantity}) | "
                f"Risk: INR {risk_amount_inr:.2f}"
            ),
            severity="INFO",
            uid=uid,
            session_date=session_date,
            data=record["details"],
        )
        return record

    def log_phase_transition(
        self,
        *,
        uid: str,
        session_date: str,
        symbol: str,
        from_phase: str,
        to_phase: str,
        current_price: float,
        current_r: float,
        old_sl: float,
        new_sl: float,
        action: str,
        reason: str,
    ) -> Dict[str, Any]:
        record = self.emit(
            "EXIT_PHASE_TRANSITION",
            severity="NOTICE",
            uid=uid,
            session_date=session_date,
            stage="STAGE_4_EXIT_STATE_MACHINE",
            details={
                "symbol": symbol,
                "from_phase": from_phase,
                "to_phase": to_phase,
                "current_price": round(current_price, 2),
                "current_r": round(current_r, 3),
                "old_sl": round(old_sl, 2),
                "new_sl": round(new_sl, 2),
                "action": action,
                "reason": reason,
            },
        )
        self._publish_dual_alerts(
            event_type="EXIT_PHASE_TRANSITION",
            title=f"Exit Update: {symbol} ({from_phase} -> {to_phase})",
            body=(
                f"Action: {action} | LTP: {current_price:.2f} ({current_r:.2f}R) | "
                f"SL: {old_sl:.2f} -> {new_sl:.2f} | {reason}"
            ),
            severity="INFO",
            uid=uid,
            session_date=session_date,
            data=record["details"],
        )
        return record

    def log_circuit_breaker(
        self,
        *,
        uid: str,
        session_date: str,
        breaker_code: str,
        message: str,
        state_snapshot: Dict[str, Any],
    ) -> Dict[str, Any]:
        record = self.emit(
            "CIRCUIT_BREAKER_TRIGGERED",
            severity="WARNING",
            uid=uid,
            session_date=session_date,
            stage="STAGE_5_CIRCUIT_BREAKER",
            details={
                "breaker_code": breaker_code,
                "message": message,
                "state": state_snapshot,
            },
        )
        self._publish_dual_alerts(
            event_type="CIRCUIT_BREAKER",
            title=f"Circuit Breaker Triggered: {breaker_code}",
            body=message,
            severity="WARNING",
            uid=uid,
            session_date=session_date,
            data=record["details"],
        )
        return record

    def log_error(
        self,
        *,
        uid: str,
        session_date: str,
        stage: str,
        error_code: str,
        message: str,
        details: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        return self.emit(
            error_code,
            severity="ERROR",
            uid=uid,
            session_date=session_date,
            stage=stage,
            details={"message": message, **(details or {})},
        )

    def _publish_dual_alerts(
        self,
        *,
        event_type: str,
        title: str,
        body: str,
        severity: str,
        uid: str,
        session_date: str,
        data: Dict[str, Any],
    ) -> None:
        for channel in (AlertChannel.WHATSAPP, AlertChannel.FCM):
            alert = AlertPayload(
                channel=channel,
                event_type=event_type,
                title=title,
                body=body,
                severity=severity,
                uid=uid,
                session_date=session_date,
                data=data,
            )
            self._alerts.append(alert)
            if self._alert_sink is not None:
                self._alert_sink(alert)

    def dispatch_whatsapp(
        self,
        alert: AlertPayload,
        recipient_e164: str,
        *,
        timeout_sec: float = 4.0,
    ) -> bool:
        """
        Optionally dispatches a WhatsApp alert via Meta Cloud API using
        WHATSAPP_API_TOKEN and WHATSAPP_PHONE_NUMBER_ID environment variables.
        """
        token = os.environ.get("WHATSAPP_API_TOKEN", "").strip()
        phone_number_id = os.environ.get("WHATSAPP_PHONE_NUMBER_ID", "").strip()
        if not token or not phone_number_id or not phone_number_id.isdigit():
            return False

        url = f"https://graph.facebook.com/v20.0/{phone_number_id}/messages"
        return self._post_json_allowlisted(
            url=url,
            bearer_token=token,
            body=alert.to_whatsapp_payload(recipient_e164),
            timeout_sec=timeout_sec,
        )

    def dispatch_fcm(
        self,
        alert: AlertPayload,
        device_token: str,
        oauth_access_token: str,
        *,
        project_id: Optional[str] = None,
        timeout_sec: float = 4.0,
    ) -> bool:
        """Optionally dispatches an FCM HTTP v1 notification to an allowlisted Google host."""
        resolved_project = (project_id or os.environ.get("FCM_PROJECT_ID", "")).strip()
        if not resolved_project or not device_token or not oauth_access_token:
            return False
        if not all(ch.isalnum() or ch == "-" for ch in resolved_project):
            return False

        url = f"https://fcm.googleapis.com/v1/projects/{resolved_project}/messages:send"
        return self._post_json_allowlisted(
            url=url,
            bearer_token=oauth_access_token,
            body=alert.to_fcm_payload(device_token),
            timeout_sec=timeout_sec,
        )

    def _post_json_allowlisted(
        self,
        *,
        url: str,
        bearer_token: str,
        body: Dict[str, Any],
        timeout_sec: float,
    ) -> bool:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme != "https" or parsed.hostname not in ALLOWED_ALERT_HOSTS:
            raise ValueError(f"Blocked non-allowlisted alert destination host: {parsed.hostname}")

        encoded = json.dumps(body, default=str).encode("utf-8")
        req = urllib.request.Request(
            url=url,
            data=encoded,
            method="POST",
            headers={
                "Authorization": f"Bearer {bearer_token}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                return 200 <= resp.status < 300
        except urllib.error.URLError:
            return False

    @staticmethod
    def serialize_alert(alert: AlertPayload) -> Dict[str, Any]:
        return asdict(alert)
