#!/usr/bin/env bash
# Schaltet die Hauswertung nur für das erste Tasting (bier.gg-apps.de) ein.
# Aus einem eigenen Klon starten, damit der Code des zweiten Tastings unverändert bleibt:
#   git clone https://github.com/Giuliano99/bier-tasting.git ~/bier-tasting-haeuser
#   bash ~/bier-tasting-haeuser/deploy/enable-houses.sh
set -euo pipefail

code="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
data="/home/pi/bier-tasting/data"

if [[ "$code" == /home/pi/bier-tasting ]]; then
  echo "Bitte aus einem eigenen Klon starten, dieser Ordner gehört auch zum zweiten Tasting." >&2
  exit 1
fi
info() {
  python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
print(d["phase"], len(d["beers"]), "Biere", len(d["players"]), "Mitspieler, Glas", d["timer"]["glass"])
sys.exit(d["phase"] in ("revealing", "revealed"))' "$data/tasting.json"
}
info || { echo "Die Auflösung läuft schon, es wird nichts geändert." >&2; exit 1; }
cp -p "$data/tasting.json" "$data/tasting-vor-haeuser.json"

sudo mkdir -p /etc/systemd/system/bier-tasting.service.d
sudo tee /etc/systemd/system/bier-tasting.service.d/houses.conf >/dev/null <<EOF
[Service]
WorkingDirectory=$code
Environment=DATA_FILE=$data/tasting.json
Environment=TEAMS=1
EOF
sudo systemctl daemon-reload
sudo systemctl restart bier-tasting
sleep 2
systemctl is-active bier-tasting
info
echo "Fertig: Die Hauswertung ist auf bier.gg-apps.de aktiv."
