#!/bin/sh
cd "$(dirname "$0")" && NODE_NO_WARNINGS=1 exec node server/main.js --open
