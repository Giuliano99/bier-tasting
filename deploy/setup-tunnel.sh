#!/usr/bin/env bash
# Richtet einen eigenen Cloudflare-Tunnel für die App ein, unabhängig von den Tunneln anderer Apps.
#   sudo bash deploy/setup-tunnel.sh
set -euo pipefail

# Adresse=Port je Tasting; bier2 ist die alte Adresse des zweiten Tastings
sites=(bier.gg-apps.de=8080 prost.gg-apps.de=8081 bier2.gg-apps.de=8081)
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

# Bricht ab, falls eine Adresse schon anders vergeben ist
for site in "${sites[@]}"; do
  cf route dns "$tunnel_id" "${site%=*}"
done

{
  echo "tunnel: $tunnel_id"
  echo "credentials-file: /etc/cloudflared/credentials.json"
  echo "ingress:"
  for site in "${sites[@]}"; do
    echo "  - hostname: ${site%=*}"
    echo "    service: http://127.0.0.1:${site#*=}"
  done
  echo "  - service: http_status:404"
} > "$cf_dir/config.yml"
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
docker compose -f "$root/compose.yaml" up -d --force-recreate
echo "Fertig. In ein bis zwei Minuten erreichbar:"
printf 'https://%s\n' "${sites[@]%=*}"
