#!/usr/bin/env python3
"""Sucht sehr günstige Hin- und Rückflüge ab Zürich und meldet sie per ntfy.

Benötigt nur Python 3.9+ und zwei Umgebungsvariablen:
  TRAVELPAYOUTS_TOKEN  API-Token von travelpayouts.com
  NTFY_TOPIC           Topic, das du in der ntfy-App abonniert hast

python flugalarm.py            normaler Lauf
python flugalarm.py --test     schickt nur eine Test-Benachrichtigung
python flugalarm.py --dry-run  zeigt Treffer an, ohne etwas zu senden
"""
import json
import math
import os
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, timedelta

# ───────────── Einstellungen: hier anpassen ─────────────
ORIGIN = "ZRH"
CURRENCY = "chf"
MONTHS_AHEAD = 10          # so viele Monate im Voraus suchen
MARKETS = ["ch", "de"]     # Datenquellen (Länder) von Aviasales

# (bis km, max. CHF hin+zurück, max. Stopps pro Weg, min. Reisetage)
TIERS = [
    (1500,  100, 0, 2),    # z. B. Barcelona, Berlin, Rom
    (3500,  250, 0, 3),    # z. B. Lissabon, Athen, Kanaren
    (6500,  500, 1, 5),    # z. B. Dubai, New York
    (9500,  650, 1, 6),    # z. B. Bangkok, Miami
    (99999, 900, 2, 7),    # z. B. Tokio, Bali, Sydney
]
SUPER_FACTOR = 0.60        # ab 40 % unter der Grenze: laute Meldung, sonst lautlos
TWO_STOP_FACTOR = 0.85     # 2 Stopps nur, wenn nochmals 15 % günstiger
MAX_HOURS_ONE_WAY = 32     # längere Reisezeiten ignorieren

# Zusätzlich: deutlich unter dem bisher beobachteten Preis des Reiseziels
RELATIVE_FACTOR = 0.70     # mind. 30 % unter dem Median ...
RELATIVE_MIN_DAYS = 14     # ... sobald so viele Tage beobachtet wurden

MAX_ALERTS_PER_RUN = 5
REPEAT_AFTER_DAYS = 14     # gleiches Ziel frühestens dann wieder melden ...
REPEAT_IF_CHEAPER = 0.90   # ... ausser es ist nochmals 10 % günstiger
EXCLUDE = set()            # Städtecodes ausschliessen, z. B. {"LON", "BER"}
# ─────────────────────────────────────────────────────────

API = "https://api.travelpayouts.com"
NTFY_SERVER = os.environ.get("NTFY_SERVER") or "https://ntfy.sh"
STATE_FILE = os.environ.get("STATE_FILE") or "state.json"
ZRH_COORDS = (47.4581, 8.5481)


def http_json(url, headers=None, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"User-Agent": "flugalarm/1.0", **(headers or {})}
    if data:
        headers["Content-Type"] = "application/json"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, data=data, headers=headers)
            with urllib.request.urlopen(req, timeout=40) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as err:
            if err.code < 500 and err.code != 429:
                raise
            if attempt == 2:
                raise
        except (urllib.error.URLError, TimeoutError):
            if attempt == 2:
                raise
        time.sleep(3 * (attempt + 1))


