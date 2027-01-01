# -*- coding: utf-8 -*-
"""本地部署守护：轮询 GitHub main HEAD，发现新提交即在本机执行 Trae 站点部署。

背景：Trae 部署服务端会校验完整 IDE 会话上下文，GitHub hosted runner（海外 IP）
与本机 self-hosted runner（runner job 进程树）发出的请求均被拒（SERVICE_401）。
只有从 Trae IDE 派生的进程环境发出的请求能通过认证。本守护作为 IDE 子进程运行，
与已验证成功的 CLI 调用环境一致。

用法（由宿主 Shell 后台启动）：
    python tools/auto-deploy-watch.py
"""
import io
import json
import os
import re
import subprocess
import tempfile
import time
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_PATH = os.path.join(ROOT, "tools", ".deploy-state.json")
EXEC_CONFIG = os.path.join(ROOT, "build", "exec-config.json")
REPOSITORY = "https://github.com/Baozixu99/shiyi.git"
SITE_ID = "37ljkvjqby7ib89amxv"
POLL_SECONDS = 20


def _find_exe():
    """插件升级会换版本目录（0.0.52 -> 0.0.58 …），按版本号取最新的 trae-deploy.exe。"""
    base = os.path.expanduser(r"~\.trae-cn\plugins\trae-remote-official\deployment")
    cands = []
    try:
        for name in os.listdir(base):
            p = os.path.join(base, name, "skills", "deployment", "bin", "win32-x64", "trae-deploy.exe")
            if os.path.exists(p):
                cands.append((name, p))
    except Exception:
        pass
    if not cands:
        raise RuntimeError("未找到 trae-deploy.exe")
    return max(cands, key=lambda item: tuple(map(int, re.findall(r"\d+", item[0]))))[1]


def log(msg):
    print(time.strftime("[%Y-%m-%d %H:%M:%S]") + " " + msg, flush=True)


def git(*args):
    """沿用 Git 自身的凭据、代理与证书配置，不将凭据传入命令行。"""
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never")
    return subprocess.run(
        ["git", "-C", ROOT, *args], env=env, capture_output=True, check=True, timeout=90,
    ).stdout


def remote_head():
    sha = git("ls-remote", "--exit-code", REPOSITORY, "refs/heads/main").split()[0].decode("ascii")
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise RuntimeError("main 提交号无效")
    return sha


def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def save_state(state):
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(state, f)


def prepare_stage(sha, stage):
    """只归档待发布提交，工作树与 server/public 保持不变。"""
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("无效提交号")
    git("fetch", "--no-tags", "--no-write-fetch-head", REPOSITORY, sha)
    archive = git("archive", "--format=zip", sha, "app", "server")
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        for name in z.namelist():
            if name.startswith("app/") or name == "server/package.json" or re.fullmatch(r"server/[^/]+\.(js|sh)", name):
                z.extract(name, stage)
    server_dir = os.path.join(stage, "server")
    os.rename(os.path.join(stage, "app"), os.path.join(server_dir, "public"))
    for name in ("index.html", "prompts.js"):
        if not os.path.isfile(os.path.join(server_dir, "public", name)):
            raise RuntimeError("public/" + name + " 缺失")
    return server_dir


def deploy(sha):
    if not os.path.isfile(EXEC_CONFIG):
        raise RuntimeError("原站 build/exec-config.json 缺失，未部署")
    exe = _find_exe()
    with tempfile.TemporaryDirectory(prefix="shiyi-deploy-") as folder:
        return publish(exe, sha, prepare_stage(sha, folder))


def cli(exe, *args, timeout=60):
    # 遵循 Windows 官方 CLI 的启动方式，沿用当前 IDE 认证会话。
    cmd = subprocess.list2cmdline([exe, *args])
    if any(char in cmd for char in "&|<>%!\r\n"):
        raise ValueError("部署参数中存在不支持的字符")
    return subprocess.run(
        'cmd.exe /d /s /c "' + cmd + '"', capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=timeout,
    )


def publish(exe, sha, stage):
    check = cli(exe, "sites", "get", "--site-id", SITE_ID)
    result = json.loads(check.stdout) if check.returncode == 0 else {}
    if not result.get("ok"):
        log("无法确认原站，已停止发布。请检查 Trae 会话和站点权限。")
        return False
    data = result.get("data") or {}
    site = data.get("site") or data.get("deploy_target") or data
    # 站点对象本身没有 deploy_type（只有 target_type），类型在 current_deployment 上
    current = site.get("current_deployment") or {}
    deploy_type = site.get("deploy_type", current.get("deploy_type"))
    if (str(deploy_type) not in ("2", "function-web")
            or str(site.get("display_status")) not in ("3", "online")):
        log("原站类型或在线状态未确认，请在 Trae 中检查，未创建新部署。")
        return False
    title = "自动发布 " + sha[:8]
    r = cli(
        exe, "deployments", "create", "--site-id", SITE_ID, "--title", title,
        "--type", "function-web", "--source-dir", stage,
        "--execution-config", EXEC_CONFIG, "--app-tags", "289", timeout=600,
    )
    resp = json.loads(r.stdout)
    if resp and resp.get("ok"):
        dep_id = resp["data"]["deployment_id"]
    else:
        log(f"create 失败 (exit={r.returncode})，请在 Trae 检查部署状态和认证。")
        return False
    log("deploying " + dep_id)
    w = cli(
        exe, "deployments", "wait", "--deployment-id", dep_id,
        "--timeout-seconds", "300", timeout=360,
    )
    wresp = json.loads(w.stdout)
    if wresp and wresp.get("ok"):
        status = wresp["data"]["deployment"]["status"]
        log(f"部署结束 {dep_id} status={status}")
        return str(status) in ("9", "succeeded")
    log(f"wait 失败 (exit={w.returncode})，请通过部署 ID 核实状态。")
    return False


def main():
    head = remote_head()
    state = load_state()
    if state is None:
        save_state({"sha": head, "ok": True})
        log(f"守护启动，基线 sha={head[:8]}（不触发部署）")
        return
    if state["sha"] == head:
        return
    log(f"检测到新提交 {head[:8]}（上次处理 {state['sha'][:8]}），开始部署")
    # 网络或 CLI 超时可能发生在受理之后。不要因结果不明自动创建重复部署。
    save_state({"sha": head, "ok": False})
    ok = deploy(head)
    save_state({"sha": head, "ok": ok})
    log("结果: " + ("成功" if ok else "失败（已记录，不再重试）"))


if __name__ == "__main__":
    while True:
        try:
            main()
        except Exception as e:
            log("守护异常: " + type(e).__name__ + "，请检查 Git、原站配置和部署状态。")
        time.sleep(POLL_SECONDS)
