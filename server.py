#!/usr/bin/env python3
"""Bier-Tasting-Server. Braucht nur Python 3.7+ und keine weiteren Pakete."""
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import qr

ROOT = Path(__file__).resolve().parent
STATIC = {
    "/": ("index.html", "text/html"),
    "/tv": ("index.html", "text/html"),
    "/host": ("host.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    "/common.js": ("common.js", "text/javascript"),
    "/app.js": ("app.js", "text/javascript"),
    "/host.js": ("host.js", "text/javascript"),
}
# Steht in den Skript-Adressen. Cloudflare lässt Browser Skripte stundenlang zwischenspeichern,
# mit neuer Adresse kommt ein Update trotzdem sofort an.
VERSION = hashlib.sha256(b"".join(
    (ROOT / "static" / name).read_bytes() for name in sorted({name for name, _ in STATIC.values()})
)).hexdigest()[:12]
MAX_BODY = 50000
MAX_BEERS = 12
MAX_PLAYERS = 40
MINUTES_PER_BEER = 10
BEER_COUNT = 6  # so viele Felder stehen beim Vorbereiten bereit
HOUSES = ("Gryffindor", "Hufflepuff", "Ravenclaw", "Slytherin")
PIN_ATTEMPTS = 10       # so viele falsche PINs pro Adresse ...
PIN_BLOCK_SECONDS = 900  # ... innerhalb dieser Zeit, danach ist so lange gesperrt


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def clean_text(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def with_places(rows, key):
    """Ergänzt Plätze zu sortierten Zeilen; Gleichstand teilt sich den Platz."""
    for i, row in enumerate(rows):
        tied = i > 0 and rows[i - 1][key] == row[key]
        row["place"] = rows[i - 1]["place"] if tied else i + 1
    return rows


class Tasting:
    """Kompletter Spielstand; jede Änderung wird sofort auf die Platte geschrieben."""

    def __init__(self, path, pin=None, glass_seconds=MINUTES_PER_BEER * 60, beer_count=BEER_COUNT, teams=False):
        self.teams = teams  # Hauswertung mit gemeinsamen Tipps
        self.beer_count = beer_count
        self.glass_seconds = glass_seconds
        self.path = Path(path)
        self.lock = threading.RLock()
        self.data = {"pin": "%06d" % secrets.randbelow(10 ** 6)}
        self.data.update(self._empty())
        if self.path.exists():
            self.data.update(json.loads(self.path.read_text(encoding="utf-8")))
        if pin:
            self.data["pin"] = pin
        self.save()

    @staticmethod
    def _empty():
        # solution und guesses: Glasnummer (als Text) -> Bier-ID
        # step: wie viele Biere in der Phase "revealing" schon aufgedeckt sind
        # timer: glass 0 = noch nicht gestartet; ends = Endzeitpunkt, bei Pause None und left = Restzeit
        return {"phase": "setup", "step": 0, "beers": [], "solution": {}, "players": {},
                "house_guesses": {},  # Haus -> gemeinsame Tipps
                "timer": {"glass": 0, "ends": None, "left": 0}}

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        with open(str(tmp), "w", encoding="utf-8") as f:
            json.dump(self.data, f, ensure_ascii=False, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(str(tmp), str(self.path))

    # --- Hilfen ---

    def glasses(self):
        return list(range(1, len(self.data["beers"]) + 1))

    def timer_state(self):
        t = self.data["timer"]
        running = t["ends"] is not None
        left = max(0, t["ends"] - time.time()) if running else t["left"]
        return {"glass": t["glass"], "running": running, "remaining": round(left, 2), "total": self.glass_seconds}

    def pause_timer(self):
        left = self.timer_state()["remaining"]
        self.data["timer"].update(ends=None, left=left)

    def clean_mapping(self, value):
        """Lässt nur gültige Gläser und jedes Bier höchstens einmal zu."""
        value = value if isinstance(value, dict) else {}
        ids = {b["id"] for b in self.data["beers"]}
        result = {}
        for glass in self.glasses():
            beer = value.get(str(glass))
            if isinstance(beer, str) and beer in ids and beer not in result.values():
                result[str(glass)] = beer
        return result

    def members(self, house):
        return [p for p in self.data["players"].values() if p.get("house") == house]

    def active_houses(self):
        return [h for h in HOUSES if self.members(h)] if self.teams else []

    def house_guesses(self, house):
        return self.data["house_guesses"].get(house, {})

    def can_choose_house(self, player):
        """Wechseln geht nur vor dem ersten Glas, sonst sähe man die Tipps zweier Häuser."""
        d = self.data
        return d["phase"] == "setup" or d["phase"] == "tasting" and (not player.get("house") or not d["timer"]["glass"])

    def clean_ranking(self, value):
        valid = self.glasses()
        result = []
        for glass in value if isinstance(value, list) else []:
            if type(glass) is int and glass in valid and glass not in result:
                result.append(glass)
        return result

    def require_phase(self, *phases):
        if self.data["phase"] not in phases:
            raise ApiError(409, "Das geht in der aktuellen Phase nicht.")

    def results(self):
        d = self.data
        names = {b["id"]: b["name"] for b in d["beers"]}
        glasses = self.glasses()
        players = list(d["players"].values())
        rankings = [p["ranking"] for p in players if len(p["ranking"]) == len(glasses)]
        beers = []
        for g in glasses:
            places = [r.index(g) + 1 for r in rankings]
            beers.append({
                "glass": g,
                "name": names[d["solution"][str(g)]],
                "average": round(sum(places) / len(places), 2) if places else None,
                "firsts": places.count(1),
                "recognized_by": [p["name"] for p in players if p["guesses"].get(str(g)) == d["solution"][str(g)]],
            })
        beers.sort(key=lambda b: (b["average"] or 0, b["glass"]))
        guessers = [{
            "name": p["name"],
            "correct": sum(p["guesses"].get(str(g)) == d["solution"][str(g)] for g in glasses),
        } for p in players]
        guessers.sort(key=lambda p: (-p["correct"], p["name"].lower()))
        houses = [{
            "name": h,
            "correct": sum(self.house_guesses(h).get(str(g)) == d["solution"][str(g)] for g in glasses),
        } for h in self.active_houses()]
        houses.sort(key=lambda h: (-h["correct"], h["name"]))
        return {
            "houses": with_places(houses, "correct"),
            "beers": with_places(beers, "average"),
            "guessers": with_places(guessers, "correct"),
            "rankings": len(rankings),
            "solution": d["solution"],
        }

    def reveal(self):
        """Bisher aufgedeckte Gläser mit allen Tipps dazu. Die Geschmackswertung bleibt geheim."""
        results = self.results()
        beers = sorted(results["beers"], key=lambda b: b["glass"])[:self.data["step"]]
        names = {b["id"]: b["name"] for b in self.data["beers"]}
        return {
            "total": len(results["beers"]),
            "beers": [{
                "glass": b["glass"],
                "name": b["name"],
                "tips": [{
                    "name": p["name"],
                    "guess": names.get(p["guesses"].get(str(b["glass"]))),
                    "hit": p["name"] in b["recognized_by"],
                } for p in self.data["players"].values()],
                "houses": [{
                    "name": h,
                    "guess": names.get(self.house_guesses(h).get(str(b["glass"]))),
                    "hit": names.get(self.house_guesses(h).get(str(b["glass"]))) == b["name"],
                } for h in self.active_houses()],
            } for b in beers],
        }

    # --- Mitspieler ---

    def player_state(self, token):
        d = self.data
        me = d["players"].get(token)
        state = {
            "phase": d["phase"],
            "version": VERSION,
            "timer": self.timer_state(),
            # Alphabetisch, damit die Eingabereihenfolge nichts verrät
            "beers": [] if d["phase"] == "setup" else sorted(d["beers"], key=lambda b: b["name"].lower()),
            "players": [p["name"] for p in d["players"].values()],
            "me": None if me is None else {k: me[k] for k in ("name", "guesses", "ranking", "notes")},
        }
        if self.teams:
            state["houses"] = {p["name"]: p.get("house") for p in d["players"].values()}
            if me is not None:
                house = me.get("house")
                state["house"] = {
                    "name": house,
                    "can_choose": self.can_choose_house(me),
                    "guesses": self.house_guesses(house),
                    # Wer im Haus hat für welches Glas noch keinen eigenen Tipp?
                    "waiting": {str(g): [p["name"] for p in self.members(house) if str(g) not in p["guesses"]]
                                for g in self.glasses()} if house else {},
                }
        if d["phase"] == "revealed":
            state["results"] = self.results()
        elif d["phase"] == "revealing":
            state["reveal"] = self.reveal()
        return state

    def join(self, body):
        self.require_phase("setup", "tasting")
        name = clean_text(body.get("name"), 24)
        players = self.data["players"]
        if not name:
            raise ApiError(400, "Bitte gib deinen Namen ein.")
        if any(p["name"].lower() == name.lower() for p in players.values()):
            raise ApiError(409, "Der Name ist schon vergeben.")
        if len(players) >= MAX_PLAYERS:
            raise ApiError(409, "Die Runde ist voll.")
        token = secrets.token_urlsafe(18)
        players[token] = {"id": secrets.token_hex(4), "name": name, "guesses": {}, "ranking": [], "notes": {}}
        self.save()
        return {"token": token}

    def choose_house(self, token, body):
        me = self.data["players"].get(token)
        if me is None or not self.teams:
            raise ApiError(401, "Du bist nicht angemeldet.")
        if body.get("house") not in HOUSES:
            raise ApiError(400, "Dieses Haus gibt es nicht.")
        if not self.can_choose_house(me):
            raise ApiError(409, "Dein Haus lässt sich jetzt nicht mehr wechseln.")
        me["house"] = body["house"]
        self.save()
        return {"ok": True}

    def update_house_guess(self, token, body):
        """Ändert den gemeinsamen Tipp für ein Glas; beer None nimmt ihn zurück."""
        me = self.data["players"].get(token)
        if me is None or not self.teams or not me.get("house"):
            raise ApiError(401, "Du bist in keinem Haus.")
        self.require_phase("tasting")
        glass, beer = str(body.get("glass")), body.get("beer")
        if glass not in me["guesses"]:
            raise ApiError(409, "Gib erst deinen eigenen Tipp ab.")
        guesses = {g: b for g, b in self.house_guesses(me["house"]).items() if b != beer and g != glass}
        if beer is not None:
            guesses[glass] = beer
        self.data["house_guesses"][me["house"]] = self.clean_mapping(guesses)
        self.save()
        return {"ok": True}

    def update_me(self, token, body):
        me = self.data["players"].get(token)
        if me is None:
            raise ApiError(401, "Du bist nicht angemeldet.")
        self.require_phase("tasting")
        notes = body.get("notes") if isinstance(body.get("notes"), dict) else {}
        me["guesses"] = self.clean_mapping(body.get("guesses"))
        me["ranking"] = self.clean_ranking(body.get("ranking"))
        me["notes"] = {
            str(g): notes[str(g)][:300] for g in self.glasses()
            if isinstance(notes.get(str(g)), str) and notes[str(g)].strip()
        }
        self.save()
        return {"ok": True}

    # --- Spielleitung ---

    def host_state(self):
        d = self.data
        return {
            "houses": [{"name": h, "guessed": len(self.house_guesses(h))}
                       for h in self.active_houses()] if self.teams else None,
            "phase": d["phase"],
            "version": VERSION,
            "timer": self.timer_state(),
            "beer_count": self.beer_count,
            "beers": d["beers"],
            "solution": d["solution"],
            "reveal": self.reveal() if d["phase"] == "revealing" else None,
            "players": [{
                "id": p["id"], "name": p["name"], "house": p.get("house"),
                "guessed": len(p["guesses"]), "ranked": len(p["ranking"]),
            } for p in d["players"].values()],
        }

    def host_action(self, action, body):
        d = self.data
        if action == "beers":
            self.require_phase("setup")
            beers = []
            for item in body.get("beers") if isinstance(body.get("beers"), list) else []:
                item = item if isinstance(item, dict) else {}
                name = clean_text(item.get("name"), 40)
                if not name:
                    continue
                if not re.match(r"^[a-z0-9]{4,16}$", str(item.get("id"))):
                    raise ApiError(400, "Ungültiges Bier.")
                beers.append({"id": item["id"], "name": name})
            if len(beers) > MAX_BEERS:
                raise ApiError(400, "Höchstens %d Biere." % MAX_BEERS)
            if len({b["id"] for b in beers}) < len(beers) or len({b["name"].lower() for b in beers}) < len(beers):
                raise ApiError(400, "Jedes Bier darf nur einmal vorkommen.")
            d["beers"] = beers
        elif action == "phase":
            target = body.get("phase")
            if target == "tasting":
                if len(d["beers"]) < 2:
                    raise ApiError(400, "Trage mindestens zwei Biere ein.")
                if d["phase"] == "setup":  # Biere könnten geändert worden sein
                    d["timer"]["glass"] = min(d["timer"]["glass"], len(d["beers"]))
                    d["solution"] = self.clean_mapping(d["solution"])
                    for house, guesses in d["house_guesses"].items():
                        d["house_guesses"][house] = self.clean_mapping(guesses)
                    for p in d["players"].values():
                        p["guesses"] = self.clean_mapping(p["guesses"])
                        p["ranking"] = self.clean_ranking(p["ranking"])
            elif target == "revealing":
                self.require_phase("tasting")
                if len(d["solution"]) != len(d["beers"]):
                    raise ApiError(400, "Ordne zuerst jedem Glas ein Bier zu.")
                d["step"] = 0
            elif target == "revealed":
                self.require_phase("revealing")
                if d["step"] < len(d["beers"]):
                    raise ApiError(409, "Die Auflösung ist noch nicht fertig.")
            elif target == "setup":
                self.require_phase("tasting")
            else:
                raise ApiError(400, "Unbekannte Phase.")
            self.pause_timer()
            d["phase"] = target
        elif action == "timer":
            self.require_phase("tasting")
            timer = d["timer"]
            command = body.get("command")
            if command == "start":
                # Der Client nennt das Glas, damit ein Doppeltipp keins überspringt
                if body.get("glass") == timer["glass"] + 1 and timer["glass"] < len(d["beers"]):
                    timer.update(glass=timer["glass"] + 1, ends=time.time() + self.glass_seconds, left=0)
            elif command == "pause":
                self.pause_timer()
            elif command == "resume":
                if timer["ends"] is None and timer["left"] > 0:
                    timer["ends"] = time.time() + timer["left"]
            else:
                raise ApiError(400, "Unbekannter Timer-Befehl.")
        elif action == "step":
            self.require_phase("revealing")
            # Der Client nennt das Ziel, damit ein Doppeltipp nichts überspringt
            if body.get("step") == d["step"] + 1 and d["step"] < len(d["beers"]):
                d["step"] += 1
        elif action == "solution":
            self.require_phase("tasting")
            d["solution"] = self.clean_mapping(body.get("solution"))
        elif action == "remove":
            d["players"] = {t: p for t, p in d["players"].items() if p["id"] != body.get("id")}
        elif action == "reset":
            d.update(self._empty())
        else:
            raise ApiError(404, "Nicht gefunden.")
        self.save()
        return self.host_state()


def lan_ip():
    """Adresse des Pi im Heimnetz (es wird dabei nichts gesendet)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def join_url(host_header, scheme="http"):
    """Einladungslink. localhost und .local werden zur IP, da nicht jedes Handy .local kennt."""
    name, _, port = host_header.partition(":")
    if name in ("", "localhost", "127.0.0.1") or name.endswith(".local"):
        name = lan_ip()
    return "%s://%s%s/" % (scheme, name, ":" + port if port else "")


class PinGuard:
    """Bremst das Durchprobieren der PIN pro Adresse."""

    def __init__(self):
        self.lock = threading.Lock()
        self.failures = {}  # Adresse -> (Fehlversuche, Ablaufzeit)

    def check(self, address, given, pin):
        now = time.monotonic()
        with self.lock:
            self.failures = {a: f for a, f in self.failures.items() if f[1] > now}
            count = self.failures.get(address, (0, 0))[0]
            if count >= PIN_ATTEMPTS:
                raise ApiError(429, "Zu viele falsche PINs. Versuche es in einer Viertelstunde noch einmal.")
            if hmac.compare_digest(given.encode("utf-8", "replace"), pin.encode("utf-8")):
                self.failures.pop(address, None)
                return
            self.failures[address] = (count + 1, now + PIN_BLOCK_SECONDS)
        raise ApiError(403, "Die PIN stimmt nicht.")


def client_address(peer, forwarded):
    """Absender einer Anfrage. Dem Cloudflare-Header wird nur vom lokalen Tunnel geglaubt."""
    try:
        address = ipaddress.ip_address(forwarded if forwarded and peer == "127.0.0.1" else peer)
    except ValueError:
        return peer
    if address.version == 6:  # Ein Anschluss hat ein ganzes /64-Netz
        return str(ipaddress.ip_network((address, 64), strict=False))
    return str(address)


def make_handler(tasting):
    guard = PinGuard()

    class Handler(BaseHTTPRequestHandler):
        timeout = 15

        def log_message(self, *args):
            pass

        def send(self, status, content, mime):
            self.send_response(status)
            self.send_header("Content-Type", mime + "; charset=utf-8")
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("X-Robots-Tag", "noindex")
            self.end_headers()
            self.wfile.write(content)

        def body(self):
            try:
                length = int(self.headers.get("Content-Length") or 0)
                if not 0 <= length <= MAX_BODY:
                    raise ApiError(413, "Anfrage zu groß.")
                data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            except ValueError:
                raise ApiError(400, "Ungültige Anfrage.")
            if not isinstance(data, dict):
                raise ApiError(400, "Ungültige Anfrage.")
            return data

        def check_pin(self):
            address = client_address(self.client_address[0], self.headers.get("CF-Connecting-IP"))
            guard.check(address, self.headers.get("X-Pin", ""), tasting.data["pin"])

        def api(self, method, path):
            token = self.headers.get("X-Token", "")
            if (method, path) == ("GET", "/api/invite"):
                scheme = "https" if self.headers.get("X-Forwarded-Proto") == "https" else "http"
                url = join_url(self.headers.get("Host", ""), scheme)
                return {"url": url, "qr": qr.svg(url)}
            if path.startswith("/api/host"):
                self.check_pin()
                body = self.body() if method == "POST" else None
                with tasting.lock:
                    if (method, path) == ("GET", "/api/host"):
                        return tasting.host_state()
                    if method == "POST":
                        return tasting.host_action(path[len("/api/host/"):], body)
            elif (method, path) == ("GET", "/api/state"):
                with tasting.lock:
                    return tasting.player_state(token)
            elif (method, path) == ("POST", "/api/join"):
                body = self.body()
                with tasting.lock:
                    return tasting.join(body)
            elif method == "POST" and path in ("/api/me", "/api/house", "/api/house-guess"):
                action = {"/api/me": tasting.update_me, "/api/house": tasting.choose_house,
                          "/api/house-guess": tasting.update_house_guess}[path]
                body = self.body()
                with tasting.lock:
                    return action(token, body)
            raise ApiError(404, "Nicht gefunden.")

        def handle_request(self, method):
            path = self.path.split("?")[0]
            # Den Header setzt nur Cloudflare; im WLAN bleibt es bei http
            if self.headers.get("X-Forwarded-Proto") == "http" and path in STATIC:
                self.send_response(301)
                self.send_header("Location", "https://%s%s" % (self.headers.get("Host", ""), path))
                self.send_header("Content-Length", "0")
                self.end_headers()
                return None
            if method == "GET" and path in STATIC:
                name, mime = STATIC[path]
                content = (ROOT / "static" / name).read_bytes()
                if mime == "text/html":
                    content = content.replace(b"{{version}}", VERSION.encode())
                return self.send(200, content, mime)
            try:
                status, result = 200, self.api(method, path)
            except ApiError as e:
                status, result = e.status, {"error": str(e)}
            except ValueError as e:
                status, result = 400, {"error": str(e)}
            self.send(status, json.dumps(result, ensure_ascii=False).encode("utf-8"), "application/json")

        def do_GET(self):
            self.handle_request("GET")

        def do_POST(self):
            self.handle_request("POST")

    return Handler


def main():
    port = int(os.environ.get("PORT", "8080"))
    data_file = os.environ.get("DATA_FILE", str(ROOT / "data" / "tasting.json"))
    minutes = float(os.environ.get("MINUTES_PER_BEER", MINUTES_PER_BEER))
    tasting = Tasting(data_file, os.environ.get("HOST_PIN"), minutes * 60,
                      int(os.environ.get("BEER_COUNT", BEER_COUNT)), os.environ.get("TEAMS") == "1")
    server = ThreadingHTTPServer(("0.0.0.0", port), make_handler(tasting))
    url = join_url("localhost:%d" % port)
    print("Mitspielen:    %s" % url)
    print("Spielleitung:  %shost" % url)
    print("PIN:           %s" % tasting.data["pin"], flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
