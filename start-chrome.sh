#!/usr/bin/env bash
# Запускает обычный Chrome с отдельным профилем для бота и портом отладки 9222
DIR="$(cd "$(dirname "$0")" && pwd)/chrome-profile"
if [[ "$OSTYPE" == darwin* ]]; then
  CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
else
  CHROME="$(command -v google-chrome || command -v google-chrome-stable || command -v chromium)"
fi
"$CHROME" --remote-debugging-port=9222 --user-data-dir="$DIR" https://axiom.trade &
