"""
Pure-Python PostgreSQL v3 Wire Protocol Client (Zero External Dependencies).
Supports:
  - Unix Domain Sockets (Cloud SQL Auth Proxy: /app/cloudsql/<conn>/.s.PGSQL.5432)
  - TCP sockets (Dedicated PostgreSQL / Remote Cloud SQL / Termux Postgres)
  - Authentication: Trust, CleartextPassword, MD5Password, SASL SCRAM-SHA-256
  - Extended Query Protocol (Parse/Bind/Execute) with parameterized $1..$N queries
  - sqlite3.Row-compatible Row objects & cursor/connection interfaces
"""

from __future__ import annotations

import base64
import datetime as _dt
import hashlib
import hmac
import os
import re
import socket
import struct
from typing import Any, Iterable, Sequence


class PgError(Exception):
    """Base PostgreSQL wire or query exception."""

    def __init__(self, message: str, sqlstate: str = "", detail: str = "") -> None:
        super().__init__(message)
        self.sqlstate = sqlstate
        self.detail = detail


class PgIntegrityError(PgError):
    """Unique / Foreign Key / Check constraint violation."""


class PgRow:
    """Provides both dict-key access (row['col']) and positional access (row[0])."""

    __slots__ = ("_cols", "_vals", "_map")

    def __init__(self, cols: Sequence[str], vals: Sequence[Any]) -> None:
        self._cols = tuple(cols)
        self._vals = tuple(vals)
        self._map = {c: v for c, v in zip(self._cols, self._vals)}

    def __getitem__(self, key: str | int) -> Any:
        if isinstance(key, int):
            return self._vals[key]
        return self._map[key]

    def get(self, key: str, default: Any = None) -> Any:
        return self._map.get(key, default)

    def keys(self) -> tuple[str, ...]:
        return self._cols

    def values(self) -> tuple[Any, ...]:
        return self._vals

    def items(self) -> list[tuple[str, Any]]:
        return list(zip(self._cols, self._vals))

    def __iter__(self):
        return iter(self._cols)

    def __len__(self) -> int:
        return len(self._cols)

    def __contains__(self, key: object) -> bool:
        return key in self._map

    def __repr__(self) -> str:
        return f"PgRow({self._map!r})"


def _xor_bytes(a: bytes, b: bytes) -> bytes:
    return bytes(x ^ y for x, y in zip(a, b))


def _hi(password: bytes, salt: bytes, iterations: int) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password, salt, iterations)


def _decode_pg_value(raw: bytes | None, oid: int) -> Any:
    if raw is None:
        return None
    txt = raw.decode("utf-8", errors="replace")
    # 16: bool, 20/21/23: int8/int2/int4, 700/701/1700: float4/float8/numeric
    if oid == 16:
        return txt.lower() in ("t", "true", "1")
    if oid in (20, 21, 23):
        try:
            return int(txt)
        except ValueError:
            return txt
    if oid in (700, 701, 1700):
        try:
            return float(txt)
        except ValueError:
            return txt
    return txt


def _encode_pg_param(val: Any) -> bytes | None:
    if val is None:
        return None
    if isinstance(val, bool):
        return b"t" if val else b"f"
    if isinstance(val, (int, float)):
        return str(val).encode("utf-8")
    if isinstance(val, (_dt.datetime, _dt.date)):
        return val.isoformat(sep=" ")[:19].encode("utf-8") if isinstance(val, _dt.datetime) else val.isoformat().encode("utf-8")
    if isinstance(val, (bytes, bytearray)):
        return bytes(val)
    return str(val).encode("utf-8")


