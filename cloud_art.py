"""Account-scoped, explicitly saved PNG posters for the private Aina site."""
import base64
import hashlib
import os
import time

from flask import Blueprint, Response, abort, g, jsonify, request
from google.cloud import firestore

import art_backend
from cloud_sync import database

blueprint = Blueprint("artworks", __name__, url_prefix="/api/artworks")
MAX_ITEMS = 20
MAX_BYTES = 6 * 1024 * 1024
CHUNK = 768 * 1024
POSTER_SIZES = {(1024, 1280), (1440, 1440), (1440, 1920), (1080, 1920),
                (1920, 1080), (1984, 2806), (2806, 3969)}


@blueprint.before_request
def artwork_account():
    if not os.getenv("AINA_DATABASE"):
        abort(404)
    if request.headers.get("X-Aina-Scope") != g.scope:
        abort(409)
    g.artworks = database().collection("users").document(g.scope).collection("artworks")


def _items(transaction=None):
    snapshot = g.artworks.document("index").get(transaction=transaction)
    return (snapshot.to_dict() or {}).get("items", [])


def _chunks(item):
    for i in range(item["parts"]):
        yield g.artworks.document(f'{item["id"]}-{i}')


def _find(items, artwork_id):
    for item in items:
        if item["id"] == artwork_id:
            return item
    abort(404)


@blueprint.get("")
def artwork_index():
    return jsonify(items=_items(), limit=MAX_ITEMS)


def _store(transaction, item, png):
    # Serialize catalog changes and all chunks in one commit, including retries.
    items = _items(transaction)
    if any(entry["id"] == item["id"] for entry in items):
        return "saved"
    if len(items) >= MAX_ITEMS:
        return "full"
    for i, ref in enumerate(_chunks(item)):
        transaction.set(ref, {"png": png[i * CHUNK:(i + 1) * CHUNK]})
    transaction.set(g.artworks.document("index"), {"items": [item, *items]})
    return "created"


@blueprint.post("")
def artwork_save():
    if request.mimetype != "application/json":
        abort(415)
    request.max_content_length = 4 * (MAX_BYTES // 3) + 4096
    body = request.get_json()
    if not isinstance(body, dict):
        abort(400)
    title, style, image = (body.get(key) for key in ("title", "style", "image"))
    if (not isinstance(title, str) or len(title) > 100
            or not isinstance(style, str) or style not in (*art_backend.STYLES, "route-poster")
            or not isinstance(image, str) or not image.startswith(art_backend.PNG_PREFIX)):
        abort(400)
    encoded = image[len(art_backend.PNG_PREFIX):]
    if len(encoded) > 4 * (MAX_BYTES // 3):
        abort(413)
    try:
        art_backend.check_png(encoded, sizes=POSTER_SIZES)
        png = base64.b64decode(encoded, validate=True)
        title.encode("utf-8")
    except ValueError:
        abort(400)
    item = {
        "id": hashlib.sha256(png).hexdigest(),
        "title": title.strip(),
        "style": style,
        "created": int(time.time() * 1000),
        "parts": (len(png) + CHUNK - 1) // CHUNK,
    }
    result = firestore.transactional(_store)(database().transaction(), item, png)
    return jsonify(result=result), 409 if result == "full" else 200


@blueprint.get("/<artwork_id>")
def artwork_read(artwork_id):
    item = _find(_items(), artwork_id)
    documents = {doc.id: doc.to_dict()["png"] for doc in database().get_all(list(_chunks(item))) if doc.exists}
    if len(documents) != item["parts"]:
        abort(404)
    png = b"".join(documents[ref.id] for ref in _chunks(item))
    if hashlib.sha256(png).hexdigest() != item["id"]:
        abort(500)
    return Response(png, mimetype="image/png")


def _remove(transaction, artwork_id):
    items = _items(transaction)
    item = _find(items, artwork_id)
    for ref in _chunks(item):
        transaction.delete(ref)
    items.remove(item)
    transaction.set(g.artworks.document("index"), {"items": items})


@blueprint.post("/<artwork_id>/remove")
def artwork_remove(artwork_id):
    firestore.transactional(_remove)(database().transaction(), artwork_id)
    return "", 204
