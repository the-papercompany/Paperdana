"""Paperdana 같은 Wi-Fi QR 즉석 전송 · 역업로드 단기 세션 서비스 (Phase 2).

- 메모리 전용 세션 저장소: 256-bit 랜덤 토큰, 기본 TTL 15분, 최대 활성 세션 10개.
- 스코프 격리: 세션 생성 시 허용된 `paper_ids` 다운로드와 해당 세션으로의 필기본 PDF 역업로드만 허용한다.
- 서버 종료 또는 사용자가 모달을 닫으면 토큰과 임시 수신 파일을 즉시 파기한다.
"""

from __future__ import annotations

import logging
import re
import secrets
import shutil
import socket
import tempfile
import threading
import time
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from backend.config import (
    LIBRARY_ROOT,
    get_active_library_id,
    get_active_library_name,
    resolve_library_path,
)
from backend.package_exporter import get_paper_stem_safe
from backend.routers.common import _get_active_export_templates, get_configured_access_token
from backend.server_config import load_server_config
from backend.services.export_staging_service import (
    ensure_paper_uid,
    resolve_target_papers,
    tag_pdf_copy,
)
from backend.services.reimport_service import analyze_reimport_files

logger = logging.getLogger("paperdana.transfer_session")

SESSION_TTL_SEC = 15 * 60  # 15분
MAX_ACTIVE_SESSIONS = 10
MAX_SESSION_UPLOADS = 20
MAX_SESSION_UPLOAD_TOTAL_BYTES = 250 * 1024 * 1024  # 250 MiB


@dataclass
class TransferFileItem:
    paper_id: int
    paper_uid: str
    title: str
    authors: str
    year: str
    filename: str
    src_rel_path: str
    file_hash: str
    file_size: int


@dataclass
class TransferSession:
    token: str
    library_id: str
    library_name: str
    library_root: Path
    bundle_label: str
    allow_upload: bool
    created_at: float
    expires_at: float
    files: Dict[int, TransferFileItem]
    file_order: List[int]
    staging_dir: Path
    uploaded_entries: List[Dict[str, Any]] = field(default_factory=list)
    uploaded_total_bytes: int = 0
    download_count: int = 0


_SESSIONS_LOCK = threading.RLock()
_SESSIONS: Dict[str, TransferSession] = {}


def _detect_primary_lan_ip() -> str:
    ip = "127.0.0.1"
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            cand = s.getsockname()[0]
            if cand and not cand.startswith("127."):
                ip = cand
        finally:
            s.close()
    except Exception as exc:
        logger.debug("[TransferSession] LAN IP detection skipped: %s", exc)
    return ip


def detect_local_lan_ipv4s(max_ips: int = 4) -> List[str]:
    """Return local private IPv4 addresses (primary default-route interface first).

    Used to emit companion WebRTC host ICE candidates when browsers conceal LAN IPs
    behind .local mDNS hostnames that fail to resolve across Windows and mobile peers.
    """
    import ipaddress

    found: List[str] = []

    def _maybe_add(raw_ip: str) -> None:
        if len(found) >= max_ips:
            return
        ip_str = str(raw_ip or "").strip()
        if not ip_str or ip_str in found:
            return
        try:
            addr = ipaddress.IPv4Address(ip_str)
        except ValueError:
            return
        if addr.is_private and not addr.is_loopback and not addr.is_link_local:
            found.append(ip_str)

    _maybe_add(_detect_primary_lan_ip())
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            sockaddr = info[4]
            if sockaddr:
                _maybe_add(sockaddr[0])
    except Exception as exc:
        logger.debug("[TransferSession] Host IPv4 enumeration skipped: %s", exc)
    return found


_MDNS_LOCAL_HOST_RE = re.compile(r"^[A-Za-z0-9-]{4,63}\.local$", re.IGNORECASE)


def _encode_dns_name(hostname: str) -> bytes:
    parts = [p for p in hostname.strip(".").split(".") if p]
    out = bytearray()
    for p in parts:
        b = p.encode("ascii")
        out.append(len(b))
        out.extend(b)
    out.append(0)
    return bytes(out)


