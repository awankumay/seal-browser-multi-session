#!/bin/bash
# Double-click to install or manage Seal MSB (needs Docker Desktop or OrbStack).
bash "$(dirname "$0")/install.sh" "$@"
echo
read -r -p "Tekan Enter untuk menutup..." _
