#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""分镜面板 · 本地素材服务（在打开浏览器的这台电脑上运行，只依赖 Python 标准库）。

为什么需要它：
    浏览器把素材直接 POST 到远端 ComfyUI，经常要经过云端网关，速度和稳定性都一般。
    这个服务在本地开一个 HTTP 下载口：
        1. 面板点「上传素材」时，浏览器先把素材交给它（127.0.0.1，本机回环，很快）；
        2. 远端 ComfyUI 服务器再通过本服务的内网 / 外网地址把素材直接拉进 input/。

用法：
    python local_share_server.py
    python local_share_server.py --port 53318 --public-url http://1.2.3.4:53318
    python local_share_server.py --no-upnp

说明：
    · 默认监听 0.0.0.0:53318（端口被占用会自动顺延）；
    · 管理员身份启动时会放行 Windows 防火墙并尝试 UPnP 自动端口映射；
    · 没有公网 IP / 运营商级 NAT 时，可用内网穿透或手动端口转发，把「外网地址」填到面板里。
"""

from __future__ import annotations

import argparse
import ctypes
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit, urljoin

APP_ID = "sb-local-share"
APP_VERSION = 1
DEFAULT_PORT = 53318
DEFAULT_PORT_TRIES = 20
SHARE_TTL = 2 * 3600  # 素材在本地暂存 2 小时
MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024  # 2GB
LOOPBACK = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}

# ---------------------------------------------------------------------------
# 网络辅助：内网 IP、公网 IP、防火墙、UPnP（与文件分享服务同一套做法）
# ---------------------------------------------------------------------------

_SSDP_ADDR = "239.255.255.250"
_SSDP_PORT = 1900
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 直连，绕过系统代理
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_IPV4_RE = re.compile(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b")
_CGNAT = ipaddress.IPv4Network("100.64.0.0/10")
_PUBLIC_IP_SOURCES = (
    "https://api.ipify.org",
    "https://ifconfig.me/ip",
    "https://ipinfo.io/ip",
    "https://myip.ipip.net/s",
)


def is_admin() -> bool:
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def is_cgnat(ip: str) -> bool:
    try:
        return ipaddress.IPv4Address(ip) in _CGNAT
    except ValueError:
        return False


def is_direct_public_ip(ip: str) -> bool:
    try:
        addr = ipaddress.IPv4Address(ip)
    except ValueError:
        return False
    if is_cgnat(ip):
        return False
    return not (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
    )


def get_lan_ips() -> list:
    """获取本机内网 IPv4，常用网段排在前面。"""
    ips: list = []
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.5)
        try:
            sock.connect(("8.8.8.8", 80))
            ips.append(sock.getsockname()[0])
        finally:
            sock.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip.startswith("127.") or ip.startswith("169.254.") or ip in ips:
                continue
            ips.append(ip)
    except OSError:
        pass

    def rank(ip: str):
        if ip.startswith("192.168."):
            return (0, ip)
        if ip.startswith("10."):
            return (1, ip)
        return (2, ip)

    return sorted(ips, key=rank)


def get_public_ip(timeout: float = 4.0):
    headers = {"User-Agent": "Mozilla/5.0 (StoryboardLocalShare)"}
    for url in _PUBLIC_IP_SOURCES:
        try:
            request = urllib.request.Request(url, headers=headers)
            with _OPENER.open(request, timeout=timeout) as response:
                text = response.read(256).decode("utf-8", "ignore")
        except Exception:
            continue
        match = _IPV4_RE.search(text)
        if not match:
            continue
        ip = match.group(1)
        try:
            addr = ipaddress.IPv4Address(ip)
        except ValueError:
            continue
        if addr.is_loopback or addr.is_link_local:
            continue
        if addr.is_private and not is_cgnat(ip):
            continue
        return ip
    return None


def _run(cmd: list, timeout: float = 15.0):
    try:
        proc = subprocess.run(
            cmd, capture_output=True, timeout=timeout, creationflags=_CREATE_NO_WINDOW
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return -1, str(exc)
    raw = (proc.stdout or b"") + (proc.stderr or b"")
    for encoding in ("utf-8", "mbcs"):
        try:
            return proc.returncode, raw.decode(encoding).strip()
        except (UnicodeDecodeError, LookupError):
            continue
    return proc.returncode, raw.decode("utf-8", errors="ignore").strip()


def firewall_rule_name(port: int) -> str:
    return f"StoryboardLocalShare-{port}"


def allow_firewall_port(port: int):
    name = firewall_rule_name(port)
    code, output = _run(
        [
            "netsh", "advfirewall", "firewall", "add", "rule",
            f"name={name}", "dir=in", "action=allow", "protocol=TCP",
            f"localport={port}", "profile=any", "enable=yes",
        ]
    )
    return code == 0, output or f"netsh 返回码 {code}"


def _ssdp_locations(timeout: float) -> list:
    targets = (
        "urn:schemas-upnp-org:device:InternetGatewayDevice:1",
        "urn:schemas-upnp-org:device:InternetGatewayDevice:2",
        "ssdp:all",
    )
    locations: list = []
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.settimeout(0.4)
        for target in targets:
            message = (
                "M-SEARCH * HTTP/1.1\r\n"
                f"HOST: {_SSDP_ADDR}:{_SSDP_PORT}\r\n"
                'MAN: "ssdp:discover"\r\n'
                "MX: 2\r\n"
                f"ST: {target}\r\n\r\n"
            ).encode("ascii")
            try:
                sock.sendto(message, (_SSDP_ADDR, _SSDP_PORT))
            except OSError:
                continue
            deadline = time.time() + timeout / len(targets)
            while time.time() < deadline:
                try:
                    data, _addr = sock.recvfrom(65507)
                except socket.timeout:
                    continue
                except OSError:
                    break
                text = data.decode("utf-8", "ignore")
                for line in text.splitlines():
                    if line.lower().startswith("location:"):
                        location = line.split(":", 1)[1].strip()
                        if location and location not in locations:
                            locations.append(location)
                        break
    finally:
        sock.close()
    return locations


def _node_text(node, name: str) -> str:
    for child in node:
        if child.tag.split("}")[-1] == name:
            return (child.text or "").strip()
    return ""


class UPnPClient:
    """极简 UPnP IGD 客户端：发现网关、添加 / 删除 TCP 端口映射、读外网 IP。"""

    def __init__(self, timeout: float = 3.0):
        self.timeout = timeout
        self.control_url = None
        self.service_type = None

    def discover(self) -> bool:
        for location in _ssdp_locations(self.timeout):
            for service_type, control_url in self._services_from(location):
                self.service_type = service_type
                self.control_url = control_url
                return True
        return False

    @staticmethod
    def _services_from(location: str) -> list:
        try:
            with _OPENER.open(location, timeout=4) as response:
                root = ET.fromstring(response.read())
        except (urllib.error.URLError, OSError, ET.ParseError, ValueError):
            return []
        services = []
        for node in root.iter():
            if node.tag.split("}")[-1] != "service":
                continue
            service_type = _node_text(node, "serviceType")
            control_url = _node_text(node, "controlURL")
            if not control_url:
                continue
            if "WANIPConnection" in service_type or "WANPPPConnection" in service_type:
                services.append((service_type, urljoin(location, control_url)))
        services.sort(key=lambda item: "WANPPPConnection" in item[0])
        return services

    def _soap_call(self, action: str, arguments: str, timeout: float = 6.0):
        if not (self.control_url and self.service_type):
            return False, "尚未找到路由器的控制接口"
        envelope = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
            's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
            f'<s:Body><u:{action} xmlns:u="{self.service_type}">{arguments}</u:{action}></s:Body>'
            "</s:Envelope>"
        ).encode("utf-8")
        request = urllib.request.Request(
            self.control_url,
            data=envelope,
            method="POST",
            headers={
                "Content-Type": 'text/xml; charset="utf-8"',
                "SOAPAction": f'"{self.service_type}#{action}"',
            },
        )
        try:
            with _OPENER.open(request, timeout=timeout) as response:
                return True, response.read().decode("utf-8", "ignore")
        except urllib.error.HTTPError as exc:
            return False, exc.read().decode("utf-8", "ignore") or str(exc)
        except (urllib.error.URLError, OSError) as exc:
            return False, str(exc)

    def add_port_mapping(self, internal_ip: str, internal_port: int, external_port: int,
                         description: str = "StoryboardLocalShare", tries: int = 8):
        if not self.control_url and not self.discover():
            return False, None, "未发现支持 UPnP 的路由器（可能未开启 UPnP）"
        for offset in range(tries):
            port = external_port + offset
            arguments = (
                "<NewRemoteHost></NewRemoteHost>"
                f"<NewExternalPort>{port}</NewExternalPort>"
                "<NewProtocol>TCP</NewProtocol>"
                f"<NewInternalPort>{internal_port}</NewInternalPort>"
                f"<NewInternalClient>{internal_ip}</NewInternalClient>"
                "<NewEnabled>1</NewEnabled>"
                f"<NewPortMappingDescription>{description}</NewPortMappingDescription>"
                "<NewLeaseDuration>0</NewLeaseDuration>"
            )
            ok, _message = self._soap_call("AddPortMapping", arguments)
            if ok:
                return True, port, "端口映射成功"
        return False, None, "路由器拒绝了端口映射请求（外部端口可能都被占用）"

    def delete_port_mapping(self, external_port: int) -> None:
        if not self.control_url:
            return
        arguments = (
            "<NewRemoteHost></NewRemoteHost>"
            f"<NewExternalPort>{external_port}</NewExternalPort>"
            "<NewProtocol>TCP</NewProtocol>"
        )
        self._soap_call("DeletePortMapping", arguments, timeout=3)

    def get_external_ip(self):
        if not self.control_url and not self.discover():
            return None
        ok, body = self._soap_call("GetExternalIPAddress", "")
        if not ok:
            return None
        match = re.search(r"<NewExternalIPAddress>([^<]*)</NewExternalIPAddress>", body)
        if not match:
            return None
        ip = match.group(1).strip()
        return ip if is_direct_public_ip(ip) else None


# ---------------------------------------------------------------------------
# 分享状态
# ---------------------------------------------------------------------------

_PAGE = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>分镜面板 · 本地素材服务</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#0b1120;color:#e5e7eb;font-family:"Microsoft YaHei",sans-serif}
.card{max-width:560px;padding:28px 32px;border-radius:16px;background:rgba(15,23,42,.88);
border:1px solid rgba(148,163,184,.25)}h1{font-size:20px;margin:0 0 10px}
p{color:#94a3b8;font-size:14px;line-height:1.7;margin:6px 0}code{color:#7dd3fc}</style></head>
<body><main class="card"><h1>分镜面板 · 本地素材服务正在运行</h1>
<p>请在 ComfyUI 分镜面板里点「上传素材」，面板会自动把素材交给本服务，再由服务器直接拉取。</p>
<p>这个页面不能手动下载文件：下载地址只在面板上传时临时生成。</p></main></body></html>"""


