"""分镜提示词面板（ComfyUI 自定义节点包）。

只提供前端侧边栏扩展：导入分镜手册（Markdown），解析成单元卡片，
再把提示词与档位参数写入当前工作流的对应节点。

安装时会把随包工作流（./workflows）复制到 ComfyUI 用户工作流目录，
同名文件已存在时跳过，避免覆盖用户改过的版本。

另外提供两个只读/下载型接口，用于补齐工作流缺失的模型文件：
  GET  /storyboard/models/status
  POST /storyboard/models/ensure

以及两个 git 更新接口（面板右上角的更新按钮用）：
  GET  /storyboard/update/status
  POST /storyboard/update/apply

本地素材服务（tools/local_share，解决浏览器上传素材慢）：
  POST /storyboard/assets/pull          服务器从用户本机服务直接拉素材进 input/
  GET  /storyboard/local-share/package  下载本地素材服务打包（zip）
"""

import asyncio
import concurrent.futures
import io
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
import uuid
import zipfile
from pathlib import Path

import folder_paths
from aiohttp import web
from server import PromptServer

WEB_DIRECTORY = "./web"

# 版本号：与 pyproject.toml 的 [project] version 保持一致，发版时一起改
__version__ = "0.53.87"

PLUGIN_DIR = Path(__file__).parent

LOGGER = logging.getLogger("StoryboardPanel")


