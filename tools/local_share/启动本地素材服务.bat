@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 分镜面板 · 本地素材服务

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo 正在申请管理员权限（放行防火墙 / 自动 UPnP 端口映射）...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

where py >nul 2>&1
if %errorlevel%==0 (
  py -3 "%~dp0local_share_server.py" %*
  goto :done
)
where python >nul 2>&1
if %errorlevel%==0 (
  python "%~dp0local_share_server.py" %*
  goto :done
)
echo.
echo 没有找到 Python。请先安装 Python 3（安装时勾选 Add python.exe to PATH），
echo 然后再双击本文件。
echo.
pause
:done