def _decode_dns_name(data: bytes, offset: int) -> tuple[str, int]:
    labels: List[str] = []
    jumped = False
    orig_next = offset
    pos = offset
    steps = 0
    n = len(data)
    while pos < n and steps < 64:
        steps += 1
        length = data[pos]
        if length == 0:
            if not jumped:
                orig_next = pos + 1
            break
        if (length & 0xC0) == 0xC0:
            if pos + 1 >= n:
                return "", n
            ptr = ((length & 0x3F) << 8) | data[pos + 1]
            if not jumped:
                orig_next = pos + 2
                jumped = True
            pos = ptr
            continue
        pos += 1
        if pos + length > n:
            return "", n
        labels.append(data[pos : pos + length].decode("ascii", errors="ignore"))
        pos += length
    return ".".join(labels).lower(), orig_next


def _parse_mdns_a_records(packet: bytes, target_lower: str) -> List[str]:
    import struct

    if len(packet) < 12:
        return []
    _txid, flags, qdcount, ancount, nscount, arcount = struct.unpack("!HHHHHH", packet[:12])
    if (flags & 0x8000) == 0:
        return []  # Not a response
    pos = 12
    for _ in range(qdcount):
        _, pos = _decode_dns_name(packet, pos)
        pos += 4
        if pos > len(packet):
            return []

    found: List[str] = []
    total_rr = ancount + nscount + arcount
    for _ in range(total_rr):
        name, pos = _decode_dns_name(packet, pos)
        if pos + 10 > len(packet):
            break
        rtype, rclass, _ttl, rdlen = struct.unpack("!HHIH", packet[pos : pos + 10])
        pos += 10
        if pos + rdlen > len(packet):
            break
        rdata = packet[pos : pos + rdlen]
        pos += rdlen
        if rtype == 1 and (rclass & 0x7FFF) == 1 and rdlen == 4 and name == target_lower:
            found.append(socket.inet_ntoa(rdata))
    return found


def resolve_mdns_ipv4(hostname: str, timeout_sec: float = 0.9) -> List[str]:
    """Resolve a single-label .local WebRTC mDNS hostname to private IPv4 address(es).

    Queries 224.0.0.251:5353 across EVERY local LAN IPv4 interface (IP_MULTICAST_IF)
    using an ephemeral port with the RFC 6762 QU unicast-response bit so multi-homed
    Windows hosts reach Wi-Fi peers regardless of interface metric, then falls back
    to OS getaddrinfo().
    """
    import ipaddress
    import select
    import struct

    clean = str(hostname or "").strip().rstrip(".")
    if not _MDNS_LOCAL_HOST_RE.fullmatch(clean):
        return []
    target_lower = clean.lower()

    results: List[str] = []

    def _add_private(ip_str: str) -> None:
        if not ip_str or ip_str in results:
            return
        try:
            addr = ipaddress.IPv4Address(ip_str)
        except ValueError:
            return
        if addr.is_private and not addr.is_loopback and not addr.is_link_local:
            results.append(ip_str)

    lan_ips = detect_local_lan_ipv4s()
    if lan_ips:
        query_qu = struct.pack("!HHHHHH", 0, 0, 1, 0, 0, 0) + _encode_dns_name(clean) + struct.pack("!HH", 1, 0x8001)
        query_qm = struct.pack("!HHHHHH", 0, 0, 1, 0, 0, 0) + _encode_dns_name(clean) + struct.pack("!HH", 1, 0x0001)
        socks: List[socket.socket] = []
        try:
            # 1) Multicast listener on 224.0.0.251:5353 (catches standard multicast mDNS replies)
            try:
                mcast_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
                mcast_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                mcast_sock.bind(("", 5353))
                for lan_ip in lan_ips:
                    try:
                        mreq = socket.inet_aton("224.0.0.251") + socket.inet_aton(lan_ip)
                        mcast_sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
                    except OSError as exc:
                        logger.debug("[TransferSession] mDNS group join skipped on %s: %s", lan_ip, exc)
                mcast_sock.setblocking(False)
                socks.append(mcast_sock)
            except OSError as exc:
                logger.debug("[TransferSession] mDNS multicast listener unavailable: %s", exc)

            # 2) Per-interface ephemeral sockets (sends QU + QM queries on every LAN interface)
            for lan_ip in lan_ips:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
                try:
                    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                    s.bind((lan_ip, 0))
                    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(lan_ip))
                    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
                    s.setblocking(False)
                    s.sendto(query_qu, ("224.0.0.251", 5353))
                    s.sendto(query_qm, ("224.0.0.251", 5353))
                    socks.append(s)
                except OSError as exc:
                    logger.debug("[TransferSession] mDNS socket setup failed on %s: %s", lan_ip, exc)
                    try:
                        s.close()
                    except OSError as close_exc:
                        logger.debug("[TransferSession] mDNS socket close skipped: %s", close_exc)

            deadline = time.monotonic() + max(0.1, min(float(timeout_sec), 1.5))
            while socks and not results:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    break
                readable, _, _ = select.select(socks, [], [], min(rem, 0.2))
                for rs in readable:
                    try:
                        pkt, _ = rs.recvfrom(4096)
                    except OSError:
                        continue
                    for ip_str in _parse_mdns_a_records(pkt, target_lower):
                        _add_private(ip_str)
        finally:
            for s in socks:
                try:
                    s.close()
                except OSError as close_exc:
                    logger.debug("[TransferSession] mDNS socket cleanup skipped: %s", close_exc)

    if not results:
        try:
            for info in socket.getaddrinfo(clean, None, socket.AF_INET):
                sockaddr = info[4]
                if sockaddr:
                    _add_private(sockaddr[0])
        except Exception as exc:
            logger.debug("[TransferSession] mDNS getaddrinfo fallback failed for %s: %s", clean, exc)

    return results


