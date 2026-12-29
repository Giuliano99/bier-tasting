# Bier-Tasting

Web-App für eine Blindverkostung: Alle probieren die Gläser in derselben Reihenfolge, tippen am Handy, welches Bier in welchem Glas ist, und sortieren die Gläser nach Geschmack. Am Ende deckt die Spielleitung alles auf.

Der Server braucht nur Python 3.7 oder neuer. Es müssen keine Pakete installiert werden, und beim Spielen ist kein Internet nötig.

## Starten

```sh
python3 server.py
```

Die Ausgabe zeigt den Link zum Mitspielen, den Link zur Spielleitung (`/host`) und die PIN dafür.

## Ablauf

1. Unter `/host` die Biere eintragen. Die Mitspieler scannen dort den QR-Code und geben ihren Namen ein.
2. „Tasting starten“ und dann jedes Glas einzeln starten. Pro Bier läuft auf allen Handys ein Timer von 6 Minuten, den die Spielleitung pausieren kann. Ist die Zeit um, startet sie das nächste Glas. Alle raten und sortieren, Änderungen sind bis zur Auflösung möglich.
3. Unter „Auflösung“ jedem Glas das richtige Bier zuordnen und die Auflösung starten. Die Spielleitung deckt zuerst Glas für Glas auf, welches Bier drin war, zeigt dann, wer am besten geraten hat, und zum Schluss die Lieblingsbiere.

Die Geschmacks-Rangliste ergibt sich aus dem durchschnittlichen Platz. Nur vollständige Ranglisten zählen. Bei Gleichstand teilen sich Biere oder Personen den Platz.

## Dauerhaft auf dem Raspberry Pi

```sh
git clone https://github.com/Giuliano99/bier-tasting.git ~/bier-tasting
cd ~/bier-tasting
# Benutzer und Pfad in deploy/bier-tasting.service prüfen
sudo cp deploy/bier-tasting.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bier-tasting
journalctl -u bier-tasting   # zeigt Links und PIN
```

Alle Handys müssen im selben WLAN sein wie der Pi. In Gastnetzen dürfen sich Geräte oft nicht gegenseitig erreichen. Die App ist für das Heimnetz gedacht und sollte nicht ungeschützt ins Internet gestellt werden.

## Einstellungen

| Umgebungsvariable | Standard | Bedeutung |
| --- | --- | --- |
| `PORT` | `8080` | Port des Servers |
| `HOST_PIN` | zufällig | PIN der Spielleitung |
| `MINUTES_PER_BEER` | `6` | Minuten pro Bier |
| `DATA_FILE` | `data/tasting.json` | Spielstand, übersteht Neustarts |

## Tests

```sh
python3 -m unittest
```