class PgCursor:
    def __init__(self, conn: "PgWireConnection") -> None:
        self._conn = conn
        self._rows: list[PgRow] = []
        self._idx = 0
        self.rowcount: int = -1
        self.lastrowid: int | None = None
        self.description: list[tuple[str, int]] | None = None

    def execute(self, sql: str, params: Sequence[Any] = ()) -> "PgCursor":
        cols, rows, rowcount, last_id = self._conn._exec_query(sql, params)
        self._rows = [PgRow(cols, r) for r in rows]
        self._idx = 0
        self.rowcount = rowcount
        self.lastrowid = last_id
        self.description = [(c, 25) for c in cols] if cols else None
        return self

    def executemany(self, sql: str, seq_of_params: Iterable[Sequence[Any]]) -> "PgCursor":
        total = 0
        for params in seq_of_params:
            self.execute(sql, params)
            if self.rowcount and self.rowcount > 0:
                total += self.rowcount
        self.rowcount = total
        return self

    def fetchone(self) -> PgRow | None:
        if self._idx >= len(self._rows):
            return None
        row = self._rows[self._idx]
        self._idx += 1
        return row

    def fetchall(self) -> list[PgRow]:
        out = self._rows[self._idx :]
        self._idx = len(self._rows)
        return out

    def fetchmany(self, size: int = 1) -> list[PgRow]:
        out = self._rows[self._idx : self._idx + size]
        self._idx += len(out)
        return out

    def close(self) -> None:
        self._rows = []


