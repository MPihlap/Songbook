@echo off
cd /d "%~dp0"
start "" http://localhost:3070
node --disable-warning=ExperimentalWarning server.js