def _safe_name(name: str) -> str:
    base = os.path.basename(str(name or "").replace("\\", "/")).strip()
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", base)
    if base in ("", ".", ".."):
        base = "asset.bin"
    return base[:180]


def _content_disposition(filename: str) -> str:
    fallback = filename.encode("ascii", "ignore").decode("ascii")
    fallback = re.sub(r'[\\"/\r\n]', "_", fallback).strip() or "download"
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(filename)}"


class LocalShareState:
    def __init__(self, port: int, share_dir: Path):
        self.port = port
        self.share_dir = share_dir
        self.files = {}  # token -> {path, name, size, created}
        self.lock = threading.Lock()
        self.lan = []
        self.public_url = ""
        self.upnp = False
        self.upnp_client = None
        self.upnp_ext_port = None
        self.public_ip = ""
        self.stopped = threading.Event()

    def purge(self) -> None:
        now = time.time()
        stale = []
        with self.lock:
            for token, record in list(self.files.items()):
                if now - record["created"] > SHARE_TTL:
                    stale.append((token, record))
                    self.files.pop(token, None)
        for _token, record in stale:
            try:
                Path(record["path"]).unlink()
            except OSError:
                pass

    def add_file(self, name: str, size: int, write_body) -> dict:
        self.purge()
        token = secrets.token_urlsafe(12)
        safe = _safe_name(name)
        target = self.share_dir / f"{token}_{safe}"
        self.share_dir.mkdir(parents=True, exist_ok=True)
        record = {"token": token, "path": str(target), "name": safe, "size": size, "created": time.time()}
        with open(target, "wb") as fp:
            write_body(fp)
        with self.lock:
            self.files[token] = record
        return record

    def get_file(self, token: str):
        with self.lock:
            record = self.files.get(token)
        if not record:
            return None
        if time.time() - record["created"] > SHARE_TTL:
            with self.lock:
                self.files.pop(token, None)
            try:
                Path(record["path"]).unlink()
            except OSError:
                pass
            return None
        return record

    def base_urls(self) -> list:
        urls = []
        if self.public_url:
            urls.append(self.public_url)
        urls.extend(self.lan)
        return urls