class PgWireConnection:
    """Minimal synchronous PostgreSQL v3 wire-protocol connection."""

    def __init__(
        self,
        host: str,
        user: str,
        password: str,
        database: str,
        port: int = 5432,
        timeout: float = 15.0,
    ) -> None:
        self.host = host
        self.user = user
        self.password = password
        self.database = database
        self.port = port
        self.timeout = timeout
        self._sock: socket.socket | None = None
        self._buf = bytearray()
        self._closed = False
        self._connect()

    def _connect(self) -> None:
        if self.host.startswith("/"):
            sock_path = self.host if ".s.PGSQL." in self.host else os.path.join(self.host, f".s.PGSQL.{self.port}")
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            sock.settimeout(self.timeout)
            sock.connect(sock_path)
        else:
            sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        self._sock = sock
        self._startup()

    def _recv_exact(self, n: int) -> bytes:
        assert self._sock is not None
        while len(self._buf) < n:
            chunk = self._sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise PgError("اتصال به سرور PostgreSQL به‌طور غیرمنتظره قطع شد.")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _read_msg(self) -> tuple[str, bytes]:
        hdr = self._recv_exact(5)
        mtype = chr(hdr[0])
        mlen = struct.unpack("!I", hdr[1:5])[0]
        payload = self._recv_exact(mlen - 4) if mlen > 4 else b""
        return mtype, payload

    def _send_msg(self, mtype: str, payload: bytes) -> None:
        assert self._sock is not None
        pkt = mtype.encode("ascii") + struct.pack("!I", len(payload) + 4) + payload
        self._sock.sendall(pkt)

    @staticmethod
    def _parse_error_fields(payload: bytes) -> tuple[str, str, str]:
        fields: dict[str, str] = {}
        i = 0
        while i < len(payload):
            code = chr(payload[i])
            if code == "\x00":
                break
            i += 1
            end = payload.find(b"\x00", i)
            if end == -1:
                break
            fields[code] = payload[i:end].decode("utf-8", errors="replace")
            i = end + 1
        return fields.get("M", "PostgreSQL error"), fields.get("C", ""), fields.get("D", "")

    def _raise_if_error(self, payload: bytes) -> None:
        msg, code, detail = self._parse_error_fields(payload)
        if code.startswith("23"):  # Integrity constraint violations (23505 unique, 23503 FK, 23502 not null)
            raise PgIntegrityError(f"{msg}" + (f" ({detail})" if detail else ""), sqlstate=code, detail=detail)
        raise PgError(f"{msg}" + (f" ({detail})" if detail else ""), sqlstate=code, detail=detail)

    def _startup(self) -> None:
        assert self._sock is not None
        kv = (
            b"user\x00"
            + self.user.encode("utf-8")
            + b"\x00database\x00"
            + self.database.encode("utf-8")
            + b"\x00client_encoding\x00UTF8\x00\x00"
        )
        pkt = struct.pack("!II", len(kv) + 8, 196608) + kv
        self._sock.sendall(pkt)

        while True:
            mtype, payload = self._read_msg()
            if mtype == "R":
                auth_code = struct.unpack("!I", payload[:4])[0]
                if auth_code == 0:
                    continue
                elif auth_code == 3:  # Cleartext
                    self._send_msg("p", self.password.encode("utf-8") + b"\x00")
                elif auth_code == 5:  # MD5
                    salt = payload[4:8]
                    inner = hashlib.md5(self.password.encode("utf-8") + self.user.encode("utf-8")).hexdigest().encode("ascii")
                    outer = "md5" + hashlib.md5(inner + salt).hexdigest()
                    self._send_msg("p", outer.encode("ascii") + b"\x00")
                elif auth_code == 10:  # SASL (SCRAM-SHA-256)
                    self._handle_scram_sha256(payload[4:])
                else:
                    raise PgError(f"روش احراز هویت PostgreSQL ({auth_code}) پشتیبانی نمی‌شود.")
            elif mtype == "E":
                self._raise_if_error(payload)
            elif mtype == "Z":
                return
            # Ignore S (ParameterStatus), K (BackendKeyData), N (NoticeResponse)

    def _handle_scram_sha256(self, mech_bytes: bytes) -> None:
        mechs = [m.decode("ascii") for m in mech_bytes.split(b"\x00") if m]
        if "SCRAM-SHA-256" not in mechs:
            raise PgError(f"مکانیسم SASL پشتیبانی‌نشده: {mechs}")
        nonce_c = base64.b64encode(os.urandom(18)).decode("ascii")
        client_first_bare = f"n=,r={nonce_c}"
        client_first = f"n,,{client_first_bare}"
        mech = b"SCRAM-SHA-256\x00"
        initial_resp = client_first.encode("utf-8")
        self._send_msg("p", mech + struct.pack("!I", len(initial_resp)) + initial_resp)

        # Wait for SASLContinue (auth_code == 11)
        while True:
            mtype, payload = self._read_msg()
            if mtype == "E":
                self._raise_if_error(payload)
            if mtype == "R":
                auth_code = struct.unpack("!I", payload[:4])[0]
                if auth_code != 11:
                    raise PgError("پاسخ غیرمنتظره در مرحله SCRAM-SHA-256.")
                server_first = payload[4:].decode("utf-8")
                break

        parts = dict(item.split("=", 1) for item in server_first.split(",") if "=" in item)
        nonce_s = parts["r"]
        salt = base64.b64decode(parts["s"])
        iterations = int(parts["i"])
        if not nonce_s.startswith(nonce_c):
            raise PgError("عدم تطابق Nonce سرور PostgreSQL در SCRAM-SHA-256.")

        salted_pw = _hi(self.password.encode("utf-8"), salt, iterations)
        client_key = hmac.new(salted_pw, b"Client Key", hashlib.sha256).digest()
        stored_key = hashlib.sha256(client_key).digest()
        server_key = hmac.new(salted_pw, b"Server Key", hashlib.sha256).digest()

        client_final_no_proof = f"c=biws,r={nonce_s}"
        auth_message = f"{client_first_bare},{server_first},{client_final_no_proof}".encode("utf-8")
        client_sig = hmac.new(stored_key, auth_message, hashlib.sha256).digest()
        client_proof = base64.b64encode(_xor_bytes(client_key, client_sig)).decode("ascii")
        client_final = f"{client_final_no_proof},p={client_proof}".encode("utf-8")
        self._send_msg("p", client_final)

        expected_server_sig = base64.b64encode(hmac.new(server_key, auth_message, hashlib.sha256).digest()).decode("ascii")

        while True:
            mtype, payload = self._read_msg()
            if mtype == "E":
                self._raise_if_error(payload)
            if mtype == "R":
                auth_code = struct.unpack("!I", payload[:4])[0]
                if auth_code == 12:
                    s_final = dict(item.split("=", 1) for item in payload[4:].decode("utf-8").split(",") if "=" in item)
                    if s_final.get("v") != expected_server_sig:
                        raise PgError("امضای سرور PostgreSQL در SCRAM تایید نشد.")
                elif auth_code == 0:
                    return

    def _exec_query(self, sql: str, params: Sequence[Any] = ()) -> tuple[list[str], list[list[Any]], int, int | None]:
        # Extended query protocol: Parse -> Bind -> Describe -> Execute -> Sync
        sql_bytes = sql.encode("utf-8") + b"\x00"
        self._send_msg("P", b"\x00" + sql_bytes + struct.pack("!H", 0))

        param_bytes = [_encode_pg_param(p) for p in params]
        bind_buf = bytearray(b"\x00\x00")
        bind_buf += struct.pack("!H", 0)  # all text parameter formats
        bind_buf += struct.pack("!H", len(param_bytes))
        for pb in param_bytes:
            if pb is None:
                bind_buf += struct.pack("!i", -1)
            else:
                bind_buf += struct.pack("!i", len(pb)) + pb
        bind_buf += struct.pack("!H", 0)  # all text result formats
        self._send_msg("B", bytes(bind_buf))
        self._send_msg("D", b"P\x00")
        self._send_msg("E", b"\x00" + struct.pack("!I", 0))
        self._send_msg("S", b"")

        cols: list[str] = []
        col_oids: list[int] = []
        rows: list[list[Any]] = []
        rowcount = -1
        pending_err: bytes | None = None

        while True:
            mtype, payload = self._read_msg()
            if mtype == "1" or mtype == "2" or mtype == "n":
                continue
            elif mtype == "T":
                ncol = struct.unpack("!H", payload[:2])[0]
                pos = 2
                cols = []
                col_oids = []
                for _ in range(ncol):
                    end = payload.find(b"\x00", pos)
                    cname = payload[pos:end].decode("utf-8", errors="replace")
                    pos = end + 1
                    _, _, oid, _, _, _ = struct.unpack("!Ihihih", payload[pos : pos + 18])
                    pos += 18
                    cols.append(cname)
                    col_oids.append(oid)
            elif mtype == "D":
                ncol = struct.unpack("!H", payload[:2])[0]
                pos = 2
                rvals: list[Any] = []
                for cidx in range(ncol):
                    flen = struct.unpack("!i", payload[pos : pos + 4])[0]
                    pos += 4
                    if flen == -1:
                        rvals.append(None)
                    else:
                        raw = payload[pos : pos + flen]
                        pos += flen
                        oid = col_oids[cidx] if cidx < len(col_oids) else 25
                        rvals.append(_decode_pg_value(raw, oid))
                rows.append(rvals)
            elif mtype == "C":
                tag = payload[:-1].decode("utf-8", errors="replace")
                m = re.search(r"(\d+)$", tag.strip())
                if m:
                    rowcount = int(m.group(1))
                elif rowcount < 0:
                    rowcount = len(rows)
            elif mtype == "E":
                pending_err = payload
            elif mtype == "Z":
                if pending_err is not None:
                    self._raise_if_error(pending_err)
                break

        last_id: int | None = None
        if rows and cols and cols[0] == "id":
            try:
                last_id = int(rows[-1][0])
            except (TypeError, ValueError):
                last_id = None
        return cols, rows, rowcount if rowcount >= 0 else len(rows), last_id

    def cursor(self) -> PgCursor:
        return PgCursor(self)

    def execute(self, sql: str, params: Sequence[Any] = ()) -> PgCursor:
        return self.cursor().execute(sql, params)

    def commit(self) -> None:
        self.execute("COMMIT")

    def rollback(self) -> None:
        try:
            self.execute("ROLLBACK")
        except Exception:
            pass

    def close(self) -> None:
        if not self._closed and self._sock is not None:
            try:
                self._send_msg("X", b"")
            except Exception:
                pass
            try:
                self._sock.close()
            except Exception:
                pass
            self._closed = True
