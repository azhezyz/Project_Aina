"""Route-specific permissions for existing Aina accounts."""
import hashlib
import os
import re
import secrets

from flask import Blueprint, abort, g, jsonify, request
from google.api_core.exceptions import GoogleAPIError
from google.auth.exceptions import GoogleAuthError
from google.cloud import firestore
from google.cloud.firestore_v1.base_query import FieldFilter

import cloud_sync

blueprint = Blueprint("cloud_share", __name__, url_prefix="/api/shares")
ROLES = ("viewer", "copy", "editor")
LOCAL_PLACES = frozenset("yasaka ninen kiyomizu arabica coffee kennin kodaiji maruyama sannen gion".split())


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


@blueprint.before_request
def check_user():
    g.allowed = set(os.getenv("AINA_ALLOWED_HASHES", "").split(","))
    if g.email_hash not in g.allowed or request.headers.get("X-Aina-Scope") != g.scope:
        abort(403)
    if request.headers.get("Origin", os.environ["AINA_ORIGIN"]) != os.environ["AINA_ORIGIN"]:
        abort(403)
    if not os.getenv("AINA_DATABASE"):
        abort(503)
    if request.method == "POST":
        request.max_content_length = cloud_sync.MAX_BYTES
        if request.mimetype != "application/json":
            abort(415)
        try:
            g.body = request.get_json()
        except RecursionError:
            abort(400)
        if not isinstance(g.body, dict):
            abort(400)


@blueprint.errorhandler(GoogleAPIError)
@blueprint.errorhandler(GoogleAuthError)
@blueprint.errorhandler(ValueError)
def unavailable(_):
    return jsonify(error="share_unavailable"), 503


def workspace_ref(owner):
    return cloud_sync.database().document("users", owner, "workspace", "current")


def get_route(workspace, route_id):
    if not workspace["data"]:
        return None
    return next((r for r in workspace["data"]["trip"]["routes"] if r["id"] == route_id), None)


def public_trip(share_id, route):
    # Build the response from a whitelist. Do not forward the owner's saved place
    # records, which may contain personal labels, ordering and other context.
    shared = {"id": "shared-" + share_id, "name": route["name"], "color": route["color"],
              "status": route["status"], "stops": route["stops"]}
    places = [{"placeId": key[7:]} for key in dict.fromkeys(route["stops"]) if key.startswith("google:")]
    return {"schemaVersion": 5, "routes": [shared], "activeRouteId": shared["id"],
            "visibleIds": [shared["id"]], "pinnedIds": [], "savedPlaces": places}


def summary(share_id, grant, route):
    result = {"id": share_id, "revision": grant["revision"], "role": grant["role"],
              "name": route["name"] if route else None, "count": len(route["stops"]) if route else 0}
    if grant["owner"] == g.scope:
        result.update(routeId=grant["route"], recipient=grant["hint"])
    return result


@blueprint.get("")
def listing():
    db = cloud_sync.database()
    workspaces = {}
    result = {"incoming": [], "outgoing": []}
    for group, field, identity in (("incoming", "recipient", g.email_hash), ("outgoing", "owner", g.scope)):
        query = db.collection("routeShares").where(filter=FieldFilter(field, "==", identity))
        for doc in query.stream():
            grant = doc.to_dict()
            owner = grant["owner"]
            if group == "incoming" and grant["sender"] not in g.allowed:
                continue
            if owner not in workspaces:
                workspaces[owner] = cloud_sync.workspace(workspace_ref(owner).get())
            route = get_route(workspaces[owner], grant["route"])
            if route or group == "outgoing":
                result[group].append(summary(doc.id, grant, route))
    return jsonify(result)


def transact(callback):
    return firestore.transactional(callback)(cloud_sync.database().transaction())


