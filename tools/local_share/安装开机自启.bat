@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir=(Get-Location).Path; $lnk=Join-Path ([Environment]::GetFolderPath('Startup')) 'StoryboardLocalShare.lnk'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($lnk); $py=(Get-Command pythonw -ErrorAction SilentlyContinue).Source; if(-not $py){ $py=(Get-Command pyw -ErrorAction SilentlyContinue).Source }; if($py){ $s.TargetPath=$py; $s.Arguments=[char]34+(Join-Path $dir 'local_share_server.py')+[char]34 } else { $s.TargetPath=(Join-Path $dir '启动本地素材服务.bat') }; $s.WorkingDirectory=$dir; $s.WindowStyle=7; $s.Description='Storyboard Local Share'; $s.Save()"

if %errorlevel%==0 (
  echo.
  echo 已安装开机自启：以后登录 Windows 会自动在后台启动本地素材服务（无窗口）。
  echo 首次使用请先用管理员身份运行一次「启动本地素材服务.bat」，让防火墙放行端口。
  echo 取消自启：双击「卸载开机自启.bat」。
) else (
  echo 安装失败：请检查 PowerShell 是否可用。
)
echo.
pause
