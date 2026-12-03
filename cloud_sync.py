"""Private, versioned route snapshots for the signed-in Aina user."""
from datetime import date
from functools import cache
import json
import os
import re

from flask import Blueprint, abort, g, jsonify, request
from google.api_core.exceptions import GoogleAPIError
from google.auth.exceptions import GoogleAuthError
from google.cloud import firestore

api = Blueprint("cloud_sync", __name__)
# Allow space for the document path and metadata within Firestore's 1 MiB limit.
MAX_BYTES = 900 * 1024


@cache
def database():
    return firestore.Client(database=os.environ["AINA_DATABASE"])


def text(value, limit=1024):
    return isinstance(value, str) and 0 < len(value) <= limit


def identifiers(values):
    return isinstance(values, list) and all(text(item) for item in values)


def valid_schedule(schedule, stops, *, pool=False):
    if not isinstance(schedule, dict):
        return False
    def minute(n, maximum=1439):
        return type(n) is int and 0 <= n <= maximum
    if not pool and not minute(schedule.get("start")):
        return False
    stays, hours = schedule.get("stays", {}), schedule.get("hours", {})
    if not isinstance(stays, dict) or not isinstance(hours, dict):
        return False
    ids = set(stops)
    if not ids.issuperset(stays) or not ids.issuperset(hours):
        return False
    return all(minute(n, 1440) for n in stays.values()) and all(
        isinstance(v, dict) and minute(v.get("open")) and minute(v.get("close"))
        and v["open"] != v["close"] for v in hours.values())


def valid_journeys(journeys, routes):
    if not isinstance(journeys, list) or len(journeys) > 100:
        return False
    seen, assigned = set(), set()
    for item in journeys:
        if not isinstance(item, dict) or not text(item.get("id")) or not text(item.get("name"), 60):
            return False
        days, pool = item.get("days"), item.get("unassigned")
        if not identifiers(days) or len(days) > 90 or not identifiers(pool):
            return False
        if (item["id"] in seen or len(set(days)) != len(days) or len(set(pool)) != len(pool)
                or assigned.intersection(days) or not routes.issuperset(days)):
            return False
        start = item.get("startDate", "")
        if start != "":
            try:
                if not isinstance(start, str) or date.fromisoformat(start).isoformat() != start:
                    return False
                if (date.max - date.fromisoformat(start)).days < len(days) - 1:
                    return False
            except ValueError:
                return False
        if "poolSchedule" in item and not valid_schedule(item["poolSchedule"], pool, pool=True):
            return False
        assigned.update(days)
        seen.add(item["id"])
    return True


def trim_schedule(route):
    if "schedule" in route:
        for key in ("stays", "hours"):
            values = route["schedule"].get(key, {})
            route["schedule"][key] = {p: values[p] for p in route["stops"] if p in values}


def valid_route(route):
    if not isinstance(route, dict) or not text(route.get("id")) or not text(route.get("name")):
        return False
    if not identifiers(route.get("stops")) or route.get("status") not in ("draft", "complete"):
        return False
    if not text(route.get("color")) or not re.fullmatch(r"#[a-fA-F0-9]{6}", route["color"]):
        return False
    if "defaultName" in route and not text(route["defaultName"]):
        return False
    if "schedule" in route and not valid_schedule(route["schedule"], route["stops"]):
        return False
    origin = route.get("nameOrigin", {})
    return (isinstance(origin, dict) and type(origin.get("copies", 0)) is int
            and all(text(origin[field]) for field in ("preset", "text") if field in origin))


def valid_preferences(prefs):
    if prefs is None:
        return True
    if not isinstance(prefs, dict) or prefs.get("type", "roadmap") not in ("roadmap", "satellite", "terrain"):
        return False
    labels = prefs.get("labels", {})
    return isinstance(labels, dict) and all(isinstance(flag, bool) for flag in labels.values())


def trim_progress(trip):
    # Shared edits and older clients may have removed routes or individual stops.
    # Check-ins are private marks, never coordinates, timestamps or tracking data.
    if "travelProgress" not in trip:
        return
    progress = trip["travelProgress"]
    if not isinstance(progress, dict):
        abort(400)
    stops = {r["id"]: set(r["stops"]) for r in trip["routes"]}
    cleaned = {}
    for rid, marks in progress.items():
        if not isinstance(marks, dict) or any(v not in ("visited", "skipped") for v in marks.values()):
            abort(400)
        if rid in stops:
            current = {pid: status for pid, status in marks.items() if pid in stops[rid]}
            if current:
                cleaned[rid] = current
    trip["travelProgress"] = cleaned