class StoryboardRefRuleBridge:
    """参考图规则桥：素材加载窗口 → 规则窗 → 参考图条件节点。

    节点只做 IMAGE 透传，`rules` 文本框保存分镜面板的参考图规则；
    素材必须经这个节点才能接到 Ref2V 的 Picture 1-9。
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "rules": (
                    "STRING",
                    {
                        "multiline": True,
                        "default": "",
                        "tooltip": "分镜面板的参考图规则，会同步进 Plan 的共享前缀",
                    },
                ),
            },
            "optional": {f"image_{index}": ("IMAGE",) for index in range(1, 10)},
        }

    RETURN_TYPES = ("IMAGE",) * 9
    RETURN_NAMES = tuple(f"image_{index}" for index in range(1, 10))
    FUNCTION = "passthrough"
    CATEGORY = "storyboard"
    DESCRIPTION = "把素材接入参考图条件的必经节点，同时保存本批参考图规则；没接图的一路输出空值，Ref2V 会跳过。"

    def passthrough(self, rules="", **images):
        return tuple(images.get(f"image_{index}") for index in range(1, 10))


# 规则桥节点 + 前端扩展
NODE_CLASS_MAPPINGS = {"StoryboardRefRuleBridge": StoryboardRefRuleBridge}
NODE_DISPLAY_NAME_MAPPINGS = {"StoryboardRefRuleBridge": "参考图规则桥（Picture 1-9）"}

# 随包安装的配套工作流
BUNDLED_WORKFLOW_DIR = PLUGIN_DIR / "workflows"


def install_bundled_workflows():
    """把 ./workflows 里的工作流装进 ComfyUI 工作流列表；同名已存在则跳过。"""
    if not BUNDLED_WORKFLOW_DIR.is_dir():
        return []
    try:
        user_dir = Path(folder_paths.get_user_directory())
    except Exception:  # noqa: BLE001 - 老版本没有该接口时退回 base_path
        user_dir = Path(folder_paths.base_path) / "user"
    target_dir = user_dir / "default" / "workflows"
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
    except Exception as error:  # noqa: BLE001
        LOGGER.warning("[分镜面板] 无法创建工作流目录 %s：%s", target_dir, error)
        return []

    installed = []
    for source in sorted(BUNDLED_WORKFLOW_DIR.glob("*.json")):
        target = target_dir / source.name
        if target.exists():
            continue
        try:
            shutil.copy2(source, target)
            installed.append(source.name)
        except Exception as error:  # noqa: BLE001
            LOGGER.warning("[分镜面板] 工作流安装失败 %s：%s", source.name, error)
    if installed:
        LOGGER.info("[分镜面板] 已安装配套工作流：%s", "、".join(installed))
    return installed


INSTALLED_WORKFLOWS = install_bundled_workflows()

# 只允许下载这里登记过的文件，避免任意 URL 写入。
# aliases：工作流里常见的等价文件名片段，命中后前端会改指向 name。
MODEL_MANIFEST = [
    {
        "name": "minimax_h3_turbo_v4_step600_ema.safetensors",
        "folder": "loras",
        "url": "https://huggingface.co/larryvrh/MiniMax-H3-Turbo-Lora/resolve/main/minimax_h3_turbo_v4_step600_ema.safetensors",
        "size_mb": 800,
        "aliases": ["lightx2v_turbo", "fl2x_", "fl2x-"],
    },
]


def _model_roots(folder):
    roots = folder_paths.get_folder_paths(folder)
    if roots:
        return [Path(root) for root in roots]
    return [Path(folder_paths.models_dir) / folder]


def _target_path(folder, name):
    return _model_roots(folder)[0] / name


def _find_model(folder, name):
    for root in _model_roots(folder):
        path = root / name
        if path.is_file() and path.stat().st_size > 0:
            return path
    return None


def _model_status():
    items = []
    for item in MODEL_MANIFEST:
        found = _find_model(item["folder"], item["name"])
        items.append(
            {
                **item,
                "exists": found is not None,
                "path": str(found or _target_path(item["folder"], item["name"])),
            }
        )
    return items


def _lora_files():
    """列出所有 loras 目录下的文件（相对路径），供前端判断引用的文件是否已存在。"""
    files = set()
    for root in _model_roots("loras"):
        if not root.is_dir():
            continue
        for path in root.rglob("*.safetensors"):
            try:
                files.add(path.relative_to(root).as_posix())
            except ValueError:
                files.add(path.name)
    return sorted(files)


def _download(item):
    path = _target_path(item["folder"], item["name"])
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".part")
    request = urllib.request.Request(
        item["url"], headers={"User-Agent": "ComfyUI-StoryboardPanel/1.0"}
    )
    with urllib.request.urlopen(request, timeout=120) as response, open(tmp, "wb") as handle:
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            handle.write(chunk)
    os.replace(tmp, path)
    return path.stat().st_size


@PromptServer.instance.routes.get("/storyboard/models/status")
async def storyboard_models_status(request):
    return web.json_response({"items": _model_status(), "loras": _lora_files()})


@PromptServer.instance.routes.get("/storyboard/version")
async def storyboard_version(request):
    return web.json_response({"version": __version__})


@PromptServer.instance.routes.post("/storyboard/models/ensure")
async def storyboard_models_ensure(request):
    results = []
    for item in _model_status():
        if item["exists"]:
            results.append({**item, "status": "skipped"})
            continue
        try:
            size = await asyncio.to_thread(_download, item)
            results.append({**item, "exists": True, "status": "downloaded", "bytes": size})
        except Exception as error:  # noqa: BLE001 - 网络错误要原样报给前端
            results.append({**item, "status": "error", "error": str(error)})
    return web.json_response({"items": results})


# ---------- 面板内更新（只动插件自己的目录，来源是仓库 origin） ----------

def _git(args, timeout=90):
    """在插件目录里执行 git；禁用交互，没凭据时直接失败而不是卡住。"""
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}
    return subprocess.run(
        ["git", "-C", str(PLUGIN_DIR), *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        env=env,
    )


def _update_status():
    if not (PLUGIN_DIR / ".git").exists():
        return {"ok": False, "git": False, "message": "当前不是 git 安装（zip 装的），无法自动更新"}
    try:
        fetch = _git(["fetch", "--quiet"])
        if fetch.returncode != 0:
            return {
                "ok": False,
                "git": True,
                "message": (fetch.stderr or fetch.stdout or "拉取远端失败").strip()[:300],
            }
        head = _git(["rev-parse", "--short", "HEAD"]).stdout.strip()
        counts = _git(["rev-list", "--left-right", "--count", "HEAD...@{u}"]).stdout.split()
        ahead, behind = (int(counts[0]), int(counts[1])) if len(counts) == 2 else (0, 0)
        # 只有「已跟踪文件被改 / 被删」才阻止更新；新增文件（A）、残留旧 js、__pycache__ 都不算，
        # 否则给仓库加个 .gitattributes 之类的新文件就永远更新不了
        dirty_out = _git(["status", "--porcelain", "--untracked-files=no"]).stdout.strip()
        dirty_files = []
        for line in dirty_out.splitlines():
            if not line.strip() or len(line) < 4:
                continue
            code = line[:2]
            if "M" in code or "D" in code or "R" in code:
                dirty_files.append(line[3:].strip())
        untracked_out = _git(["status", "--porcelain", "--untracked-files=normal"]).stdout
        untracked = [
            line[3:].strip()
            for line in untracked_out.splitlines()
            if line.startswith("?? ") and line.strip()
        ]
        return {
            "ok": True,
            "git": True,
            "head": head,
            "ahead": ahead,
            "behind": behind,
            "dirty": bool(dirty_files),
            "dirtyFiles": dirty_files,
            "untracked": untracked,
        }
    except FileNotFoundError:
        return {"ok": False, "git": False, "message": "服务器没有安装 git"}
    except subprocess.TimeoutExpired:
        return {"ok": False, "git": True, "message": "git 超时（检查服务器到 GitHub 的网络）"}
    except Exception as error:  # noqa: BLE001 - 原样报给前端
        return {"ok": False, "git": True, "message": str(error)[:300]}


def _tracked_web_names():
    out = _git(["ls-files", "web"]).stdout
    return {Path(line.strip()).name for line in out.splitlines() if line.strip()}


def _drop_stale_web_js():
    """删掉 web 下不在 git 里的旧入口。

    入口文件升级时会改名（storyboard_panel_v539.js → v540），旧文件如果
    没被 git 跟踪就会一直留着，两个入口同时加载会让面板注册两次。
    """
    web_dir = PLUGIN_DIR / "web"
    if not web_dir.is_dir():
        return []
    tracked = _tracked_web_names()
    removed = []
    for item in web_dir.glob("storyboard_panel*.js"):
        if item.name in tracked:
            continue
        try:
            item.unlink()
            removed.append(item.name)
        except Exception:  # noqa: BLE001 - 删不掉就留着，不影响本次更新
            pass
    return removed


def _update_apply():
    status = _update_status()
    if not status.get("ok"):
        return {"ok": False, "message": status.get("message", "无法检查更新")}
    # 先看有没有新提交：已经是最新就直接回「已是最新」，不再被本地改动拦住
    if not status.get("behind"):
        removed = _drop_stale_web_js()
        note = ""
        if status.get("dirty"):
            files = "、".join(status.get("dirtyFiles", [])[:5]) or "工作区文件"
            note = f"；本地有改动（{files}），不影响当前版本"
        return {
            "ok": True,
            "changed": [],
            "removed": removed,
            "message": f"已是最新版本（{status.get('head')}）" + (f"，已清理旧入口 {len(removed)} 个" if removed else "") + note,
        }
    if status.get("dirty"):
        files = "、".join(status.get("dirtyFiles", [])[:5]) or "工作区文件"
        return {
            "ok": False,
            "message": f"这些文件被改过：{files}。在插件目录执行 git checkout -- . 后再更新",
        }
    before = _git(["rev-parse", "HEAD"]).stdout.strip()
    pull = _git(["pull", "--ff-only"])
    if pull.returncode != 0:
        return {"ok": False, "message": (pull.stderr or pull.stdout or "git pull 失败").strip()[:300]}
    after = _git(["rev-parse", "HEAD"]).stdout.strip()
    changed = [line.strip() for line in _git(["diff", "--name-only", before, after]).stdout.splitlines() if line.strip()]
    removed = _drop_stale_web_js()
    return {
        "ok": True,
        "before": before[:7],
        "after": after[:7],
        "changed": changed,
        "removed": removed,
        "restart": "__init__.py" in changed,
        "message": f"已更新 {before[:7]} → {after[:7]}" + (f"，清理旧入口 {len(removed)} 个" if removed else ""),
    }


@PromptServer.instance.routes.get("/storyboard/update/status")
async def storyboard_update_status(request):
    return web.json_response(await asyncio.to_thread(_update_status))


@PromptServer.instance.routes.post("/storyboard/update/apply")
async def storyboard_update_apply(request):
    return web.json_response(await asyncio.to_thread(_update_apply))


VIDEO_SUFFIXES = {".mp4", ".webm", ".mov", ".mkv", ".m4v"}


def _folder_root(kind):
    if kind == "input":
        return Path(folder_paths.get_input_directory())
    if kind == "temp":
        return Path(folder_paths.get_temp_directory())
    return Path(folder_paths.get_output_directory())


def _inside(root, relative):
    """把相对路径限制在 root 内，防止路径穿越。"""
    try:
        target = (root / relative).resolve()
        target.relative_to(root.resolve())
    except (ValueError, OSError):
        return None
    return target


def _find_storyboard_video(folder, filename):
    """先精确找；云端可能给文件名加了 _hash_时间 后缀，再按最长前缀兜底。"""
    exact = _inside(folder, filename)
    if exact and exact.is_file():
        return exact
    if not folder.is_dir():
        return None
    stem = Path(filename).stem
    candidates = []
    for item in folder.iterdir():
        if not item.is_file() or item.suffix.lower() not in VIDEO_SUFFIXES:
            continue
        name = item.stem
        if name == stem or name.startswith(stem) or stem.startswith(name):
            candidates.append(item)
    if not candidates:
        return None
    candidates.sort(key=lambda path: path.stat().st_mtime, reverse=True)
    return candidates[0]


@PromptServer.instance.routes.post("/storyboard/ref-video")
async def storyboard_ref_video(request):
    """把上一镜视频放进 input/storyboard_ref，供 VHS_LoadVideo 读取。

    Compshare 这类环境的 output 可能被云存储清理，或者 VHS 不认
    `[output]` 前缀；给 input 里放一份副本最稳。找不到文件就返回失败，
    面板会跳过接续而不是中断整批自动模式。
    """
    try:
        data = await request.json()
    except Exception:  # noqa: BLE001 - 请求体异常按缺参处理
        data = {}
    filename = str(data.get("filename") or "").strip()
    subfolder = str(data.get("subfolder") or "").strip()
    kind = str(data.get("type") or "output").strip()
    if not filename:
        return web.json_response({"ok": False, "message": "缺少视频文件名"})
    root = _folder_root(kind)
    folder = _inside(root, subfolder) if subfolder else root.resolve()
    if folder is None:
        return web.json_response({"ok": False, "message": "子目录不合法"})
    source = _find_storyboard_video(folder, filename)
    if source is None:
        return web.json_response({"ok": False, "message": "视频文件不在服务器上（可能已被清理）"})
    # 必须放 input 根目录：VHS_LoadVideo 的 video 是下拉框，子目录不在候选列表里
    input_dir = Path(folder_paths.get_input_directory())
    target = input_dir / f"sb_{source.name}"
    try:
        if not target.is_file() or target.stat().st_size == 0:
            try:
                os.link(source, target)  # 同盘硬链接，不占额外空间
            except Exception:  # noqa: BLE001 - 跨盘时退回复制
                shutil.copy2(source, target)
    except Exception as error:  # noqa: BLE001
        return web.json_response({"ok": False, "message": f"转存视频失败：{error}"})
    return web.json_response({"ok": True, "name": target.name, "source": source.name})


# ---------------- Ref2VA 关键帧锚点：服务器 ffmpeg 自动抽帧 ----------------

_KEYFRAME_ROLE_RE = re.compile(r"[^A-Za-z0-9_-]+")
_KEYFRAME_ROLES = {"first", "last", "keyframe"}


def _safe_keyframe_role(role):
    text = _KEYFRAME_ROLE_RE.sub("_", str(role or "").strip().lower()).strip("_")
    return text if text in _KEYFRAME_ROLES else "keyframe"


def _extract_video_frame(source, target, frame_idx=None, time_sec=None, tail=False):
    """用 ffmpeg 从视频抽一帧保存到 target。返回 (ok, message)。

    tail=True：抽最后 1 秒并 reverse，取到的第一帧就是源视频的最后一帧（用于 prev_tail）。
    """
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return False, "服务器没有安装 ffmpeg，无法自动抽帧"
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        return False, f"无法创建关键帧目录：{error}"
    temp_target = target.with_name(f".{target.stem}.{uuid.uuid4().hex[:6]}.png")
    if tail:
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-sseof",
            "-1",
            "-i",
            str(source),
            "-vf",
            "reverse",
            "-frames:v",
            "1",
            "-f",
            "image2",
            str(temp_target),
        ]
    elif frame_idx is not None:
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(source),
            "-vf",
            f"select=eq(n\\,{int(frame_idx)})",
            "-frames:v",
            "1",
            "-f",
            "image2",
            str(temp_target),
        ]
    else:
        at = max(0.0, float(time_sec or 0))
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            f"{at:.3f}",
            "-i",
            str(source),
            "-frames:v",
            "1",
            "-f",
            "image2",
            str(temp_target),
        ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired:
        _safe_unlink(temp_target)
        return False, "ffmpeg 抽帧超时"
    except Exception as error:  # noqa: BLE001
        _safe_unlink(temp_target)
        return False, f"ffmpeg 运行失败：{error}"
    if proc.returncode != 0 or not temp_target.is_file() or temp_target.stat().st_size == 0:
        _safe_unlink(temp_target)
        lines = (proc.stderr or proc.stdout or "").strip().splitlines()
        detail = lines[-1][:200] if lines else ""
        return False, f"ffmpeg 抽帧失败{('：' + detail) if detail else ''}"
    try:
        os.replace(temp_target, target)
    except OSError as error:
        _safe_unlink(temp_target)
        return False, f"关键帧写入失败：{error}"
    return True, ""


@PromptServer.instance.routes.post("/storyboard/keyframe/extract")
async def storyboard_keyframe_extract(request):
    """从上一段成片抽关键帧到 input/keyframes/KF_<shot>_<role>.png。

    只允许读取 ComfyUI 的 input / output / temp 目录（沿用 _inside 白名单限制），
    不接受任意绝对路径，避免被当成服务器文件读取接口。
    """
    try:
        data = await request.json()
    except Exception:  # noqa: BLE001 - 请求体异常按缺参处理
        data = {}
    if not isinstance(data, dict):
        data = {}
    filename = str(data.get("filename") or "").strip()
    if not filename:
        return web.json_response({"ok": False, "message": "缺少上一段成片文件名"}, status=400)
    if Path(filename).suffix.lower() not in VIDEO_SUFFIXES:
        return web.json_response({"ok": False, "message": "只允许从视频文件抽帧"}, status=400)
    kind = str(data.get("type") or "output").strip() or "output"
    if kind not in ("input", "output", "temp"):
        return web.json_response({"ok": False, "message": "视频目录类型不合法"}, status=400)
    root = _folder_root(kind)
    subfolder = str(data.get("subfolder") or "").strip()
    folder = _inside(root, subfolder) if subfolder else root.resolve()
    if folder is None or not folder.is_dir():
        return web.json_response({"ok": False, "message": "视频子目录不合法"}, status=400)
    source = _find_storyboard_video(folder, filename)
    if source is None:
        return web.json_response(
            {
                "ok": False,
                "code": "video_missing",
                "message": f"上一段成片不在服务器上（可能已被清理）：{filename}",
            }
        )
    role = _safe_keyframe_role(data.get("role"))
    source_kind = str(data.get("source") or "").strip().lower()
    # prev_tail 的语义是「上一段成片的最后一帧」，不是源视频第 0 帧
    extract_tail = source_kind == "prev_tail"
    try:
        shot = int(data.get("shot")) if data.get("shot") not in (None, "") else 0
    except (TypeError, ValueError):
        shot = 0
    if shot > 0:
        shot_label = str(shot)
    else:
        # 没传镜号时用单元号兜底，保证文件名稳定且不含路径字符
        shot_label = _KEYFRAME_ROLE_RE.sub("_", str(data.get("unit") or "").strip()).strip("_") or "0"
    raw_frame = data.get("frameIdx")
    frame_idx = None
    if raw_frame not in (None, ""):
        try:
            frame_idx = int(raw_frame)
        except (TypeError, ValueError):
            return web.json_response({"ok": False, "message": "frameIdx 不是整数"}, status=400)
        if frame_idx < 0:
            return web.json_response({"ok": False, "message": "frameIdx 不能为负数"}, status=400)
        if frame_idx > 100000:
            return web.json_response({"ok": False, "message": "frameIdx 超出合理范围"}, status=400)
    time_sec = 0.0
    try:
        if data.get("timeSec") not in (None, ""):
            time_sec = max(0.0, float(data.get("timeSec")))
    except (TypeError, ValueError):
        time_sec = 0.0
    if frame_idx is None:
        frame_idx = int(round(time_sec * 24))
    # 同一镜同一 role 有多张关键帧时前端传 variant（如 f48），避免文件名互相覆盖
    variant = _KEYFRAME_ROLE_RE.sub("_", str(data.get("variant") or "").strip()).strip("_")
    suffix = f"_{variant}" if variant else ""
    out_name = f"KF_{shot_label}_{role}{suffix}.png"
    target = Path(folder_paths.get_input_directory()) / "keyframes" / out_name
    ok, message = await asyncio.to_thread(_extract_video_frame, source, target, frame_idx, time_sec, extract_tail)
    if not ok:
        code = "ffmpeg_missing" if "ffmpeg" in message and "没有安装" in message else "extract_failed"
        return web.json_response({"ok": False, "code": code, "message": message})
    relative = f"keyframes/{out_name}"
    LOGGER.info(
        "[分镜面板] 关键帧抽帧：%s %s -> %s",
        source.name,
        "尾帧" if extract_tail else f"第 {frame_idx} 帧",
        relative,
    )
    return web.json_response(
        {
            "ok": True,
            "name": relative,
            "file": out_name,
            "frameIdx": frame_idx,
            "timeSec": time_sec,
            "role": role,
            "shot": shot,
            "source": source.name,
            "sourceKind": source_kind,
            "tail": extract_tail,
        }
    )


# ---------------- 本地素材服务：服务器直接从用户电脑拉取素材 ----------------
#
# 浏览器把素材 POST 到远端服务器经常要过云网关，很慢。
# 面板点「上传素材」时先交给运行在用户本机的 local_share 服务，
# 再由这里按面板给的临时地址，把素材流式拉进 input/（失败的文件面板会自动回退浏览器直传）。

_PULL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_PULL_EXT = {
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff",
    ".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".aif", ".aiff",
}
_PULL_TIMEOUT = 15
_PULL_CHUNK = 512 * 1024
_PULL_MAX_ITEMS = 64


def _safe_pull_name(name):
    """只取文件名本体，且限制成素材扩展名，避免路径穿越 / 乱写文件。"""
    base = os.path.basename(str(name or "").replace("\\", "/")).strip()
    if not base or base.startswith("."):
        return ""
    if Path(base).suffix.lower() not in _PULL_EXT:
        return ""
    return base


def _pull_one(url, target, expect_size=None, timeout=_PULL_TIMEOUT):
    request = urllib.request.Request(url, headers={"User-Agent": "StoryboardPanel-LocalPull/1.0"})
    temp = target.with_name(f".{target.name}.{uuid.uuid4().hex[:6]}.part")
    size = 0
    try:
        with _PULL_OPENER.open(request, timeout=timeout) as response:
            declared = str(response.headers.get("Content-Length") or "").strip()
            with open(temp, "wb") as fp:
                while True:
                    chunk = response.read(_PULL_CHUNK)
                    if not chunk:
                        break
                    fp.write(chunk)
                    size += len(chunk)
        if expect_size and size != expect_size:
            raise ValueError(f"大小不一致（收到 {size}，应为 {expect_size}）")
        if declared.isdigit() and int(declared) != size:
            raise ValueError(f"传输不完整（收到 {size}，声明 {declared}）")
        os.replace(temp, target)
        return size
    except Exception:
        try:
            temp.unlink()
        except OSError:
            pass
        raise


def _pull_asset_item(item):
    raw_name = str(item.get("name") or "")
    name = _safe_pull_name(raw_name)
    if not name:
        return {"name": raw_name, "ok": False, "error": "文件名不合法"}
    urls = item.get("urls") if isinstance(item.get("urls"), list) else []
    if not urls:
        return {"name": name, "ok": False, "error": "没有可用地址"}
    expect_size = None
    try:
        if item.get("size"):
            expect_size = int(item.get("size"))
    except (TypeError, ValueError):
        expect_size = None
    target = Path(folder_paths.get_input_directory()) / name
    # input 里已经有同名同大小的文件：直接沿用，不重复拉
    try:
        if expect_size and target.is_file() and target.stat().st_size == expect_size:
            return {"name": name, "ok": True, "size": expect_size, "reused": True}
    except OSError:
        pass
    errors = []
    for url in urls:
        url = str(url or "").strip()
        if not url.lower().startswith(("http://", "https://")):
            continue
        try:
            size = _pull_one(url, target, expect_size)
            return {"name": name, "ok": True, "size": size, "url": url}
        except Exception as error:  # noqa: BLE001 - 下一个地址继续尝试
            errors.append(f"{error}")
    return {"name": name, "ok": False, "error": "；".join(errors[:2]) or "没有可用地址"}


def _pull_assets(items):
    items = [item for item in items if isinstance(item, dict)][:_PULL_MAX_ITEMS]
    if not items:
        return []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(_pull_asset_item, items))


@PromptServer.instance.routes.post("/storyboard/assets/pull")
async def storyboard_assets_pull(request):
    """面板把用户本机 local_share 的临时下载地址发来，服务器并发拉进 input/。"""
    try:
        data = await request.json()
    except Exception:  # noqa: BLE001
        data = {}
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        return web.json_response({"ok": False, "message": "缺少要拉取的素材列表"}, status=400)
    results = await asyncio.to_thread(_pull_assets, items)
    pulled = sum(1 for item in results if item.get("ok"))
    return web.json_response({"ok": True, "results": results, "pulled": pulled, "total": len(results)})


_LOCAL_SHARE_DIR = PLUGIN_DIR / "tools" / "local_share"


@PromptServer.instance.routes.get("/storyboard/local-share/package")
async def storyboard_local_share_package(request):
    """把本地素材服务打包成 zip，浏览器下载后解压双击 bat 即可。"""
    folder = _LOCAL_SHARE_DIR
    if not folder.is_dir():
        return web.json_response({"ok": False, "message": "插件里没有 tools/local_share 目录"}, status=404)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as bundle:
        for path in sorted(folder.rglob("*")):
            if not path.is_file() or "__pycache__" in path.parts or path.suffix.lower() == ".pyc":
                continue
            bundle.write(path, f"local_share/{path.relative_to(folder).as_posix()}")
    return web.Response(
        body=buffer.getvalue(),
        content_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="storyboard_local_share.zip"',
            "Cache-Control": "no-store",
        },
    )


# ---------------- 输出目录成片清单：面板回填「已生成成片」 ----------------


def _scan_output_videos(limit):
    """扫描 output 目录最近的视频文件（最多两层子目录），按修改时间倒序。"""
    root = Path(folder_paths.get_output_directory())
    items = []
    if root.is_dir():
        for dirpath, dirnames, filenames in os.walk(root):
            rel_dir = Path(dirpath).relative_to(root)
            depth = len(rel_dir.parts)
            if depth >= 2:
                dirnames[:] = []
            else:
                dirnames[:] = [name for name in dirnames if not name.startswith(".")]
            for filename in filenames:
                if Path(filename).suffix.lower() not in VIDEO_SUFFIXES:
                    continue
                full = os.path.join(dirpath, filename)
                try:
                    stat = os.stat(full)
                except OSError:
                    continue
                subfolder = "" if rel_dir == Path(".") else rel_dir.as_posix()
                items.append(
                    {
                        "filename": filename,
                        "subfolder": subfolder,
                        "type": "output",
                        "mtime": stat.st_mtime,
                        "size": stat.st_size,
                    }
                )
    items.sort(key=lambda item: item["mtime"], reverse=True)
    return items[:limit], len(items)


# H3 计划链式工作流每段落盘，插件有两套目录布局：
#   旧布局：output/h3_chains/<run_name>/segments/clip_0001.<rev>.mp4
#   新布局：output/h3_chains/<run_name>/generation/clips/clip_0001.<rev>.mp4（状态在 .h3/ 下）
# 当前生效的分段记录在 checkpoints/clip_XXXX.json 指针里（format=h3_chain_segment_v3），
# 指向 segment.id 与 segment.segment；旧版没有指针时退回扫目录 + plan.json 的 shots 顺序。
_CHAIN_SEGMENT_RE = re.compile(r"^clip_(\d{4,})(?:[._-](.+))?\.(?:mp4|webm|mov|mkv|m4v)$", re.I)
_HEX32_RE = re.compile(r"^[0-9a-fA-F]{32}$")
_CHAIN_POINTER_RE = re.compile(r"^clip_(\d{4,})\.json$", re.I)
_CHAIN_PLAN_FILES = (
    ("plan.json",),
    (".h3", "plan.json"),
)
_CHAIN_SEGMENT_DIRS = (
    ("segments",),
    ("clips",),
    ("generation", "clips"),
    (".h3", "segments"),
    (".h3", "clips"),
    (".h3", "generation", "clips"),
)
_CHAIN_BRANCH_DIRS = (
    ("branches",),
    (".h3", "branches"),
)


def _chain_branch_dirs(run_dir):
    branches = []
    for rel in _CHAIN_BRANCH_DIRS:
        root = run_dir.joinpath(*rel)
        if not root.is_dir():
            continue
        try:
            for child in root.iterdir():
                if child.is_dir():
                    branches.append(child)
        except OSError:
            continue
    return branches


def _chain_plan_ids(run_dir):
    """读 run 目录 plan.json，返回 {1-based 镜号: 分镜 id}。"""
    main_files = [run_dir.joinpath(*rel) for rel in _CHAIN_PLAN_FILES]
    branch_files = [child / "plan.json" for child in _chain_branch_dirs(run_dir)]
    for plan_file in main_files + branch_files:
        if not plan_file.is_file():
            continue
        try:
            with open(plan_file, "r", encoding="utf-8") as fh:
                plan = json.load(fh)
        except Exception:
            continue
        if not isinstance(plan, dict):
            continue
        ids = {}
        for doc in (plan, plan.get("editor_plan")):
            shots = doc.get("shots") if isinstance(doc, dict) else None
            if not isinstance(shots, list):
                continue
            for index, shot in enumerate(shots, start=1):
                if index in ids:
                    continue
                if isinstance(shot, dict) and shot.get("id"):
                    ids[index] = str(shot["id"])
        if ids:
            return ids
    return {}


def _resolve_chain_media(value, run_dir, output_root):
    """把元数据里的分段路径解析成本机文件：先按相对 output 根目录，再按 run 目录常见子目录。"""
    raw = str(value or "").strip()
    if not raw:
        return None
    rel = raw.replace("\\", "/")
    path = Path(rel)
    candidates = [path] if path.is_absolute() else [output_root / path]
    name = path.name
    if name:
        for sub in _CHAIN_SEGMENT_DIRS:
            candidates.append(run_dir.joinpath(*sub) / name)
        for branch in _chain_branch_dirs(run_dir):
            for sub in (("segments",), ("clips",), ("generation", "clips")):
                candidates.append(branch.joinpath(*sub) / name)
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    return None


def _chain_pointer_segments(run_dir, output_root):
    """从 checkpoints/clip_XXXX.json 指针拿到每镜当前生效的分段：{镜号: (文件, 分镜 id)}。"""
    found = {}
    ckpt_dirs = []
    for base in (run_dir, run_dir / ".h3"):
        candidate = base / "checkpoints"
        if candidate.is_dir():
            ckpt_dirs.append(candidate)
    for branch in _chain_branch_dirs(run_dir):
        candidate = branch / "checkpoints"
        if candidate.is_dir():
            ckpt_dirs.append(candidate)
    for ckpt_dir in ckpt_dirs:
        try:
            names = os.listdir(ckpt_dir)
        except OSError:
            continue
        for filename in names:
            match = _CHAIN_POINTER_RE.match(filename)
            if not match:
                continue
            try:
                with open(ckpt_dir / filename, "r", encoding="utf-8") as fh:
                    doc = json.load(fh)
            except Exception:
                continue
            if not isinstance(doc, dict):
                continue
            seg = doc.get("segment")
            if not isinstance(seg, dict):
                continue
            full = _resolve_chain_media(seg.get("segment"), run_dir, output_root)
            if full is None:
                continue
            try:
                index = int(seg.get("index") or match.group(1))
            except (TypeError, ValueError):
                index = int(match.group(1))
            found[index] = (full, str(seg.get("id") or "").strip())
    return found


def _chain_dir_segments(run_dir, plan_ids):
    """扫常见分段目录（旧版没有指针文件时用）：同一镜取修改时间最新的一个。"""
    seg_dirs = []
    for rel in _CHAIN_SEGMENT_DIRS:
        candidate = run_dir.joinpath(*rel)
        if candidate.is_dir():
            seg_dirs.append(candidate)
    for branch in _chain_branch_dirs(run_dir):
        for rel in (("segments",), ("clips",), ("generation", "clips")):
            candidate = branch.joinpath(*rel)
            if candidate.is_dir():
                seg_dirs.append(candidate)
    found = {}
    for seg_dir in seg_dirs:
        try:
            names = os.listdir(seg_dir)
        except OSError:
            continue
        for filename in names:
            match = _CHAIN_SEGMENT_RE.match(filename)
            if not match:
                continue
            full = seg_dir / filename
            try:
                if not full.is_file():
                    continue
                mtime = full.stat().st_mtime
            except OSError:
                continue
            index = int(match.group(1))
            tail = (match.group(2) or "").strip()
            shot_id = plan_ids.get(index) or ""
            if not shot_id and tail and not _HEX32_RE.match(tail):
                shot_id = tail
            previous = found.get(index)
            if previous is not None and previous[2] >= mtime:
                continue
            found[index] = (full, shot_id, mtime)
    return found


def _scan_h3_run(run_dir, output_root, root_resolved):
    """扫一个 run 目录，返回已保存分段的条目（带 shotId / chainIndex）。"""
    plan_ids = _chain_plan_ids(run_dir)
    merged = {}
    # 指针文件优先：它指向当前生效的分段，旧版本残留/重跑产生的新版本都能分清
    for index, (full, shot_id) in _chain_pointer_segments(run_dir, output_root).items():
        merged[index] = (full, shot_id or plan_ids.get(index) or "")
    # 没有指针的（旧版插件）退回扫目录
    for index, (full, shot_id, _mtime) in _chain_dir_segments(run_dir, plan_ids).items():
        if index in merged:
            continue
        merged[index] = (full, shot_id)
    items = []
    for index, (full, shot_id) in merged.items():
        try:
            if not full.is_file():
                continue
            stat = full.stat()
        except OSError:
            continue
        try:
            rel = full.resolve().relative_to(root_resolved)
        except (OSError, ValueError):
            try:
                rel = Path("h3_chains") / run_dir.name / full.relative_to(run_dir)
            except ValueError:
                continue
        subfolder = rel.parent.as_posix()
        items.append(
            {
                "filename": rel.name,
                "subfolder": "" if subfolder == "." else subfolder,
                "type": "output",
                "mtime": stat.st_mtime,
                "size": stat.st_size,
                "shotId": shot_id,
                "chain": True,
                "runName": run_dir.name,
                "chainIndex": index,
            }
        )
    return items


def _scan_h3_chain_segments(run_name, limit):
    """扫描 h3_chains/<run_name> 里当前 run 已保存的分段视频（带分镜 id 供面板按镜回填）。"""
    output_root = Path(folder_paths.get_output_directory())
    root = output_root / "h3_chains"
    if not root.is_dir():
        return []
    if run_name:
        target = root / run_name
        runs = [target] if target.is_dir() else []
    else:
        try:
            runs = [item for item in root.iterdir() if item.is_dir()]
        except OSError:
            runs = []
    try:
        root_resolved = output_root.resolve()
    except OSError:
        root_resolved = output_root
    items = []
    for run_dir in runs:
        try:
            items.extend(_scan_h3_run(run_dir, output_root, root_resolved))
        except Exception:  # 某个 run 目录文件异常不能影响其它 run / 普通输出扫描
            LOGGER.exception("扫描 H3 链式分段失败：%s", run_dir)
            continue
    items.sort(key=lambda item: item["mtime"], reverse=True)
    return items[:limit]


@PromptServer.instance.routes.get("/storyboard/outputs")
async def storyboard_outputs(request):
    """列出最近的成片：普通 output 视频（按 D001_ 前缀）+ H3 链式分段（带 shotId）。"""
    try:
        limit = int(request.rel_url.query.get("limit", "2000"))
    except (TypeError, ValueError):
        limit = 2000
    limit = max(1, min(limit, 5000))
    run_name = str(request.rel_url.query.get("chain_run", "") or "").strip().strip("/\\")
    if run_name and (".." in run_name or "/" in run_name or "\\" in run_name):
        return web.json_response({"ok": False, "message": "chain_run 不合法"}, status=400)
    items, total = await asyncio.to_thread(_scan_output_videos, limit)
    chain_items = []
    if run_name:
        try:
            chain_items = await asyncio.to_thread(_scan_h3_chain_segments, run_name, limit)
        except Exception:
            LOGGER.exception("扫描 H3 链式分段失败")
            chain_items = []
        if not chain_items:
            # run 名对应的目录不存在（名字被改过 / 插件版本不同）时退回扫全部 run，
            # 由前端按 shotId / 批次时间窗对齐
            try:
                root = Path(folder_paths.get_output_directory()) / "h3_chains"
                if root.is_dir() and not (root / run_name).is_dir():
                    chain_items = await asyncio.to_thread(_scan_h3_chain_segments, "", limit)
            except Exception:
                LOGGER.exception("扫描 H3 链式分段（全部 run）失败")
                chain_items = []
    if chain_items:
        items = sorted(chain_items + items, key=lambda item: item.get("mtime", 0), reverse=True)
        total += len(chain_items)
    return web.json_response(
        {
            "ok": True,
            "items": items[:limit],
            "total": total,
            # 新版后端标记：前端用它识别「前端已更新但后端还没重启」的情况
            "chainScan": True,
            "chainRun": run_name,
            "chainCount": len(chain_items),
        }
    )


# ---------------- 批量下载：后台打包 + 进度轮询 ----------------

# 打包任务表：job_id -> {state, total, done, added, missing, size, name, target, error}
_BATCH_JOBS = {}
_BATCH_JOB_TTL = 2 * 3600


def _batch_tmp_dir():
    return Path(folder_paths.get_temp_directory())


def _safe_unlink(path):
    try:
        Path(path).unlink()
    except OSError:
        pass


def _cleanup_batch_files(keep_name=None, max_age=1800):
    """清掉上一次打包留下的 zip，避免 temp 被几个 GB 的包堆满。"""
    now = time.time()
    for path in _batch_tmp_dir().glob("storyboard_batch_*.zip"):
        if keep_name and path.name == keep_name:
            continue
        try:
            if now - path.stat().st_mtime > max_age:
                path.unlink()
        except OSError:
            pass


def _prune_batch_jobs():
    now = time.time()
    for job_id, job in list(_BATCH_JOBS.items()):
        if now - job.get("started", now) > _BATCH_JOB_TTL:
            if job.get("target"):
                _safe_unlink(job["target"])
            _BATCH_JOBS.pop(job_id, None)


def _build_batch_zip(job_id, items):
    """在工作线程里顺序打包（视频已是压缩格式，ZIP_STORED 只封装）。"""
    job = _BATCH_JOBS.get(job_id)
    if job is None:
        return
    target = _batch_tmp_dir() / f"storyboard_batch_{job_id}.zip"
    added = 0
    missing = 0
    used = set()
    try:
        with zipfile.ZipFile(target, "w", zipfile.ZIP_STORED) as bundle:
            for item in items:
                job["done"] = job.get("done", 0) + 1
                filename = str(item.get("filename") or "").strip()
                if not filename:
                    continue
                subfolder = str(item.get("subfolder") or "").strip()
                kind = str(item.get("type") or "output").strip()
                root = _folder_root(kind)
                folder = _inside(root, subfolder) if subfolder else root.resolve()
                source = _find_storyboard_video(folder, filename) if folder is not None else None
                if source is None:
                    missing += 1
                    job["missing"] = missing
                    continue
                label = str(item.get("label") or "").strip()
                name = f"{label}_{source.name}" if label else source.name
                stem, suffix = os.path.splitext(name)
                index = 2
                while name in used:
                    name = f"{stem}_{index}{suffix}"
                    index += 1
                used.add(name)
                bundle.write(source, name)
                added += 1
                job["added"] = added
        job["added"] = added
        job["missing"] = missing
        job["done"] = len(items)
        if not added:
            job["state"] = "empty"
            _safe_unlink(target)
            return
        job["target"] = str(target)
        job["name"] = target.name
        job["size"] = target.stat().st_size
        job["state"] = "done"
    except Exception as error:  # noqa: BLE001
        job["state"] = "error"
        job["error"] = f"打包失败：{error}"
        _safe_unlink(target)


@PromptServer.instance.routes.post("/storyboard/batch-download")
async def storyboard_batch_download(request):
    """启动后台打包任务并立刻返回任务号。

    200+ 个成片要读几十 GB，一次请求等打包完会被 pod 网关超时掐断；
    改成「先返回任务号 → 前端轮询进度 → 打包好再单独下载」。
    """
    try:
        data = await request.json()
    except Exception:  # noqa: BLE001 - 请求体异常按缺参处理
        data = {}
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        return web.json_response({"ok": False, "message": "没有要打包的视频"}, status=400)
    clean = [
        item for item in items if isinstance(item, dict) and str(item.get("filename") or "").strip()
    ]
    if not clean:
        return web.json_response({"ok": False, "message": "没有要打包的视频"}, status=400)
    _prune_batch_jobs()
    _cleanup_batch_files()
    job_id = uuid.uuid4().hex[:12]
    _BATCH_JOBS[job_id] = {
        "state": "building",
        "started": time.time(),
        "total": len(clean),
        "done": 0,
        "added": 0,
        "missing": 0,
    }
    threading.Thread(target=_build_batch_zip, args=(job_id, clean), daemon=True).start()
    return web.json_response({"ok": True, "job": job_id, "total": len(clean)})


@PromptServer.instance.routes.get("/storyboard/batch-download/status")
async def storyboard_batch_download_status(request):
    job_id = str(request.query.get("job") or "").strip()
    job = _BATCH_JOBS.get(job_id)
    if job is None:
        return web.json_response({"ok": False, "message": "打包任务不存在或已过期，请重新点下载"}, status=404)
    return web.json_response(
        {
            "ok": True,
            "state": job.get("state", "building"),
            "total": job.get("total", 0),
            "done": job.get("done", 0),
            "added": job.get("added", 0),
            "missing": job.get("missing", 0),
            "size": job.get("size", 0),
            "name": job.get("name", ""),
            "error": job.get("error", ""),
        }
    )


@PromptServer.instance.routes.get("/storyboard/batch-download/file")
async def storyboard_batch_download_file(request):
    job_id = str(request.query.get("job") or "").strip()
    job = _BATCH_JOBS.get(job_id)
    if job is None:
        return web.json_response({"ok": False, "message": "打包任务不存在或已过期，请重新点下载"}, status=404)
    if job.get("state") != "done" or not job.get("target"):
        return web.json_response({"ok": False, "message": "还没有打包完成"}, status=409)
    target = Path(job["target"])
    if not target.is_file():
        return web.json_response({"ok": False, "message": "打包文件已被清理，请重新点下载"}, status=404)
    headers = {
        "Content-Disposition": f'attachment; filename="{target.name}"',
        "Cache-Control": "no-store",
        "X-Storyboard-Added": str(job.get("added", 0)),
        "X-Storyboard-Missing": str(job.get("missing", 0)),
    }
    # 传完 10 分钟后删掉（Linux 上 unlink 不影响已经打开的句柄，重试下载也够用）
    threading.Timer(600, _safe_unlink, args=(target,)).start()
    return web.FileResponse(target, headers=headers)


def _install_no_cache_middleware():
    """面板前端文件禁止浏览器/反向代理长期缓存。

    ComfyUI 的 /extensions 静态路由没有 Cache-Control，浏览器会按
    Last-Modified 做启发式缓存，结果插件更新后页面仍加载旧面板。
    """

    @web.middleware
    async def storyboard_no_cache(request, handler):
        response = await handler(request)
        if request.path.startswith("/extensions/ComfyUI-StoryboardPanel/"):
            headers = getattr(response, "headers", None)
            if headers is not None:
                headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                headers["Pragma"] = "no-cache"
        return response

    try:
        app = getattr(PromptServer.instance, "app", None)
        if app is not None and hasattr(app, "middlewares"):
            app.middlewares.append(storyboard_no_cache)
    except Exception as error:  # noqa: BLE001 - 缓存头失败不影响面板
        LOGGER.warning("[分镜面板] 无法安装静态缓存头：%s", error)


_install_no_cache_middleware()


__all__ = ["WEB_DIRECTORY", "NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "__version__"]
