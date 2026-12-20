"""
The request engine behind Tracer.

It sends one HTTP request with the standard library only, so every phase can be
timed on its own: DNS lookup, TCP connect, TLS handshake, waiting for the first
byte, and downloading the body. It also guards the hosted version against SSRF:
the host is resolved once, every address is checked, and the socket connects to
the checked address directly, so DNS rebinding cannot swap in a private one.
"""
from __future__ import annotations

import base64
import ipaddress
import socket
import ssl
import zlib
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.client import HTTPConnection, HTTPException
from time import perf_counter
from urllib.parse import urljoin, urlsplit

METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")
REDIRECTS = {301, 302, 303, 307, 308}
MAX_REDIRECTS = 5
USER_AGENT = "Tracer/1.0 (+https://github.com/magneofico/tracer)"


class TracerError(Exception):
    """A request that could not be completed, with a short kind for the UI."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind
        self.message = message


@dataclass
class Hop:
    status: int
    url: str
    total_ms: float


@dataclass
class Result:
    status: int
    reason: str
    http_version: str
    url: str
    headers: list
    body: str
    body_encoding: str
    size: int
    truncated: bool
    content_type: str
    timings: dict
    remote_address: str
    tls: dict | None
    redirects: list = field(default_factory=list)


def _ms(seconds: float) -> float:
    return round(seconds * 1000, 2)


def _check_address(ip_text: str) -> None:
    ip = ipaddress.ip_address(ip_text.split("%")[0])
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if not ip.is_global or ip.is_multicast:
        raise TracerError(
            "blocked",
            f"{ip} is a private or local address. The hosted version blocks those; "
            "switch to Browser mode to call APIs on your own machine or network.",
        )


def _resolve(host: str, port: int, block_private: bool):
    """Return every address for the host, after checking that all of them are public."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        # gaierror on most systems; some sandboxes (AWS Lambda, so Vercel) raise a plain OSError
        raise TracerError("dns", f"Could not resolve {host}. Check the address.") from None
    if not infos:
        raise TracerError("dns", f"Could not resolve {host}.")
    if block_private:
        for info in infos:
            _check_address(info[4][0])
    return [(info[0], info[4]) for info in infos]