def distance_km(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 12742 * math.asin(math.sqrt(h))


def load_cities():
    cities = {}
    for c in http_json(f"{API}/data/en/cities.json"):
        pos = c.get("coordinates") or {}
        if pos.get("lat") is None or pos.get("lon") is None:
            continue
        name = c.get("name") or (c.get("name_translations") or {}).get("en") or c["code"]
        cities[c["code"]] = {
            "name": name,
            "country": c.get("country_code") or "",
            "km": distance_km(ZRH_COORDS, (pos["lat"], pos["lon"])),
        }
    return cities


def months(today, count):
    index = today.year * 12 + today.month - 1
    return [f"{(index + i) // 12}-{(index + i) % 12 + 1:02d}" for i in range(count)]


def fetch_offers(token, today):
    offers, errors = [], []
    all_months = months(today, MONTHS_AHEAD + 1)
    for market in MARKETS:
        for i, month in enumerate(all_months[:-1]):
            for return_month in all_months[i:i + 2]:
                for direct in ("true", "false"):
                    query = urllib.parse.urlencode({
                        "origin": ORIGIN, "departure_at": month,
                        "return_at": return_month, "one_way": "false",
                        "direct": direct, "unique": "true", "sorting": "price",
                        "currency": CURRENCY, "market": market, "limit": 1000,
                    })
                    try:
                        result = http_json(f"{API}/aviasales/v3/prices_for_dates?{query}",
                                           {"X-Access-Token": token})
                        offers += result.get("data") or []
                    except urllib.error.HTTPError as err:
                        if err.code in (401, 403):
                            sys.exit("Token wurde abgelehnt: TRAVELPAYOUTS_TOKEN prüfen.")
                        errors.append(f"{market} {month}: HTTP {err.code}")
                    except (urllib.error.URLError, TimeoutError, ValueError) as err:
                        errors.append(f"{market} {month}: {err}")
                    time.sleep(0.15)
    if errors:
        print(f"{len(errors)} Abfragen fehlgeschlagen, z. B. {errors[0]}")
    return offers


def evaluate(offer, cities):
    """Prüft Stopps, Dauer und Reiselänge. Gibt None zurück, wenn unpassend."""
    dest = offer.get("destination")
    city = cities.get(dest)
    if not city or dest in EXCLUDE or not offer.get("price"):
        return None
    if offer.get("origin_airport", ORIGIN) != ORIGIN:
        return None
    if not offer.get("departure_at") or not offer.get("return_at"):
        return None
    if offer.get("transfers") is None or offer.get("return_transfers") is None:
        return None
    out, back = offer["departure_at"][:10], offer["return_at"][:10]
    days = (date.fromisoformat(back) - date.fromisoformat(out)).days
    stops = max(offer["transfers"], offer["return_transfers"])
    cap, max_stops, min_days = next(t[1:] for t in TIERS if city["km"] <= t[0])
    if stops > max_stops or days < min_days:
        return None
    longest = max(offer.get("duration_to") or 0, offer.get("duration_back") or 0)
    if longest > MAX_HOURS_ONE_WAY * 60:
        return None
    if stops >= 2:
        cap *= TWO_STOP_FACTOR
    return {"dest": dest, "city": city, "price": float(offer["price"]), "cap": cap,
            "stops": stops, "out": out, "back": back, "days": days,
            "airline": offer.get("airline") or "?", "link": offer.get("link") or ""}


def find_deals(candidates, state, today):
    """Pro Reiseziel höchstens ein Angebot: das günstigste, das die Regeln erfüllt."""
    deals = {}
    for c in candidates:
        past = [p for d, p in state["history"].get(c["dest"], {}).items()
                if d != today.isoformat()]
        median = statistics.median(past) if len(past) >= RELATIVE_MIN_DAYS else None
        c["median"] = median
        c["score"] = c["price"] / c["cap"]
        if median:
            c["score"] = min(c["score"], c["price"] / (median * RELATIVE_FACTOR))
        if c["score"] > 1:
            continue
        last = state["notified"].get(c["dest"])
        if last:
            age = (today - date.fromisoformat(last["date"])).days
            if age < REPEAT_AFTER_DAYS and c["price"] > last["price"] * REPEAT_IF_CHEAPER:
                continue
        best = deals.get(c["dest"])
        if not best or c["price"] < best["price"]:
            deals[c["dest"]] = c
    return sorted(deals.values(), key=lambda d: d["score"])


def update_history(candidates, state, today):
    cutoff = (today - timedelta(days=90)).isoformat()
    key = today.isoformat()
    for c in candidates:
        days = state["history"].setdefault(c["dest"], {})
        days[key] = min(days.get(key, c["price"]), c["price"])
    for dest, days in list(state["history"].items()):
        kept = {d: p for d, p in days.items() if d >= cutoff}
        if kept:
            state["history"][dest] = kept
        else:
            del state["history"][dest]


def swiss(iso):
    return date.fromisoformat(iso).strftime("%d.%m.%Y")


def build_message(deal):
    stops = {0: "Direktflug", 1: "1 Zwischenstopp"}.get(
        deal["stops"], f"{deal['stops']} Zwischenstopps")
    lines = [f"{swiss(deal['out'])} bis {swiss(deal['back'])} ({deal['days']} Tage)",
             f"{stops}, Airline {deal['airline']}, hin und zurück"]
    if deal["median"]:
        lines.append(f"Üblicher Tiefstpreis bisher: ca. CHF {deal['median']:.0f}")
    google = "https://www.google.com/travel/flights?" + urllib.parse.urlencode({
        "q": f"Flights from {ORIGIN} to {deal['dest']} on {deal['out']} through {deal['back']}",
        "curr": CURRENCY.upper(), "hl": "de"})
    is_super = deal["score"] <= SUPER_FACTOR
    message = {
        "title": ("Super-Schnäppchen! " if is_super else "Schnäppchen: ") + f"CHF {deal['price']:.0f}: Zürich - {deal['city']['name']} ({deal['city']['country']})",
        "message": "\n".join(lines), "tags": ["airplane"],
        "priority": 4 if is_super else 2, "click": google,
        "actions": [{"action": "view", "label": "Google Flights", "url": google}],
    }
    if deal["link"].startswith("/"):
        message["actions"].append({"action": "view", "label": "Aviasales",
                                   "url": "https://www.aviasales.com" + deal["link"]})
    return message


def send(topic, message):
    headers = {}
    if os.environ.get("NTFY_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["NTFY_TOKEN"]
    http_json(NTFY_SERVER, headers, {"topic": topic, **message})


def main():
    dry_run = "--dry-run" in sys.argv
    topic = os.environ.get("NTFY_TOPIC", "").strip()
    token = os.environ.get("TRAVELPAYOUTS_TOKEN", "").strip()
    if not topic and not dry_run:
        sys.exit("NTFY_TOPIC fehlt.")
    if "--test" in sys.argv:
        send(topic, {"title": "Flugalarm funktioniert", "tags": ["airplane"],
                     "message": "Ab jetzt kommen hier günstige Flüge ab Zürich an."})
        print("Test-Benachrichtigung gesendet.")
        return
    if not token:
        sys.exit("TRAVELPAYOUTS_TOKEN fehlt.")

    today = date.today()
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            state = json.load(f)
    except FileNotFoundError:
        state = {"history": {}, "notified": {}}

    cities = load_cities()
    offers = fetch_offers(token, today)
    candidates = [c for c in (evaluate(o, cities) for o in offers) if c]
    print(f"{len(offers)} Angebote geladen, {len(candidates)} passen, "
          f"{len({c['dest'] for c in candidates})} Reiseziele.")
    if not offers:
        sys.exit("Keine Daten erhalten. Token und MARKETS prüfen.")

    deals = find_deals(candidates, state, today)
    print(f"{len(deals)} besonders günstige Angebote.")
    if dry_run:
        for d in deals:
            m = build_message(d)
            print("-", m["title"], "|", m["message"].replace("\n", " | "))
        return

    update_history(candidates, state, today)
    try:
        for deal in deals[:MAX_ALERTS_PER_RUN]:
            send(topic, build_message(deal))
            state["notified"][deal["dest"]] = {"date": today.isoformat(),
                                               "price": deal["price"]}
            time.sleep(1)
    finally:
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=1, sort_keys=True)


if __name__ == "__main__":
    main()
