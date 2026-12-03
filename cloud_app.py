"""Aina's private Cloud Run entry point. All routes require Google IAP."""
import hashlib
import json
import os

from flask import Flask, Response, abort, g, jsonify, request, send_from_directory
import jwt

import art_backend
import cloud_art
import cloud_sync
import cloud_share
import cloud_memories

app = Flask(__name__, static_folder=None)
app.register_blueprint(cloud_sync.api)
app.register_blueprint(cloud_art.blueprint)
app.register_blueprint(cloud_share.blueprint)
app.register_blueprint(cloud_memories.blueprint)
app.config["MAX_CONTENT_LENGTH"] = art_backend.MAX_REQUEST_BYTES
audience = os.environ["IAP_AUDIENCE"]
site = os.environ["AINA_ORIGIN"]
owner_hash = os.environ["AINA_OWNER_HASH"]
keys = jwt.PyJWKClient("https://www.gstatic.com/iap/verify/public_key-jwk", timeout=6)
editor = art_backend.ArtMapEditor()


@app.before_request
def authenticate():
    assertion = request.headers.get("X-Goog-IAP-JWT-Assertion")
    if not assertion:
        abort(403)
    try:
        public_key = keys.get_signing_key_from_jwt(assertion).key
        identity = jwt.decode(
            assertion, public_key, algorithms=["ES256"], audience=audience,
            issuer="https://cloud.google.com/iap", leeway=30,
            options={"require": ["iat", "exp", "sub", "email"]},
        )
    except jwt.PyJWKClientConnectionError:
        abort(503)
    except jwt.PyJWTError:
        abort(403)
    g.scope = hashlib.sha256(identity["sub"].encode()).hexdigest()
    g.email_hash = hashlib.sha256(identity["email"].strip().lower().encode()).hexdigest()
    g.owner = g.email_hash == owner_hash
    if request.method == "POST" and request.headers.get("Origin") != site:
        abort(403)


@app.after_request
def private_response(response):
    response.headers.update({
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "SAMEORIGIN",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Referrer-Policy": "strict-origin-when-cross-origin",
    })
    return response


@app.get("/local-config.js")
def configuration():
    config = {
        "cloudUserScope": g.scope,
        "cloudSyncEnabled": bool(os.getenv("AINA_DATABASE")),
        "googleMapsBrowserKey": os.getenv("AINA_GOOGLE_MAPS_BROWSER_KEY", ""),
    }
    return Response("window.AINA_CONFIG = " + json.dumps(config) + ";\n",
                    content_type="text/javascript; charset=utf-8")


@app.get("/api/art-map/status")
def status():
    return jsonify(configured=bool(os.getenv("OPENAI_API_KEY")), model=art_backend.MODEL,
                   styles=list(art_backend.STYLES), maxImageBytes=art_backend.MAX_IMAGE_BYTES,
                   googleKyoto=False)


@app.post("/api/art-map")
def generate():
    if request.mimetype != "application/json":
        abort(415)
    key = os.getenv("OPENAI_API_KEY")
    if not key:
        return jsonify(error={"code": "not_configured", "message": "Image service unavailable."}), 503
    try:
        image = editor.generate(request.get_data(cache=False), key, user_id=g.scope,
                                daily_limit=None if g.owner else 3)
    except art_backend.ArtError as exc:
        return jsonify(error={"code": exc.code, "message": str(exc)}), exc.status
    return jsonify(image=image)


@app.get("/")
@app.get("/<path:path>")
def atlas(path="index.html"):
    return send_from_directory("web", path)