@blueprint.post("")
def invite():
    body = g.body
    route_id, role, email = body.get("routeId"), body.get("role"), body.get("email")
    if role not in ROLES or not cloud_sync.text(route_id) or not cloud_sync.text(email, 320):
        abort(400)
    email = email.strip().lower()
    recipient = digest(email)
    if recipient not in g.allowed or recipient == g.email_hash or "@" not in email:
        return jsonify(error="recipient_unavailable"), 422
    share_id = digest(g.scope + ":" + route_id + ":" + recipient)
    ref = cloud_sync.database().document("routeShares", share_id)
    local, domain = email.rsplit("@", 1)
    grant = {"owner": g.scope, "sender": g.email_hash, "route": route_id, "recipient": recipient,
             "hint": local[:1] + "•••" + local[-1:] + "@" + domain,
             "role": role, "revision": secrets.token_hex(16)}

    def create(tx):
        if ref.get(transaction=tx).exists:
            return {"error": "already_shared"}, 409
        current = cloud_sync.workspace(workspace_ref(g.scope).get(transaction=tx))
        route = get_route(current, route_id)
        if not route or route["stops"] != body.get("stops") or route["name"] != body.get("name"):
            return {"error": "sync_first"}, 409
        tx.set(ref, grant)
        return summary(share_id, grant, route), 201

    return transact(create)


def update_stops(workspace, route, stops):
    if not cloud_sync.identifiers(stops) or len(stops) != len(set(stops)):
        abort(400)
    if any(key not in LOCAL_PLACES and not re.fullmatch(r"google:[A-Za-z0-9_-]+", key) for key in stops):
        abort(400)
    trip = workspace["data"]["trip"]
    route["stops"] = stops
    cloud_sync.trim_schedule(route)
    route["status"] = "draft"
    existing = {p["placeId"] for p in trip["savedPlaces"]}
    for key in stops:
        if key.startswith("google:") and key[7:] not in existing:
            trip["savedPlaces"].append({"placeId": key[7:]})
    # The existing sync protocol retains private labels, pins, favorites and preferences.
    return cloud_sync.encode_workspace(workspace["data"])


@blueprint.route("/<share_id>", methods=["GET", "POST"])
def access(share_id):
    if not re.fullmatch(r"[0-9a-f]{64}", share_id):
        abort(404)
    ref = cloud_sync.database().document("routeShares", share_id)
    body = g.body if request.method == "POST" else {}
    action = body.get("action") if request.method == "POST" else "view"

    def handle(tx):
        snapshot = ref.get(transaction=tx)
        if not snapshot.exists:
            abort(404)
        grant = snapshot.to_dict()
        owner = grant["owner"] == g.scope
        recipient = grant["recipient"] == g.email_hash and grant["sender"] in g.allowed
        if not owner and not recipient:
            abort(404)
        if request.method == "POST" and grant["revision"] != body.get("revision"):
            return {"error": "changed"}, 409
        if action in ("role", "revoke"):
            if not owner:
                abort(403)
            if action == "revoke":
                tx.delete(ref)
                return {"revoked": True}
            if body.get("role") not in ROLES:
                abort(400)
            grant.update(role=body["role"], revision=secrets.token_hex(16))
            tx.set(ref, grant)
            return {"role": grant["role"], "revision": grant["revision"]}
        if not recipient:
            abort(403)
        if action == "edit" and grant["role"] != "editor":
            abort(403)
        if action == "copy" and grant["role"] != "copy":
            abort(403)
        if action not in ("edit", "copy", "view"):
            abort(400)
        source = workspace_ref(grant["owner"])
        current = cloud_sync.workspace(source.get(transaction=tx))
        route = get_route(current, grant["route"])
        if not route:
            abort(404)
        if action == "edit":
            if type(body.get("version")) is not int or body["version"] != current["version"]:
                return {"error": "changed"}, 409
            encoded = update_stops(current, route, body.get("stops"))
            current["version"] += 1
            tx.set(source, {"version": current["version"], "json": encoded, "updatedAt": firestore.SERVER_TIMESTAMP})
        return {**summary(share_id, grant, route), "version": current["version"],
                "trip": public_trip(share_id, route)}

    return transact(handle)
