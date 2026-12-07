@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
cd /d "%~dp0"

echo ======================================================
echo   36星途 · 一键导出微信公众号 / 小红书稿
echo   只生成本地文件，不上传、不调用平台接口
echo   探索世界，连接未来。
echo ======================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 没有找到 Node.js。请先安装 Node.js，或确认 start-dev.bat 能用的安装路径。
  pause
  exit /b 1
)

if "%~1"=="" (
  echo 可以把教程 .md 拖到这个文件上。
  echo 也可以输入短名，例如 za-bank 或 docs\bank\za-bank.md
  echo 直接回车将导出示例：众安银行 za-bank
  echo.
  set /p SLUG=请输入教程路径或短名: 
  if "!SLUG!"=="" set "SLUG=za-bank"
) else (
  set "SLUG=%~1"
)

echo.
echo 正在导出：!SLUG!
echo.
node tools\export-social.mjs "!SLUG!"
if errorlevel 1 (
  echo.
  echo [错误] 导出失败，请看上方说明。
) else (
  echo.
  echo 请打开 export 文件夹检查后，再自行上传。不要把稿件里补上网址。
)
echo.
pause
endlocal
