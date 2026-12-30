"""
Cross-database SQL compatibility layer supporting both PostgreSQL (via pure-Python pg_wire)
and SQLite (Android offline fallback / local mode) behind a unified connection & cursor interface.
"""

from __future__ import annotations

import re
import sqlite3
from typing import Any, Iterable, Sequence

from .pg_wire import PgCursor, PgError, PgIntegrityError, PgRow, PgWireConnection

DbIntegrityError = (sqlite3.IntegrityError, PgIntegrityError)
DbError = (sqlite3.Error, PgError)

_TABLES_WITHOUT_ID = {"user_sessions", "system_settings"}


def _replace_qmarks_with_pg_params(sql: str) -> str:
    """Replace SQLite `?` placeholders with `$1, $2, ...` outside single-quoted string literals."""
    out: list[str] = []
    idx = 0
    param_num = 0
    in_str = False
    n = len(sql)
    while idx < n:
        ch = sql[idx]
        if ch == "'":
            out.append(ch)
            if in_str and idx + 1 < n and sql[idx + 1] == "'":
                out.append("'")
                idx += 2
                continue
            in_str = not in_str
            idx += 1
            continue
        if ch == "?" and not in_str:
            param_num += 1
            out.append(f"${param_num}")
            idx += 1
            continue
        out.append(ch)
        idx += 1
    return "".join(out)


def _rewrite_two_arg_max(sql: str) -> str:
    """Convert SQLite 2-arg scalar `MAX(0, ...)` to PostgreSQL `GREATEST(0, ...)`."""
    return re.sub(r"\bMAX\s*\(\s*0\s*,", "GREATEST(0,", sql, flags=re.IGNORECASE)