def _cleanup_expired_locked(now: Optional[float] = None) -> None:
    ts = now if now is not None else time.time()
    expired = [tok for tok, sess in _SESSIONS.items() if sess.expires_at <= ts]
    for tok in expired:
        sess = _SESSIONS.pop(tok, None)
        if sess is not None:
            shutil.rmtree(sess.staging_dir, ignore_errors=True)


def reset_sessions_for_tests() -> None:
    with _SESSIONS_LOCK:
        for sess in list(_SESSIONS.values()):
            shutil.rmtree(sess.staging_dir, ignore_errors=True)
        _SESSIONS.clear()


def create_transfer_session(
    *,
    paper_ids: Optional[List[int]] = None,
    collection_id: Optional[int] = None,
    include_sub: bool = True,
    allow_upload: bool = True,
    ttl_sec: int = SESSION_TTL_SEC,
    host_hint: str = "",
    scheme_hint: str = "http",
) -> Dict[str, Any]:
    """지정 논문/컬렉션 전용 단기 QR 전송 세션을 생성한다."""
    papers, bundle_label = resolve_target_papers(
        paper_ids=paper_ids,
        collection_id=collection_id,
        include_sub=include_sub,
    )
    if not papers and not allow_upload:
        raise ValueError("전송할 논문이 없습니다.")

    fn_tpl, _ = _get_active_export_templates()
    lib_id = get_active_library_id() or ""
    lib_name = get_active_library_name() or "Paperdana"
    lib_root = Path(LIBRARY_ROOT).resolve()

    files_map: Dict[int, TransferFileItem] = {}
    file_order: List[int] = []
    used_names: set = set()

    for p in papers:
        rel_fp = str(p.get("filepath") or "")
        if not rel_fp:
            continue
        try:
            src_pdf = resolve_library_path(rel_fp)
        except ValueError:
            continue
        if not src_pdf.exists() or not src_pdf.is_file():
            continue

        stem_safe = get_paper_stem_safe(p, template=fn_tpl, max_len=80)
        filename = f"{stem_safe}.pdf"
        counter = 1
        while filename.lower() in used_names:
            filename = f"{stem_safe} ({counter}).pdf"
            counter += 1
        used_names.add(filename.lower())

        uid = ensure_paper_uid(p)
        pid = int(p["id"])
        files_map[pid] = TransferFileItem(
            paper_id=pid,
            paper_uid=uid,
            title=str(p.get("title") or filename),
            authors=str(p.get("authors") or ""),
            year=str(p.get("year") or ""),
            filename=filename,
            src_rel_path=rel_fp,
            file_hash=str(p.get("file_hash") or "").strip().lower(),
            file_size=int(src_pdf.stat().st_size),
        )
        file_order.append(pid)

    if not file_order and not allow_upload:
        raise ValueError("전송할 수 있는 PDF 파일이 없습니다.")

    token = secrets.token_urlsafe(24)
    now = time.time()
    ttl = max(60, min(3600, int(ttl_sec or SESSION_TTL_SEC)))
    staging_dir = Path(tempfile.mkdtemp(prefix=f"pd_qr_{token[:8]}_"))

    sess = TransferSession(
        token=token,
        library_id=lib_id,
        library_name=lib_name,
        library_root=lib_root,
        bundle_label=bundle_label,
        allow_upload=bool(allow_upload),
        created_at=now,
        expires_at=now + ttl,
        files=files_map,
        file_order=file_order,
        staging_dir=staging_dir,
    )

    with _SESSIONS_LOCK:
        _cleanup_expired_locked(now)
        while len(_SESSIONS) >= MAX_ACTIVE_SESSIONS:
            oldest_tok = min(_SESSIONS.keys(), key=lambda k: _SESSIONS[k].created_at)
            old = _SESSIONS.pop(oldest_tok, None)
            if old is not None:
                shutil.rmtree(old.staging_dir, ignore_errors=True)
        _SESSIONS[token] = sess

    cfg = load_server_config()
    port = int(cfg.get("server_port") or 8282)
    lan_enabled = bool(cfg.get("allow_lan_direct")) and bool(get_configured_access_token())
    lan_ip = _detect_primary_lan_ip()

    clean_host = str(host_hint or "").strip()
    is_loopback_host = (
        not clean_host
        or clean_host.startswith("127.0.0.1")
        or clean_host.startswith("localhost")
        or clean_host.startswith("[::1]")
    )
    if not is_loopback_host:
        scheme = "https" if scheme_hint == "https" else "http"
        transfer_url = f"{scheme}://{clean_host}/transfer/{token}"
    else:
        host_for_qr = f"{lan_ip}:{port}" if lan_ip != "127.0.0.1" else f"127.0.0.1:{port}"
        transfer_url = f"http://{host_for_qr}/transfer/{token}"

    return {
        "token": token,
        "url": transfer_url,
        "lan_ip": lan_ip,
        "port": port,
        "lan_enabled": lan_enabled,
        "bundle_label": bundle_label,
        "allow_upload": sess.allow_upload,
        "expires_at": int(sess.expires_at),
        "ttl_sec": ttl,
        "file_count": len(file_order),
        "files": [
            {
                "paper_id": files_map[pid].paper_id,
                "title": files_map[pid].title,
                "authors": files_map[pid].authors,
                "year": files_map[pid].year,
                "filename": files_map[pid].filename,
                "file_size": files_map[pid].file_size,
            }
            for pid in file_order
        ],
    }