class _ShareHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr, handler, state: LocalShareState):
        self.state = state
        super().__init__(addr, handler)


class _ShareHandler(BaseHTTPRequestHandler):
    server_version = "StoryboardLocalShare/1.0"
    protocol_version = "HTTP/1.1"
    server: _ShareHTTPServer

    def log_message(self, fmt, *args):  # 日志自己打，统一格式
        pass

    # -- CORS ---------------------------------------------------------------

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Filename, Range")
        # Chrome 的 Private Network Access / Local Network Access：公网页面访问本机回环需要这两个响应头
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Allow-Local-Network", "true")
        self.send_header("Access-Control-Max-Age", "600")

    def _json(self, code: int, data: dict, head: bool = False) -> None:
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if not head:
            self.wfile.write(payload)

    def _is_loopback(self) -> bool:
        host = str(self.client_address[0] or "")
        return host in LOOPBACK or host.startswith("::ffff:127.") or host.startswith("127.")

    # -- 路由 ---------------------------------------------------------------

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self):
        self._dispatch(head=True)

    def do_GET(self):
        self._dispatch(head=False)

    def _dispatch(self, head: bool) -> None:
        path = urlsplit(self.path).path
        if path in ("/favicon.ico",):
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/" or path == "/index.html":
            payload = _PAGE.encode("utf-8")
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if not head:
                self.wfile.write(payload)
            return
        if path == "/api/health":
            state = self.server.state
            self._json(
                200,
                {
                    "ok": True,
                    "app": APP_ID,
                    "version": APP_VERSION,
                    "port": state.port,
                    "lan": state.lan,
                    "public": state.public_url,
                    "upnp": state.upnp,
                    "public_ip": state.public_ip,
                    "admin": is_admin(),
                    "files": len(state.files),
                },
                head,
            )
            return
        if path.startswith("/dl/"):
            token = unquote(path[len("/dl/"):]).strip("/")
            record = self.server.state.get_file(token)
            if not record:
                self._json(404, {"ok": False, "message": "链接不存在或已过期"}, head)
                return
            self._serve_file(record, head)
            return
        self._json(404, {"ok": False, "message": "没有这个接口"}, head)

    def do_POST(self):
        path = urlsplit(self.path).path
        if path != "/api/put":
            self._json(404, {"ok": False, "message": "没有这个接口"})
            return
        if not self._is_loopback():
            self._json(403, {"ok": False, "message": "只允许本机上传"})
            return
        query = urlsplit(self.path).query
        name = ""
        for part in query.split("&"):
            key, _, value = part.partition("=")
            if key == "name":
                name = unquote(value)
                break
        if not name:
            name = unquote(self.headers.get("X-Filename") or "")
        if not name:
            self._json(400, {"ok": False, "message": "缺少素材文件名"})
            return
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            length = 0
        if length <= 0:
            self._json(411, {"ok": False, "message": "缺少 Content-Length"})
            return
        if length > MAX_FILE_SIZE:
            self._json(413, {"ok": False, "message": "单个素材超过 2GB"})
            return
        remaining = length

        def write_body(fp):
            nonlocal remaining
            while remaining > 0:
                chunk = self.rfile.read(min(512 * 1024, remaining))
                if not chunk:
                    raise OSError("上传中断")
                fp.write(chunk)
                remaining -= len(chunk)

        started = time.time()
        try:
            record = self.server.state.add_file(name, length, write_body)
        except Exception as error:  # noqa: BLE001
            self._json(500, {"ok": False, "message": f"保存失败：{error}"})
            return
        state = self.server.state
        urls = [f"{base.rstrip('/')}/dl/{quote(record['token'])}" for base in state.base_urls()]
        print(
            f"[{time.strftime('%H:%M:%S')}] 收到素材 {record['name']}（{_human_size(length)}，"
            f"{time.time() - started:.2f}s）",
            flush=True,
        )
        self._json(
            200,
            {
                "ok": True,
                "token": record["token"],
                "name": record["name"],
                "size": record["size"],
                "urls": urls,
            },
        )

    # -- 文件下载 -----------------------------------------------------------

    def _serve_file(self, record: dict, head: bool) -> None:
        path = record["path"]
        try:
            total = os.path.getsize(path)
            fp = open(path, "rb")
        except OSError:
            self._json(404, {"ok": False, "message": "文件已不存在"}, head)
            return
        start, end, status = 0, max(total - 1, 0), 200
        range_header = self.headers.get("Range")
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip()) if range_header else None
        if match and (match.group(1) or match.group(2)):
            if match.group(1):
                start = int(match.group(1))
                end = int(match.group(2)) if match.group(2) else total - 1
            else:
                start = max(total - int(match.group(2)), 0)
                end = total - 1
            if total == 0 or start >= total or start > end:
                fp.close()
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{total}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            status = 206
        length = max(end - start + 1, 0) if total else 0
        ip = self.client_address[0]
        if not head and not range_header:
            print(
                f"[{time.strftime('%H:%M:%S')}] 服务器 {ip} 拉取 {record['name']}（{_human_size(total)}）",
                flush=True,
            )
        sent = 0
        started = time.time()
        with fp:
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", mimetypes.guess_type(record["name"])[0] or "application/octet-stream")
            self.send_header("Content-Disposition", _content_disposition(record["name"]))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(length))
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
            self.end_headers()
            if head or length == 0:
                return
            fp.seek(start)
            remaining = length
            try:
                while remaining > 0:
                    chunk = fp.read(min(512 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    sent += len(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True
                print(
                    f"[{time.strftime('%H:%M:%S')}] 拉取中断 {record['name']}：{ip} 已收到 {_human_size(sent)} / {_human_size(total)}",
                    flush=True,
                )
                return
        if sent:
            elapsed = max(time.time() - started, 0.001)
            print(
                f"[{time.strftime('%H:%M:%S')}] 拉取完成 {record['name']} → {ip}（{_human_size(sent)}，"
                f"{_human_size(int(sent / elapsed))}/s）",
                flush=True,
            )


def _human_size(num: float) -> str:
    value = float(max(num, 0))
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{num} B"


# ---------------------------------------------------------------------------
# 启动 / 网络准备
# ---------------------------------------------------------------------------


def _start_http(state: LocalShareState, preferred: int, tries: int) -> int:
    for port in range(preferred, preferred + tries):
        if port > 65535:
            break
        try:
            httpd = _ShareHTTPServer(("0.0.0.0", port), _ShareHandler, state)
        except OSError:
            continue
        state.port = httpd.server_address[1]
        thread = threading.Thread(
            target=httpd.serve_forever, kwargs={"poll_interval": 0.2}, name="local-share", daemon=True
        )
        thread.start()
        return state.port
    raise OSError(f"端口 {preferred} 起连续 {tries} 个端口都被占用，请用 --port 换一个")


def _setup_network(state: LocalShareState, manual_public: str, no_upnp: bool) -> None:
    lan_ips = get_lan_ips()
    state.lan = [f"http://{ip}:{state.port}" for ip in lan_ips]
    if manual_public:
        state.public_url = manual_public.rstrip("/")
        print(f"外网地址（手动指定）：{state.public_url}", flush=True)
        return
    if is_admin():
        ok, msg = allow_firewall_port(state.port)
        print(
            f"已放行 Windows 防火墙入站 TCP {state.port}" if ok else f"防火墙放行失败：{msg}",
            flush=True,
        )
    else:
        print(
            "当前不是管理员权限：跳过防火墙放行。若远端服务器连不上，请右键「以管理员身份运行」启动本服务。",
            flush=True,
        )
    public_ip = get_public_ip()
    state.public_ip = public_ip or ""
    if public_ip:
        print(f"本机公网 IP：{public_ip}", flush=True)
        if is_cgnat(public_ip):
            print("公网 IP 属于运营商级 NAT（100.64.0.0/10），自动端口映射可能不可用，必要时用内网穿透。", flush=True)
    if no_upnp:
        if public_ip and not is_cgnat(public_ip):
            state.public_url = f"http://{public_ip}:{state.port}"
            print(f"未启用 UPnP；按公网 IP 直连地址：{state.public_url}（需路由器已转发该端口）", flush=True)
        return
    print("正在通过 UPnP 向路由器申请端口映射…", flush=True)
    upnp = UPnPClient()
    ok, ext_port, msg = upnp.add_port_mapping(
        lan_ips[0] if lan_ips else "127.0.0.1", state.port, state.port, description="StoryboardLocalShare"
    )
    if ok:
        state.upnp = True
        state.upnp_client = upnp
        state.upnp_ext_port = ext_port
        ext_ip = upnp.get_external_ip() or public_ip
        if ext_ip and not is_cgnat(ext_ip):
            state.public_url = f"http://{ext_ip}:{ext_port}"
            print(f"UPnP 映射成功：外网 {state.public_url} → 本机 {state.port}", flush=True)
        else:
            print(f"UPnP 映射成功（外部端口 {ext_port}），但没取到可用公网 IP", flush=True)
    else:
        print(f"UPnP 自动映射失败：{msg}", flush=True)
        if public_ip and not is_cgnat(public_ip):
            state.public_url = f"http://{public_ip}:{state.port}"
            print(f"退回按公网 IP 地址：{state.public_url}（需在路由器手动端口转发）", flush=True)


def _cleanup_thread(state: LocalShareState) -> None:
    while not state.stopped.wait(300):
        state.purge()


def _ensure_std_streams() -> None:
    """pythonw（开机自启无窗口）下 stdout / stderr 是 None，print 会直接报错，重定向到空设备。"""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


def main() -> int:
    _ensure_std_streams()
    parser = argparse.ArgumentParser(description="分镜面板 · 本地素材服务")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"默认 {DEFAULT_PORT}")
    parser.add_argument("--public-url", default="", help="手动指定面板/服务器访问本机的外网地址，如 https://xxx")
    parser.add_argument("--no-upnp", action="store_true", help="不尝试 UPnP 端口映射")
    parser.add_argument("--share-dir", default="", help="素材暂存目录（默认系统临时目录）")
    args = parser.parse_args()

    share_dir = Path(args.share_dir) if args.share_dir else Path(tempfile.gettempdir()) / "storyboard_local_share"
    try:
        if share_dir.exists():
            for item in share_dir.iterdir():
                if item.is_file():
                    try:
                        item.unlink()
                    except OSError:
                        pass
        share_dir.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        print(f"无法准备素材暂存目录 {share_dir}：{error}", flush=True)
        return 1

    state = LocalShareState(args.port, share_dir)
    try:
        port = _start_http(state, args.port, DEFAULT_PORT_TRIES)
    except OSError as error:
        print(f"启动失败：{error}", flush=True)
        return 1

    lan_ips = get_lan_ips()
    state.lan = [f"http://{ip}:{port}" for ip in lan_ips]
    print("=" * 64, flush=True)
    print("分镜面板 · 本地素材服务已启动", flush=True)
    print(f"本机监听：0.0.0.0:{port}（面板默认连接 http://127.0.0.1:{port}）", flush=True)
    for url in state.lan:
        print(f"内网地址：{url}", flush=True)
    print("浏览器页面里点「上传素材」即可：浏览器 → 本机，再由 ComfyUI 服务器直接拉取。", flush=True)
    print("关闭这个窗口（或 Ctrl+C）会停止服务。", flush=True)
    print("=" * 64, flush=True)

    network_thread = threading.Thread(
        target=_setup_network, args=(state, args.public_url, args.no_upnp), daemon=True
    )
    network_thread.start()
    threading.Thread(target=_cleanup_thread, args=(state,), daemon=True).start()

    try:
        while True:
            time.sleep(0.5)
    except KeyboardInterrupt:
        print("\n正在停止…", flush=True)
    finally:
        state.stopped.set()
        if state.upnp_client and state.upnp_ext_port:
            try:
                state.upnp_client.delete_port_mapping(state.upnp_ext_port)
            except Exception:
                pass
        state.purge()
    return 0


if __name__ == "__main__":
    sys.exit(main())
