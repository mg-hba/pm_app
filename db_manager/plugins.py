"""
Modular Extensible Hook / Plugin Dispatcher for PM Events.
Allows internal plugins or external webhook integrations to react to domain events
such as `asset.created`, `em.created`, `em.resolved`, `work_order.created`,
`inventory.low_stock`, `leave_swap.created`, and `import.applied`.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Callable

HookFn = Callable[[str, dict[str, Any]], None]
_HOOKS: dict[str, list[HookFn]] = defaultdict(list)


def register_hook(event_name: str, callback: HookFn) -> None:
    if callback not in _HOOKS[event_name]:
        _HOOKS[event_name].append(callback)


def list_registered_events() -> list[str]:
    return [
        "*",
        "asset.created",
        "asset.updated",
        "asset.deleted",
        "em.created",
        "em.resolved",
        "work_order.created",
        "work_order.completed",
        "work_report.created",
        "inventory.adjusted",
        "leave_swap.created",
        "import.applied",
    ]


def emit_event(event_name: str, payload: dict[str, Any]) -> None:
    from .forensic_logger import log_event

    for key in (event_name, "*"):
        for cb in list(_HOOKS.get(key, [])):
            try:
                cb(event_name, payload)
            except Exception as exc:  # noqa: BLE001
                log_event("WARNING", "plugins", f"Hook error on {event_name}: {exc}", exc=exc)

    try:
        from .integrations_repo import IntegrationsRepository

        IntegrationsRepository.dispatch_webhook_event(event_name, payload)
    except Exception as exc:  # noqa: BLE001
        log_event("WARNING", "webhooks", f"Webhook dispatch scheduling failed for {event_name}: {exc}", exc=exc)
