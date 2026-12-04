#!/bin/bash
# Push Muse for VS Code v1.0.0 to GitHub.
# Run from the muse-vscode folder:  bash push-to-github.sh
# Create the empty repo first: https://github.com/new -> name muse-vscode
set -e
cd "$(dirname "$0")"
git init
git add .
git commit -m "Muse for VS Code v1.0.0"
git branch -M main
git remote add origin https://github.com/shiboshreeroydev/muse-vscode.git
git push -u origin main
git tag v1.0.0
git push origin v1.0.0
echo "Done. Check https://github.com/shiboshreeroydev/muse-vscode"
