@echo off
chcp 65001 >nul
setlocal

powershell -NoProfile -ExecutionPolicy Bypass -Command "$lnk=Join-Path ([Environment]::GetFolderPath('Startup')) 'StoryboardLocalShare.lnk'; if(Test-Path $lnk){ Remove-Item $lnk -Force; Write-Host '已移除开机自启。' } else { Write-Host '没有找到开机自启项。' }"
echo.
pause
