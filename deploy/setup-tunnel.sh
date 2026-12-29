#!/usr/bin/env bash
# Richtet einen eigenen Cloudflare-Tunnel für die App ein, unabhängig von den Tunneln anderer Apps.
#   sudo bash deploy/setup-tunnel.sh
set -euo pipefail

hostname="${BIER_HOSTNAME:-bier.gg-apps.de}"
tunnel_name="bier-tasting"
root="/srv/bier-tasting"
cf_dir="$root/cloudflared"
image="cloudflare/cloudflared:2026.9.1"

if [[ $EUID -ne 0 ]]; then
  echo "Bitte mit sudo ausführen." >&2
  exit 1
fi

# Vorhandenes Zertifikat mitbenutzen, ohne es zu kopieren
cert="${CLOUDFLARE_CERT:-}"
for candidate in /srv/*/config/cloudflared/cert.pem /root/.cloudflared/cert.pem; do
  [[ -z "$cert" && -f "$candidate" ]] && cert="$candidate"
done
if [[ -z "$cert" ]]; then
  echo "Kein Cloudflare-Zertifikat gefunden. Pfad mit CLOUDFLARE_CERT=... angeben." >&2
  exit 1
fi

mkdir -p "$cf_dir"
cf() {
  docker run --rm --user 0:0 -v "$cf_dir:/work" -v "$cert:/cert.pem:ro" "$image" \
    tunnel --origincert /cert.pem "$@"
}

if [[ ! -f "$cf_dir/credentials.json" ]]; then
  cf create --credentials-file /work/credentials.json "$tunnel_name"
fi
tunnel_id="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["TunnelID"])' "$cf_dir/credentials.json")"

# Bricht ab, falls die Adresse schon anders vergeben ist
cf route dns "$tunnel_id" "$hostname"

cat > "$cf_dir/config.yml" <<EOF
tunnel: $tunnel_id
credentials-file: /etc/cloudflared/credentials.json
ingress:
  - hostname: $hostname
    service: http://127.0.0.1:8080
  - service: http_status:404
EOF
chown -R 65532:65532 "$cf_dir"  # Benutzer im cloudflared-Image
chmod 700 "$cf_dir"
chmod 400 "$cf_dir/credentials.json"

cat > "$root/compose.yaml" <<EOF
name: bier-tasting
services:
  tunnel:
    image: $image
    restart: unless-stopped
    network_mode: host
    command: tunnel --no-autoupdate --config /etc/cloudflared/config.yml run
    volumes:
      - $cf_dir:/etc/cloudflared:ro
EOF
docker compose -f "$root/compose.yaml" up -d
echo "Fertig. In ein bis zwei Minuten erreichbar: https://$hostname"