def get_valid_session(token: str) -> Optional[TransferSession]:
    tok = str(token or "").strip()
    if not tok:
        return None
    with _SESSIONS_LOCK:
        _cleanup_expired_locked()
        sess = _SESSIONS.get(tok)
        if sess is None or sess.expires_at <= time.time():
            return None
        return sess


def get_session_status(token: str) -> Optional[Dict[str, Any]]:
    with _SESSIONS_LOCK:
        _cleanup_expired_locked()
        sess = _SESSIONS.get(str(token or "").strip())
        if sess is None:
            return None
        remaining = max(0, int(sess.expires_at - time.time()))
        return {
            "active": True,
            "token": sess.token,
            "bundle_label": sess.bundle_label,
            "library_name": sess.library_name,
            "allow_upload": sess.allow_upload,
            "expires_at": int(sess.expires_at),
            "remaining_sec": remaining,
            "file_count": len(sess.file_order),
            "download_count": sess.download_count,
            "uploaded_count": len(sess.uploaded_entries),
            "uploaded_files": [
                {
                    "filename": e["original_filename"],
                    "file_size": e["file_size"],
                }
                for e in sess.uploaded_entries
            ],
            "files": [
                {
                    "paper_id": sess.files[pid].paper_id,
                    "title": sess.files[pid].title,
                    "authors": sess.files[pid].authors,
                    "year": sess.files[pid].year,
                    "filename": sess.files[pid].filename,
                    "file_size": sess.files[pid].file_size,
                }
                for pid in sess.file_order
            ],
        }


def revoke_session(token: str) -> bool:
    with _SESSIONS_LOCK:
        sess = _SESSIONS.pop(str(token or "").strip(), None)
        if sess is None:
            return False
        shutil.rmtree(sess.staging_dir, ignore_errors=True)
        return True


def prepare_session_pdf_for_download(token: str, paper_id: int) -> Tuple[Path, str]:
    """세션 스코프 내 단일 PDF의 UID 태깅 사본을 준비해 (경로, 파일명)을 반환한다."""
    with _SESSIONS_LOCK:
        sess = get_valid_session(token)
        if sess is None:
            raise KeyError("세션이 만료되었거나 존재하지 않습니다.")
        item = sess.files.get(int(paper_id))
        if item is None:
            raise PermissionError("이 전송 세션에 포함되지 않은 논문입니다.")
        sess.download_count += 1
        out_dir = sess.staging_dir / "dl"
        out_dir.mkdir(parents=True, exist_ok=True)
        cached_pdf = out_dir / f"p_{item.paper_id}.pdf"
        lib_root = sess.library_root
        lib_id = sess.library_id

    if not cached_pdf.exists():
        src_pdf = (lib_root / item.src_rel_path).resolve()
        src_pdf.relative_to(lib_root)
        if not src_pdf.exists() or not src_pdf.is_file():
            raise FileNotFoundError("PDF 파일을 찾을 수 없습니다.")
        tag_pdf_copy(
            src_pdf,
            cached_pdf,
            paper_uid=item.paper_uid,
            export_hash=item.file_hash,
            library_id=lib_id,
        )
    return cached_pdf, item.filename


