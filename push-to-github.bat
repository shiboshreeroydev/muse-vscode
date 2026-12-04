@echo off
REM Push Muse for VS Code v1.0.0 to GitHub.
REM Run this from the muse-vscode folder on your PC.
REM Create the empty repo first: https://github.com/new -> name muse-vscode
cd /d "%~dp0"
git init
git add .
git commit -m "Muse for VS Code v1.0.0"
git branch -M main
git remote add origin https://github.com/shiboshreeroydev/muse-vscode.git
git push -u origin main
git tag v1.0.0
git push origin v1.0.0
echo.
echo Done. Check https://github.com/shiboshreeroydev/muse-vscode
pause
