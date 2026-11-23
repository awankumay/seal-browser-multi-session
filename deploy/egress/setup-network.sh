#!/bin/sh
# One-time setup on a node: an internal network for session pods (no route out)
# and the egress proxy, which is the pods' only way to the internet.
#   EGRESS_ALLOW=game.example.com,challenges.cloudflare.com sh deploy/egress/setup-network.sh
set -eu
CLI=${SESSION_CONTAINER_CLI:-docker}
NET=${SESSION_CONTAINER_NETWORK:-msb-sessions}
: "${EGRESS_ALLOW:?set EGRESS_ALLOW to the game domains}"
$CLI network inspect "$NET" >/dev/null 2>&1 || $CLI network create --internal "$NET"
$CLI rm -f msb-egress >/dev/null 2>&1 || true
$CLI run -d --name msb-egress --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges --memory 256m --pids-limit 256 \
  -e EGRESS_ALLOW="$EGRESS_ALLOW" ${EGRESS_ALLOW_PRIVATE:+-e EGRESS_ALLOW_PRIVATE="$EGRESS_ALLOW_PRIVATE"} \
  --network bridge "${EGRESS_IMAGE:-seal-msb-egress}"
$CLI network connect "$NET" msb-egress
echo "Done. Set SESSION_CONTAINER_NETWORK=$NET and SESSION_EGRESS_PROXY=http://msb-egress:3128 for the backend."
