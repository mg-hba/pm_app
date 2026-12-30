"""
Pure-Python Jalali (Solar Hijri) Calendar & Tehran Timezone Utilities.
Zero external dependencies (compatible with Server PostgreSQL & Android Pydroid3/Termux offline).
Uses exact integer day-number arithmetic matching 33-year cycles with zero UTC drift.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Tuple

_G_DAYS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
_J_DAYS = (31, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 29)

TEHRAN_TZ = timezone(timedelta(hours=3, minutes=30))

JALALI_MONTHS_FA = (
    "فروردین",
    "اردیبهشت",
    "خرداد",
    "تیر",
    "مرداد",
    "شهریور",
    "مهر",
    "آبان",
    "آذر",
    "دی",
    "بهمن",
    "اسفند",
)

JALALI_MONTHS_EN = (
    "Farvardin",
    "Ordibehesht",
    "Khordad",
    "Tir",
    "Mordad",
    "Shahrivar",
    "Mehr",
    "Aban",
    "Azar",
    "Dey",
    "Bahman",
    "Esfand",
)


def is_gregorian_leap(gy: int) -> bool:
    return (gy % 4 == 0 and gy % 100 != 0) or (gy % 400 == 0)


def is_jalali_leap(jy: int) -> bool:
    """Exact 33-year cycle leap check for Solar Hijri calendar."""
    breaks = (1, 5, 9, 13, 17, 22, 26, 30)
    return ((jy % 33) in breaks) if jy >= 0 else False


def jalali_month_days(jy: int, jm: int) -> int:
    if jm <= 6:
        return 31
    if jm <= 11:
        return 30
    return 30 if is_jalali_leap(jy) else 29


def gregorian_to_jalali(gy: int, gm: int, gd: int) -> Tuple[int, int, int]:
    gy2 = gy - 1600
    gm2 = gm - 1
    gd2 = gd - 1
    g_day_no = 365 * gy2 + (gy2 + 3) // 4 - (gy2 + 99) // 100 + (gy2 + 399) // 400
    for i in range(gm2):
        g_day_no += _G_DAYS[i]
    if gm2 > 1 and is_gregorian_leap(gy):
        g_day_no += 1
    g_day_no += gd2

    j_day_no = g_day_no - 79
    j_np = j_day_no // 12053
    j_day_no %= 12053

    jy = 979 + 33 * j_np + 4 * (j_day_no // 1461)
    j_day_no %= 1461
    if j_day_no >= 366:
        jy += (j_day_no - 1) // 365
        j_day_no = (j_day_no - 1) % 365

    jm = 12
    jd = j_day_no + 1
    for i in range(11):
        if j_day_no >= _J_DAYS[i]:
            j_day_no -= _J_DAYS[i]
        else:
            jm = i + 1
            jd = j_day_no + 1
            break
    return jy, jm, jd


def jalali_to_gregorian(jy: int, jm: int, jd: int) -> Tuple[int, int, int]:
    jy2 = jy - 979
    jm2 = jm - 1
    jd2 = jd - 1

    j_day_no = 365 * jy2 + (jy2 // 33) * 8 + ((jy2 % 33) + 3) // 4
    for i in range(jm2):
        j_day_no += _J_DAYS[i]
    j_day_no += jd2

    g_day_no = j_day_no + 79
    gy = 1600 + 400 * (g_day_no // 146097)
    g_day_no %= 146097

    leap = True
    if g_day_no >= 36525:
        g_day_no -= 1
        gy += 100 * (g_day_no // 36524)
        g_day_no %= 36524
        if g_day_no >= 365:
            g_day_no += 1
        else:
            leap = False

    gy += 4 * (g_day_no // 1461)
    g_day_no %= 1461
    if g_day_no >= 366:
        leap = False
        g_day_no -= 1
        gy += g_day_no // 365
        g_day_no %= 365

    gm = 12
    gd = g_day_no + 1
    for i in range(11):
        dim = _G_DAYS[i] + (1 if i == 1 and leap else 0)
        if g_day_no >= dim:
            g_day_no -= dim
        else:
            gm = i + 1
            gd = g_day_no + 1
            break
    return gy, gm, gd


def iso_to_jalali_str(iso_str: str | None, with_time: bool = False) -> str:
    """Convert 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM:SS' to Jalali 'YYYY/MM/DD' (+ optional HH:MM)."""
    raw = str(iso_str or "").strip()
    if not raw:
        return ""
    try:
        date_part = raw[:10]
        parts = date_part.split("-")
        if len(parts) != 3:
            return raw
        gy, gm, gd = int(parts[0]), int(parts[1]), int(parts[2])
        if gy < 1700:
            # Already Jalali-like
            return raw.replace("-", "/")
        jy, jm, jd = gregorian_to_jalali(gy, gm, gd)
        base = f"{jy:04d}/{jm:02d}/{jd:02d}"
        if with_time and len(raw) >= 16:
            time_part = raw[11:16]
            return f"{base} {time_part}"
        return base
    except Exception:
        return raw


def jalali_to_iso_date(j_str: str | None) -> str:
    """Convert '1405/10/07' or '1405-10-07' to Gregorian ISO 'YYYY-MM-DD' (pass-through if already Gregorian)."""
    raw = str(j_str or "").strip()
    if not raw:
        return ""
    norm = raw[:10].replace("/", "-")
    parts = norm.split("-")
    if len(parts) != 3:
        return raw
    try:
        y, m, d = int(parts[0]), int(parts[1]), int(parts[2])
        if y >= 1700:
            return f"{y:04d}-{m:02d}-{d:02d}"
        gy, gm, gd = jalali_to_gregorian(y, m, d)
        return f"{gy:04d}-{gm:02d}-{gd:02d}"
    except Exception:
        return raw


def normalize_to_iso_date(raw_date: str | None) -> str:
    """Accept either Jalali (14xx/mm/dd) or Gregorian (20xx-mm-dd) and return canonical YYYY-MM-DD."""
    return jalali_to_iso_date(raw_date)


def current_tehran_date() -> date:
    return datetime.now(TEHRAN_TZ).date()


def current_jalali_ym() -> Tuple[int, int]:
    d = current_tehran_date()
    jy, jm, _ = gregorian_to_jalali(d.year, d.month, d.day)
    return jy, jm


def today_jalali_ymd() -> Tuple[int, int, int]:
    """Return current (jy, jm, jd) in Tehran timezone."""
    d = current_tehran_date()
    return gregorian_to_jalali(d.year, d.month, d.day)


def jalali_month_bounds(jy: int, jm: int) -> Tuple[str, str]:
    """Return canonical Gregorian ISO (start_date, end_date) for a given Jalali year & month."""
    days = jalali_month_days(jy, jm)
    sy, sm, sd = jalali_to_gregorian(jy, jm, 1)
    ey, em, ed = jalali_to_gregorian(jy, jm, days)
    return f"{sy:04d}-{sm:02d}-{sd:02d}", f"{ey:04d}-{em:02d}-{ed:02d}"
