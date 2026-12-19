#!/usr/bin/env bash
# Superseded by run-formal23.sh (Formal 2.3), which runs everything this script ran plus the
# rigid-length transport, the ranges between conditions and the eq. (1d) scales. Kept as an alias.
exec "$(cd "$(dirname "$0")" && pwd)/run-formal23.sh" "$@"
