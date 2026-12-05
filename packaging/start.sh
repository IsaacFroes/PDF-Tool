#!/bin/sh
# Starts PDF Tool on macOS and Linux: it opens in your web browser. The macOS
# package has this same script as "Start PDF Tool.command", which Finder runs in
# Terminal when you double-click it. Keep the window open while you use PDF Tool.
cd "$(dirname "$0")" || exit 1
for python in python3 python; do
    if command -v "$python" >/dev/null 2>&1 && "$python" -c 'import sys; sys.exit(sys.version_info < (3, 7))' 2>/dev/null; then
        exec "$python" server.py "$@"
    fi
done
echo "PDF Tool needs Python 3.7 or later. Install it from https://www.python.org/downloads/"
echo "(on Linux, from your distribution's packages) and try again."
exit 1
