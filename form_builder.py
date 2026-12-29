"""
form_builder.py
---------------
Central Form Template Builder for the Comprehensive PM System.
Every page/form in the application requests its standardized shell from this module:
  - Header: Form title, subtitle, Minimize ('_') button, Close ('×') button
  - Body: Populated dynamically by the requesting form module in `forms/`
  - Footer: Standardized Save ('ذخیره') and Cancel ('انصراف') actions
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Callable


@dataclass(frozen=True)
class HeaderControl:
    id: str
    symbol: str
    label: str
    action: str


@dataclass(frozen=True)
class FooterButton:
    id: str
    label: str
    english_label: str
    action: str
    variant: str = "secondary"


@dataclass
class FormEnvelope:
    form_id: str
    title: str
    subtitle: str
    header: dict[str, Any]
    body: dict[str, Any]
    footer: dict[str, Any]
    meta: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


FormProvider = Callable[[dict[str, Any]], dict[str, Any]]


class FormBuilder:
    """
    Standardized factory & registry for all PM system forms.
    New modules simply register a body provider and inherit the unified
    Header ('×', '_'), Body container, and Footer ('Save', 'Cancel').
    """

    _registry: dict[str, dict[str, Any]] = {}

    DEFAULT_HEADER_CONTROLS: list[HeaderControl] = [
        HeaderControl(id="minimize", symbol="_", label="کمینه‌سازی به نوار پایین", action="minimize"),
        HeaderControl(id="close", symbol="×", label="بستن پنجره", action="close"),
    ]

    DEFAULT_FOOTER_BUTTONS: list[FooterButton] = [
        FooterButton(id="save", label="ذخیره", english_label="Save", action="save", variant="primary"),
        FooterButton(id="cancel", label="انصراف", english_label="Cancel", action="cancel", variant="secondary"),
    ]

    @classmethod
    def register(
        cls,
        form_id: str,
        title: str,
        subtitle: str,
        provider: FormProvider,
        save_label: str = "ذخیره",
        cancel_label: str = "انصراف",
        supports_save: bool = True,
        default_size: str = "wide",
    ) -> None:
        cls._registry[form_id] = {
            "form_id": form_id,
            "title": title,
            "subtitle": subtitle,
            "provider": provider,
            "save_label": save_label,
            "cancel_label": cancel_label,
            "supports_save": supports_save,
            "default_size": default_size,
        }

    @classmethod
    def list_registered_forms(cls) -> list[dict[str, Any]]:
        return [
            {
                "form_id": spec["form_id"],
                "title": spec["title"],
                "subtitle": spec["subtitle"],
                "default_size": spec["default_size"],
            }
            for spec in cls._registry.values()
        ]

    @classmethod
    def build_form(cls, form_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """Construct the standardized Header + Dynamic Body + Footer envelope for a form."""
        if form_id not in cls._registry:
            raise KeyError(f"فرم '{form_id}' در form_builder ثبت نشده است.")

        spec = cls._registry[form_id]
        body_payload = spec["provider"](params or {})
        eff_title = str(body_payload.pop("dynamic_title", None) or spec["title"])
        eff_subtitle = str(body_payload.pop("dynamic_subtitle", None) or spec["subtitle"])

        footer_buttons = [
            asdict(
                FooterButton(
                    id="save",
                    label=spec["save_label"],
                    english_label="Save",
                    action="save",
                    variant="primary",
                )
            ),
            asdict(
                FooterButton(
                    id="cancel",
                    label=spec["cancel_label"],
                    english_label="Cancel",
                    action="cancel",
                    variant="secondary",
                )
            ),
        ]

        envelope = FormEnvelope(
            form_id=form_id,
            title=eff_title,
            subtitle=eff_subtitle,
            header={
                "title": eff_title,
                "subtitle": eff_subtitle,
                "controls": [asdict(c) for c in cls.DEFAULT_HEADER_CONTROLS],
            },
            body=body_payload,
            footer={
                "supports_save": spec["supports_save"],
                "buttons": footer_buttons,
                "extra_actions": body_payload.get("footer_actions", []),
            },
            meta={
                "default_size": spec["default_size"],
                "standard": "PM-FORM-STANDARD-V1",
            },
        )
        return envelope.to_dict()
