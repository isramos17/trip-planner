#!/bin/sh
# Builds the Windows zip. Usage: ./build.sh <node-win-x64.zip> <output.zip>
set -e; cd "$(dirname "$0")"; W=$(mktemp -d); mkdir -p "$W/TripPlanner/runtime"
cp -r server shared public seed test package.json README.md LICENSE THIRD-PARTY-NOTICES.md "Start Trip Planner.bat" start.sh build.sh "$W/TripPlanner/"
unzip -qj "$1" '*/node.exe' '*x64/LICENSE' -d "$W/TripPlanner/runtime"
rm -f "$2"; (cd "$W" && zip -qr9 out.zip TripPlanner); cp "$W/out.zip" "$2"; rm -rf "$W"
