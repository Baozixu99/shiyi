# -*- coding: utf-8 -*-
"""从当前工作树生成单文件网页与两个独立 ZIP。离线运行，不读取 Git、凭据、配置文件或试用记录。"""
from hashlib import sha256
from pathlib import Path
from base64 import b64encode
import re
import json
import os
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
SERVER_FILES = ("server.js", "article.js", "feedback.js", "toolbox.js", "package.json")
DEPLOY_SCRIPTS = ("build.sh", "run.sh")
ASSET_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".ico", ".svg", ".woff", ".woff2"}
PAGE_TYPES = {".css", ".html", ".js"}

WINDOWS = """@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required. Install it and try again.
  pause
  exit /b 1
)
set "SHIYI_STATIC_DIR=%~dp0public"
set "SHIYI_HOST=127.0.0.1"
set "PORT=8745"
echo ShiYi - open http://127.0.0.1:8745  -  Ctrl+C to stop
node server.js
if errorlevel 1 pause
"""
POSIX = """#!/bin/sh
set -eu
cd "$(dirname "$0")"
export SHIYI_HOST=127.0.0.1 PORT=8745 SHIYI_STATIC_DIR="$PWD/public"
echo "ShiYi - open http://127.0.0.1:8745  -  Ctrl+C to stop"
exec node server.js
"""
GUIDE = """# 拾忆 · 本地试用

安装 Node.js 20 或兼容的新版 Node.js，无需 npm install。请先解压整个压缩包。

- Windows 双击 start.cmd。
- macOS 或 Linux 在解压目录打开终端，运行 sh start.sh。
- 浏览器访问 http://127.0.0.1:8745 ，保持终端开启。停止服务按 Ctrl+C。
- 如果 8745 被占用，在解压目录设置环境变量 SHIYI_HOST=127.0.0.1 和其他 PORT 后运行 node server.js。

压缩包只附应用程序和内置示例，不含密钥、原站配置、个人收藏、试用反馈或历史记录。
收藏与复习数据保存在当前浏览器的本站存储中。换端口、换浏览器或清理站点数据可能无法看到旧记录。
如需迁移，请先用站内导出功能备份。默认不收集试用反馈。

访问外部链接需要网络。真实 AI 功能还需要服务端环境变量 SHIYI_API_KEY，可按需设置 SHIYI_BASE_URL 和 SHIYI_MODEL。
启用后相应分析材料会发送至配置的模型服务。请勿向模型提交敏感内容，也不要把密钥写入网页或分享包。
启动脚本仅监听本机回环地址。可通过 http://127.0.0.1:8745/api/status 查看配置状态。
"""


def read_program(path):
    if path.is_symlink() or not path.resolve().is_relative_to(ROOT):
        raise ValueError(f"拒绝外部链接：{path.name}")
    data = path.read_bytes()
    if path.suffix in {".js", ".css", ".html", ".sh", ".json", ".svg"}:
        data = data.replace(b"\r\n", b"\n")
    return data


def collect():
    # 只读取服务端明确列出的文件、app 根页面资源和 assets 内静态图片、字体。
    entries = {name: read_program(ROOT / "server" / name) for name in SERVER_FILES}
    app = ROOT / "app"
    for file in sorted(app.rglob("*")):
        rel = file.relative_to(app)
        if not file.is_file() or any(p.startswith(".") for p in rel.parts):
            continue
        if len(rel.parts) == 1 and file.suffix.lower() in PAGE_TYPES:
            pass
        elif rel.parts[0] != "assets" or file.suffix.lower() not in ASSET_TYPES:
            continue
        entries["public/" + rel.as_posix()] = read_program(file)
    for page in ("index.html", "prompts.js", "api.js", "app.js", "mock.js", "styles.css"):
        if not entries.get("public/" + page):
            raise ValueError(f"前端资源缺失：{page}")
    return entries


def write_zip(output, entries):
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as scratch:
        tmp = Path(scratch) / output.name
        with zipfile.ZipFile(tmp, "w") as archive:
            for name, data in sorted(entries.items()):
                item = zipfile.ZipInfo(name)
                item.create_system = 3
                item.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
                archive.writestr(item, data, compress_type=zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(tmp) as archive:
            if archive.testzip() or set(archive.namelist()) != set(entries):
                raise RuntimeError(f"压缩包校验失败：{output.name}")
        os.replace(tmp, output)
    print(f"{output.name}  {output.stat().st_size} bytes  SHA256 {sha256(output.read_bytes()).hexdigest()}")


def write_standalone(output, entries):
    """Embed local assets once. Keep stored cover paths short, including in backups."""
    def page(name):
        return entries["public/" + name].decode("utf-8-sig")

    def uri(path):
        mime = {".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg"}
        return "data:" + mime[Path(path).suffix] + ";base64," + b64encode(entries["public/" + path]).decode("ascii")

    def script(m):
        js = page(m[1])
        if "</script" in js.lower():
            raise ValueError("脚本中出现未转义的结束标记 " + m[1])
        return "<script>\n" + js + "\n</script>"

    def style(m):
        css = page(m[1]).replace("assets/campus.webp", uri("assets/campus.webp"))
        return "<style>\n" + css + "\n</style>"

    html = page("index.html")
    policy = ("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
              "img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'")
    setup = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'
    covers = {name[7:]: uri(name[7:]) for name in entries if name.startswith("public/assets/cover-") and name.endswith(".jpg")}
    setup += '<script>window.SHIYI_PORTABLE=' + json.dumps(covers) + ';</script>'
    html = html.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n' + setup)
    html = re.sub(r'<link rel="stylesheet" href="([\w.-]+\.css)">', style, html)
    html = re.sub(r'<script src="([\w.-]+\.js)"></script>', script, html)
    html = html.replace("assets/leaf.svg", uri("assets/leaf.svg"))
    if '<script src=' in html or '<link rel="stylesheet"' in html:
        raise ValueError("独立版含外部脚本或样式")
    output.write_bytes(html.encode("utf-8"))
    print(f"{output.name}  {output.stat().st_size} bytes  SHA256 {sha256(output.read_bytes()).hexdigest()}")


def main(outdir=ROOT / "build"):
    common = collect()
    outdir.mkdir(parents=True, exist_ok=True)
    write_standalone(outdir / "shiyi-offline.html", common)
    scripts = {name: read_program(ROOT / "server" / name) for name in DEPLOY_SCRIPTS}
    write_zip(outdir / "shiyi-trae.zip", {**common, **scripts})
    write_zip(outdir / "shiyi-local.zip", {
        **common,
        "start.cmd": WINDOWS.replace("\n", "\r\n").encode("ascii"),
        "start.sh": POSIX.encode("ascii"),
        "使用说明.md": GUIDE.encode("utf-8"),
    })


if __name__ == "__main__":
    main()