def _connect(addresses, timeout):
    """Try each address in turn (IPv6 and IPv4), like a browser does."""
    last_error = None
    for family, sockaddr in addresses:
        sock = socket.socket(family, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        try:
            sock.connect(sockaddr)
            return sock, sockaddr
        except OSError as exc:
            sock.close()
            last_error = exc
    raise last_error


def _cert_info(sock: ssl.SSLSocket) -> dict:
    info = {"version": sock.version(), "cipher": (sock.cipher() or [None])[0]}
    cert = sock.getpeercert() or {}

    def name(field_name):
        parts = dict(x[0] for x in cert.get(field_name, ()) if x)
        return parts.get("commonName") or parts.get("organizationName")

    info["subject"] = name("subject")
    info["issuer"] = name("issuer")
    if cert.get("notAfter"):
        expires = datetime.strptime(cert["notAfter"], "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
        info["expires"] = expires.isoformat()
        info["days_left"] = (expires - datetime.now(timezone.utc)).days
    return info


def _decode_body(raw: bytes, headers: list, truncated: bool) -> bytes:
    encoding = next((v.lower() for k, v in headers if k.lower() == "content-encoding"), "")
    if truncated or not raw:
        return raw
    try:
        if encoding == "gzip":
            return zlib.decompress(raw, 16 + zlib.MAX_WBITS)
        if encoding == "deflate":
            try:
                return zlib.decompress(raw)
            except zlib.error:
                return zlib.decompress(raw, -zlib.MAX_WBITS)
    except zlib.error:
        return raw
    return raw


def _as_text(raw: bytes, content_type: str):
    """Return (text, "text") when the body is text, else (base64, "base64")."""
    charset = "utf-8"
    for part in content_type.split(";")[1:]:
        key, _, value = part.strip().partition("=")
        if key.lower() == "charset" and value:
            charset = value.strip('"')
    if b"\x00" in raw[:2048]:
        return base64.b64encode(raw).decode(), "base64"
    try:
        return raw.decode(charset), "text"
    except (LookupError, UnicodeDecodeError):
        try:
            return raw.decode("utf-8"), "text"
        except UnicodeDecodeError:
            return base64.b64encode(raw).decode(), "base64"


def _send_once(method, url, headers, body, timeout, block_private, max_bytes):
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise TracerError("url", "Only http:// and https:// URLs are supported.")
    host = parts.hostname
    if not host:
        raise TracerError("url", "The URL has no host.")
    try:
        port = parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        raise TracerError("url", "The port in the URL is not valid.") from None
    path = parts.path or "/"
    if parts.query:
        path += "?" + parts.query

    start = perf_counter()
    addresses = _resolve(host, port, block_private)
    t_dns = perf_counter()

    sock = None
    tls = None
    try:
        sock, sockaddr = _connect(addresses, timeout)
        t_connect = perf_counter()
        if parts.scheme == "https":
            context = ssl.create_default_context()
            sock = context.wrap_socket(sock, server_hostname=host)
            tls = _cert_info(sock)
        t_tls = perf_counter()

        conn = HTTPConnection(host, port, timeout=timeout)
        conn.sock = sock
        conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        names = {k.lower() for k, _ in headers}
        if "host" not in names:
            default = 443 if parts.scheme == "https" else 80
            conn.putheader("Host", host if port == default else f"{host}:{port}")
        if "user-agent" not in names:
            conn.putheader("User-Agent", USER_AGENT)
        if "accept-encoding" not in names:
            conn.putheader("Accept-Encoding", "gzip, deflate")
        if "accept" not in names:
            conn.putheader("Accept", "*/*")
        for key, value in headers:
            conn.putheader(key, value)
        payload = body.encode() if body else None
        if payload is not None and "content-length" not in names:
            conn.putheader("Content-Length", str(len(payload)))
        elif payload is None and method in ("POST", "PUT", "PATCH") and "content-length" not in names:
            conn.putheader("Content-Length", "0")
        t_send = perf_counter()
        conn.endheaders(payload)

        response = conn.getresponse()
        t_first = perf_counter()
        raw = response.read(max_bytes + 1)
        t_done = perf_counter()
    except TracerError:
        raise
    except socket.timeout:
        raise TracerError("timeout", f"No response after {timeout:g} seconds.") from None
    except ssl.SSLCertVerificationError as exc:
        raise TracerError("tls", f"The TLS certificate could not be verified: {exc.verify_message}.") from None
    except ssl.SSLError as exc:
        raise TracerError("tls", f"TLS handshake failed: {exc.reason or exc}.") from None
    except ConnectionRefusedError:
        raise TracerError("connect", f"{host}:{port} refused the connection.") from None
    except (ValueError, HTTPException) as exc:
        raise TracerError("request", f"Invalid request: {exc}") from None
    except OSError as exc:
        raise TracerError("connect", f"Could not connect to {host}:{port} ({exc.strerror or exc}).") from None
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    truncated = len(raw) > max_bytes
    raw = raw[:max_bytes]
    response_headers = response.getheaders()
    content_type = response.getheader("Content-Type", "") or ""
    decoded = _decode_body(raw, response_headers, truncated)
    text, encoding = _as_text(decoded, content_type)

    timings = {
        "dns": _ms(t_dns - start),
        "connect": _ms(t_connect - t_dns),
        "tls": _ms(t_tls - t_connect),
        "wait": _ms(t_first - t_send),
        "download": _ms(t_done - t_first),
        "total": _ms(t_done - start),
    }
    return Result(
        status=response.status,
        reason=response.reason,
        http_version="HTTP/1.0" if response.version == 10 else "HTTP/1.1",
        url=url,
        headers=[[k, v] for k, v in response_headers],
        body=text,
        body_encoding=encoding,
        size=len(raw),
        truncated=truncated,
        content_type=content_type,
        timings=timings,
        remote_address=f"[{sockaddr[0]}]:{sockaddr[1]}" if ":" in sockaddr[0] else f"{sockaddr[0]}:{sockaddr[1]}",
        tls=tls,
    )


def send(method, url, headers=(), body=None, *, timeout=9.0, follow_redirects=True,
         block_private=True, max_bytes=5 * 1024 * 1024) -> Result:
    """Send a request, following redirects if asked, and time every phase."""
    method = method.upper()
    if method not in METHODS:
        raise TracerError("request", f"Unsupported method {method}.")
    headers = [(str(k).strip(), str(v)) for k, v in headers if str(k).strip()]

    hops = []
    total = 0.0
    for _ in range(MAX_REDIRECTS + 1):
        result = _send_once(method, url, headers, body, timeout, block_private, max_bytes)
        total += result.timings["total"]
        location = next((v for k, v in result.headers if k.lower() == "location"), None)
        if not (follow_redirects and result.status in REDIRECTS and location):
            result.redirects = [hop.__dict__ for hop in hops]
            result.timings["total"] = round(total, 2)
            return result
        hops.append(Hop(result.status, url, result.timings["total"]))
        next_url = urljoin(url, location)
        if urlsplit(next_url).netloc != urlsplit(url).netloc:
            # never forward credentials to a different host
            headers = [(k, v) for k, v in headers if k.lower() not in ("authorization", "cookie")]
        url = next_url
        if result.status == 303 or (result.status in (301, 302) and method == "POST"):
            method, body = "GET", None
            headers = [(k, v) for k, v in headers if k.lower() not in ("content-type", "content-length")]
    raise TracerError("redirect", f"Stopped after {MAX_REDIRECTS} redirects.")