def translate_sqlite_to_pg(sql: str) -> str:
    """Translate SQLite-flavored DML queries into PostgreSQL-compatible SQL."""
    s = sql.strip()
    if not s:
        return s

    # Replace datetime('now') -> formatted UTC string matching SQLite
    s = re.sub(
        r"datetime\s*\(\s*'now'\s*\)",
        "to_char(timezone('UTC', now()), 'YYYY-MM-DD HH24:MI:SS')",
        s,
        flags=re.IGNORECASE,
    )

    # Convert 2-arg MAX(0, ...) -> GREATEST(0, ...)
    s = _rewrite_two_arg_max(s)

    # Handle INSERT OR IGNORE -> INSERT ... ON CONFLICT DO NOTHING
    is_insert_ignore = bool(re.match(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\b", s, flags=re.IGNORECASE))
    if is_insert_ignore:
        s = re.sub(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\b", "INSERT INTO", s, flags=re.IGNORECASE)
        if not re.search(r"\bON\s+CONFLICT\b", s, flags=re.IGNORECASE):
            s = s.rstrip(";") + " ON CONFLICT DO NOTHING"

    # Handle INSERT OR REPLACE INTO shift_rotation_entries
    if re.match(r"^\s*INSERT\s+OR\s+REPLACE\s+INTO\s+shift_rotation_entries\b", s, flags=re.IGNORECASE):
        s = re.sub(r"^\s*INSERT\s+OR\s+REPLACE\s+INTO\b", "INSERT INTO", s, flags=re.IGNORECASE)
        if not re.search(r"\bON\s+CONFLICT\b", s, flags=re.IGNORECASE):
            s = (
                s.rstrip(";")
                + " ON CONFLICT (shift_type_id, day_index, shift_code_id) DO UPDATE SET slot_key = EXCLUDED.slot_key"
            )

    # Replace `?` placeholders with `$N`
    s = _replace_qmarks_with_pg_params(s)

    # Append RETURNING id on INSERT INTO <table> when safe & needed for lastrowid
    m_ins = re.match(r"^\s*INSERT\s+INTO\s+\"?([a-zA-Z0-9_]+)\"?", s, flags=re.IGNORECASE)
    if m_ins:
        tbl = m_ins.group(1).lower()
        has_returning = bool(re.search(r"\bRETURNING\b", s, flags=re.IGNORECASE))
        has_do_nothing = bool(re.search(r"\bON\s+CONFLICT\b[\s\S]*\bDO\s+NOTHING\b", s, flags=re.IGNORECASE))
        if tbl not in _TABLES_WITHOUT_ID and not has_returning and not has_do_nothing:
            s = s.rstrip(";") + " RETURNING id"

    return s


class PgCompatCursor:
    """Wraps PgCursor so existing SQLite callers work seamlessly."""

    def __init__(self, conn: "PgCompatConnection") -> None:
        self._compat = conn
        self._cur: PgCursor = conn._raw.cursor()
        self.rowcount: int = -1
        self.lastrowid: int | None = None
        self.description: Any = None

    def execute(self, sql: str, params: Sequence[Any] = ()) -> "PgCompatCursor":
        stripped = sql.strip()
        upper = stripped.upper()
        if upper.startswith("PRAGMA "):
            self.rowcount = 0
            self.lastrowid = None
            return self
        pg_sql = translate_sqlite_to_pg(stripped)
        self._cur.execute(pg_sql, params)
        self.rowcount = self._cur.rowcount
        self.lastrowid = self._cur.lastrowid
        self.description = self._cur.description
        return self

    def executemany(self, sql: str, seq_of_params: Iterable[Sequence[Any]]) -> "PgCompatCursor":
        total = 0
        for params in seq_of_params:
            self.execute(sql, params)
            if self.rowcount and self.rowcount > 0:
                total += self.rowcount
        self.rowcount = total
        return self

    def fetchone(self) -> PgRow | None:
        return self._cur.fetchone()

    def fetchall(self) -> list[PgRow]:
        return self._cur.fetchall()

    def fetchmany(self, size: int = 1) -> list[PgRow]:
        return self._cur.fetchmany(size)

    def close(self) -> None:
        self._cur.close()


class PgCompatConnection:
    """Wraps PgWireConnection to expose a sqlite3.Connection-compatible API."""

    backend = "postgres"

    def __init__(self, raw: PgWireConnection) -> None:
        self._raw = raw
        self._in_tx = False

    def cursor(self) -> PgCompatCursor:
        return PgCompatCursor(self)

    def execute(self, sql: str, params: Sequence[Any] = ()) -> PgCompatCursor:
        cur = self.cursor()
        return cur.execute(sql, params)

    def executemany(self, sql: str, seq_of_params: Iterable[Sequence[Any]]) -> PgCompatCursor:
        cur = self.cursor()
        return cur.executemany(sql, seq_of_params)

    def begin(self) -> None:
        if not self._in_tx:
            self._raw.execute("BEGIN")
            self._in_tx = True

    def commit(self) -> None:
        if self._in_tx:
            self._raw.execute("COMMIT")
            self._in_tx = False

    def rollback(self) -> None:
        if self._in_tx:
            try:
                self._raw.execute("ROLLBACK")
            finally:
                self._in_tx = False

    def close(self) -> None:
        self._raw.close()


def get_backend_type(conn: Any) -> str:
    return getattr(conn, "backend", "sqlite")


def table_exists(conn: Any, table_name: str) -> bool:
    if get_backend_type(conn) == "postgres":
        row = conn._raw.execute(
            "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1 LIMIT 1",
            (table_name,),
        ).fetchone()
        return bool(row)
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?",
        (table_name,),
    ).fetchone()
    return bool(row)


def get_table_columns(conn: Any, table_name: str) -> list[str]:
    if get_backend_type(conn) == "postgres":
        rows = conn._raw.execute(
            """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1
            ORDER BY ordinal_position ASC
            """,
            (table_name,),
        ).fetchall()
        return [str(r["column_name"]) for r in rows]
    rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    return [str(r[1]) for r in rows]


def sync_pg_sequence(conn: Any, table_name: str) -> None:
    if get_backend_type(conn) != "postgres" or table_name in _TABLES_WITHOUT_ID:
        return
    sp = f"sp_seq_{table_name}"
    try:
        conn._raw.execute(f"SAVEPOINT {sp}")
        seq_row = conn._raw.execute(
            "SELECT pg_get_serial_sequence($1, 'id') AS seq_name",
            (table_name,),
        ).fetchone()
        if seq_row and seq_row.get("seq_name"):
            conn._raw.execute(
                f"""
                SELECT setval(
                    $1,
                    COALESCE((SELECT MAX(id) FROM "{table_name}"), 1),
                    COALESCE((SELECT MAX(id) FROM "{table_name}"), 0) > 0
                )
                """,
                (seq_row["seq_name"],),
            )
        conn._raw.execute(f"RELEASE SAVEPOINT {sp}")
    except Exception:
        try:
            conn._raw.execute(f"ROLLBACK TO SAVEPOINT {sp}")
            conn._raw.execute(f"RELEASE SAVEPOINT {sp}")
        except Exception:
            pass
