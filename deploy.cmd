@echo off
chcp 65001 >nul
echo ================================
echo  XYZW Backend - Railway Deploy
echo ================================
echo.

cd /d "%~dp0render-backend"

echo [1/2] Pushing to GitHub...
cd /d "%~dp0"
git add -A
git commit -m "auto: deploy %date% %time%" 2>nul
git push origin zyd
if errorlevel 1 (
    echo [WARN] git push failed (network issue), continuing with deploy...
)

echo.
echo [2/2] Uploading to Railway...
cd /d "%~dp0render-backend"
railway.cmd up

echo.
echo ================================
echo  Deploy complete!
echo ================================
pause