def prepare_session_zip_for_download(token: str) -> Tuple[Path, str]:
    """세션 스코프 내 전체 논문을 ZIP 1개로 묶어 반환한다."""
    with _SESSIONS_LOCK:
        sess = get_valid_session(token)
        if sess is None:
            raise KeyError("세션이 만료되었거나 존재하지 않습니다.")
        if not sess.file_order:
            raise FileNotFoundError("다운로드할 PDF가 없습니다.")
        order = list(sess.file_order)
        bundle_label = sess.bundle_label
        out_dir = sess.staging_dir / "dl"
        out_dir.mkdir(parents=True, exist_ok=True)
        zip_path = out_dir / "bundle.zip"

    if not zip_path.exists():
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for pid in order:
                pdf_path, fname = prepare_session_pdf_for_download(token, pid)
                zf.write(str(pdf_path), arcname=fname)

    safe_label = re.sub(r'[\\/*?:"<>|\x00-\x1f]', "_", bundle_label).strip(" .")[:40] or "Paperdana"
    return zip_path, f"Paperdana_{safe_label}_{len(order)}편.zip"


def record_session_uploaded_file(
    token: str,
    temp_pdf_path: Path,
    original_filename: str,
    file_size: int,
) -> Dict[str, Any]:
    """태블릿에서 역업로드된 PDF를 세션 수신함에 보관한다."""
    with _SESSIONS_LOCK:
        sess = get_valid_session(token)
        if sess is None:
            temp_pdf_path.unlink(missing_ok=True)
            raise KeyError("세션이 만료되었거나 존재하지 않습니다.")
        if not sess.allow_upload:
            temp_pdf_path.unlink(missing_ok=True)
            raise PermissionError("이 전송 세션에서는 파일 역업로드가 허용되지 않습니다.")
        if len(sess.uploaded_entries) >= MAX_SESSION_UPLOADS:
            temp_pdf_path.unlink(missing_ok=True)
            raise ValueError(f"세션당 최대 {MAX_SESSION_UPLOADS}편까지 전송할 수 있습니다.")
        if sess.uploaded_total_bytes + file_size > MAX_SESSION_UPLOAD_TOTAL_BYTES:
            temp_pdf_path.unlink(missing_ok=True)
            raise ValueError("세션 최대 수신 용량(250MB)을 초과했습니다.")

        inbox_dir = sess.staging_dir / "inbox"
        inbox_dir.mkdir(parents=True, exist_ok=True)
        stored = inbox_dir / f"up_{len(sess.uploaded_entries)}_{secrets.token_hex(4)}.pdf"
        shutil.move(str(temp_pdf_path), str(stored))
        entry = {
            "temp_path": stored,
            "original_filename": str(original_filename or "문헌.pdf"),
            "file_size": int(file_size),
            "move_temp": False,
        }
        sess.uploaded_entries.append(entry)
        sess.uploaded_total_bytes += int(file_size)
        return {
            "uploaded_count": len(sess.uploaded_entries),
            "filename": entry["original_filename"],
            "file_size": entry["file_size"],
        }


def analyze_session_uploads(token: str) -> Dict[str, Any]:
    """세션 수신함에 도착한 PDF들을 `reimport_service` 검토 배치로 변환한다."""
    with _SESSIONS_LOCK:
        sess = get_valid_session(token)
        if sess is None:
            raise KeyError("세션이 만료되었거나 존재하지 않습니다.")
        entries = list(sess.uploaded_entries)
        sess.uploaded_entries.clear()
        sess.uploaded_total_bytes = 0

    if not entries:
        return {
            "batch_id": "",
            "source": "qr_transfer",
            "has_reimport_candidates": False,
            "summary": {"replace": 0, "conflict": 0, "candidate": 0, "new": 0, "unchanged": 0},
            "items": [],
        }

    return analyze_reimport_files(entries, source="qr_transfer")
