"""Private travel journals. Only the index is read when the gallery opens."""
import base64
import binascii
import datetime as dt
import json
import math
import os
import re

from flask import Blueprint, Response, abort, g, jsonify, request
from google.api_core.exceptions import GoogleAPIError
from google.auth.exceptions import GoogleAuthError
from google.cloud import firestore

from cloud_sync import database

blueprint = Blueprint("memories", __name__, url_prefix="/api/memories")
PHOTO_BYTES = 320 * 1024


def check(condition, code=400):
    if not condition:
        abort(code)


def identifier(value):
    check(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value))
    return value


def string(value, limit=1024, optional=False):
    check(isinstance(value, str) and (optional or value.strip()) and len(value) <= limit)
    value.encode("utf-8")
    return value


def validate(item):
    fields = {"id", "date", "country", "city", "note", "routeId", "title", "color",
              "stops", "visited", "km", "photos"}
    check(isinstance(item, dict) and item.keys() == fields)
    identifier(item["id"])
    check(dt.date.fromisoformat(string(item["date"], 10)).isoformat() == item["date"])
    for key in ("country", "city"):
        string(item[key], 80)
    string(item["note"], 4000, True)
    string(item["routeId"])
    string(item["title"])
    check(re.fullmatch(r"#[a-fA-F0-9]{6}", string(item["color"], 7)))
    km = item["km"]
    check(km is None or (type(km) in (int, float) and 0 <= km <= 100000 and math.isfinite(km)))
    stops = item["stops"]
    check(isinstance(stops, list) and 0 < len(stops) <= 300)
    ids = set()
    for stop in stops:
        check(isinstance(stop, dict) and stop.keys() == {"id", "label"})
        ids.add(string(stop["id"]))
        string(stop["label"], 160, True)
    visited = item["visited"]
    check(isinstance(visited, list) and all(isinstance(v, str) and v in ids for v in visited))
    check(len(set(visited)) == len(visited))
    photos = item["photos"]
    check(isinstance(photos, list) and len(photos) <= 6)
    check(len({identifier(p) for p in photos}) == len(photos))


def decode_uploads(data):
    check(isinstance(data, dict) and len(data) <= 6)
    uploads = {}
    for key, encoded in data.items():
        identifier(key)
        check(isinstance(encoded, str))
        image = base64.b64decode(encoded, validate=True)
        check(0 < len(image) <= PHOTO_BYTES, 413)
        check(image.startswith(b"\xff\xd8\xff") and image.endswith(b"\xff\xd9"))
        uploads[key] = image
    return uploads


def current(snap):
    if not snap.exists:
        return {"version": 0, "items": []}
    return {"version": snap.get("version"), "items": json.loads(snap.get("items"))}


def commit(tx, ref, version, key, item, uploads):
    index = current(ref.get(transaction=tx))
    check(index["version"] == version, 409)
    kept = [x for x in index["items"] if x["id"] != key]
    old = next((x for x in index["items"] if x["id"] == key), None)
    check(item is not None or old is not None, 404)
    previous = set(old["photos"]) if old else set()
    wanted = set(item["photos"]) if item else set()
    check(wanted - previous == uploads.keys())
    others = {p for x in kept for p in x["photos"]}
    check(not others.intersection(wanted))
    items = [item, *kept] if item else kept
    encoded = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
    check(len(items) <= 160 and len(wanted) + len(others) <= 80 and len(encoded.encode()) <= 800 * 1024, 413)
    for photo in previous - wanted:
        tx.delete(ref.collection("photos").document(photo))
    for photo, image in uploads.items():
        tx.set(ref.collection("photos").document(photo), {"jpeg": image})
    tx.set(ref, {"version": version + 1, "items": encoded})
    return {"version": version + 1, "items": items}


@blueprint.route("", methods=["GET", "POST"])
@blueprint.get("/photos/<photo>")
def memories(photo=None):
    check(request.headers.get("X-Aina-Scope") == g.scope, 403)
    check(request.headers.get("Origin", os.environ["AINA_ORIGIN"]) == os.environ["AINA_ORIGIN"], 403)
    check(os.getenv("AINA_DATABASE"), 503)
    try:
        db = database()
        ref = db.document("users", g.scope, "travel", "index")
        if photo:
            snap = ref.collection("photos").document(identifier(photo)).get()
            check(snap.exists, 404)
            return Response(snap.get("jpeg"), mimetype="image/jpeg")
        if request.method == "GET":
            return jsonify(current(ref.get()))
        request.max_content_length = 3 * 1024 * 1024
        check(request.mimetype == "application/json", 415)
        payload = request.get_json()
        check(isinstance(payload, dict) and type(payload.get("version")) is int and payload["version"] >= 0)
        key = identifier(payload.get("id"))
        check("item" in payload)
        item = payload["item"]
        if item is not None:
            validate(item)
            check(item["id"] == key)
        uploads = decode_uploads(payload.get("uploads", {}))
        return jsonify(firestore.transactional(commit)(db.transaction(), ref, payload["version"], key, item, uploads))
    except (GoogleAPIError, GoogleAuthError):
        abort(503)
    except (ValueError, RecursionError, OverflowError, binascii.Error):
        abort(400)
