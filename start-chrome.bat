@echo off
REM Запускает обычный Chrome с отдельным профилем для бота и портом отладки 9222
set CHROME="C:\Program Files\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% set CHROME="%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
start "" %CHROME% --remote-debugging-port=9222 --user-data-dir="%~dp0chrome-profile" https://axiom.trade