def encode_workspace(data):
    if not isinstance(data, dict) or data.keys() != {"trip", "preferences"}:
        abort(400)
    trip = data["trip"]
    if not valid_preferences(data["preferences"]) or not isinstance(trip, dict) or trip.get("schemaVersion") != 5:
        abort(400)
    routes = trip.get("routes")
    if not isinstance(routes, list) or not all(valid_route(route) for route in routes):
        abort(400)
    ids = {route["id"] for route in routes}
    active, visible, pins = trip.get("activeRouteId"), trip.get("visibleIds"), trip.get("pinnedIds")
    if len(ids) != len(routes) or (active is not None and (not text(active) or active not in ids)):
        abort(400)
    if not identifiers(visible) or not ids.issuperset(visible) or not identifiers(pins) or len(pins) > 2:
        abort(400)
    if not valid_journeys(trip.get("journeys", []), ids):
        abort(400)
    trim_progress(trip)
    favorites = trip.get("favorites", [])
    if not isinstance(favorites, list):
        abort(400)
    for favorite in favorites:
        if not isinstance(favorite, dict) or not text(favorite.get("id")):
            abort(400)
        for key, limit in (("folder", 40), ("tags", 120), ("note", 500), ("icon", 8),
                           ("link", 1024), ("color", 7), ("photo", 42000)):
            field = favorite.get(key, "")
            if not isinstance(field, str) or len(field) > limit:
                abort(400)
        if favorite.get("photo") and not re.fullmatch(r"data:image/jpeg;base64,[A-Za-z0-9+/]+=*", favorite["photo"]):
            abort(400)
    places = trip.get("savedPlaces")
    if not isinstance(places, list):
        abort(400)
    for place in places:
        if not isinstance(place, dict) or not text(place.get("placeId")):
            abort(400)
        if "label" in place and not isinstance(place["label"], str):
            abort(400)
        if "number" in place and (type(place["number"]) is not int or not 0 < place["number"] < 2**53):
            abort(400)
    # Keep provider coordinates and their expiration timers in the device cache.
    trip["savedPlaces"] = [
        {key: place[key] for key in ("placeId", "number", "label") if key in place}
        for place in places
    ]
    encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    if len(encoded.encode("utf-8")) > MAX_BYTES:
        abort(413)
    return encoded


def workspace(snapshot):
    if not snapshot.exists:
        return {"version": 0, "data": None}
    doc = snapshot.to_dict()
    return {"version": doc["version"], "data": json.loads(doc["json"])}


def save(transaction, ref, expected, encoded):
    current = workspace(ref.get(transaction=transaction))
    if current["version"] != expected:
        return current, 409
    # Preserve newer fields when an already-open older client saves an unrelated edit.
    incoming = json.loads(encoded)
    previous = (current["data"] or {}).get("trip", {})
    trip = incoming["trip"]
    if "travelProgress" in previous and "travelProgress" not in trip:
        trip["travelProgress"] = previous["travelProgress"]
        encoded = encode_workspace(incoming)
    if "journeys" in previous and "journeys" not in trip:
        routes = {r["id"]: r for r in trip["routes"]}
        trip["journeys"] = previous["journeys"]
        for journey in trip["journeys"]:
            journey["days"] = [rid for rid in journey["days"] if rid in routes]
        for old in previous["routes"]:
            new = routes.get(old["id"])
            if new and "schedule" in old:
                new.setdefault("schedule", old["schedule"])
                trim_schedule(new)
        known = {p["placeId"] for p in trip["savedPlaces"]}
        pool = {pid for j in trip["journeys"] for pid in j["unassigned"]}
        trip["savedPlaces"].extend(p for p in previous["savedPlaces"]
            if p["placeId"] not in known and "google:" + p["placeId"] in pool)
        encoded = encode_workspace(incoming)
    if "favorites" in previous and "favorites" not in incoming["trip"]:
        incoming["trip"]["favorites"] = previous["favorites"]
        known = {p["placeId"] for p in incoming["trip"]["savedPlaces"]}
        used = {f["id"] for f in previous["favorites"]}
        incoming["trip"]["savedPlaces"].extend(p for p in previous["savedPlaces"]
            if p["placeId"] not in known and "google:" + p["placeId"] in used)
        encoded = encode_workspace(incoming)
    version = expected + 1
    transaction.set(ref, {"version": version, "json": encoded, "updatedAt": firestore.SERVER_TIMESTAMP})
    return {"version": version, "data": json.loads(encoded)}, 200


@api.route("/api/sync", methods=["GET", "POST"])
def sync():
    # A tab may outlive a Google account change. Only the verified IAP identity
    # chooses the document path. The page's scope is a stale-tab guard.
    if request.headers.get("X-Aina-Scope") != g.scope:
        abort(403)
    if request.headers.get("Origin", os.environ["AINA_ORIGIN"]) != os.environ["AINA_ORIGIN"]:
        abort(403)
    if not os.getenv("AINA_DATABASE"):
        return jsonify(error="sync_disabled"), 503
    if request.method == "POST":
        request.max_content_length = MAX_BYTES
        if request.mimetype != "application/json":
            abort(415)
        try:
            payload = request.get_json()
            if not isinstance(payload, dict) or type(payload.get("version")) is not int or payload["version"] < 0:
                abort(400)
            encoded = encode_workspace(payload.get("data"))
        except (RecursionError, ValueError):
            abort(400)
    try:
        db = database()
        ref = db.document("users", g.scope, "workspace", "current")
        if request.method == "POST":
            # The SDK wrapper tracks retry IDs, so keep it local to this request.
            commit = firestore.transactional(save)
            result, status = commit(db.transaction(), ref, payload["version"], encoded)
            return jsonify(result), status
        return jsonify(workspace(ref.get()))
    except (GoogleAPIError, GoogleAuthError, ValueError):
        return jsonify(error="sync_unavailable"), 503
