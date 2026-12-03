"""Travel status validation and private sharing. No cloud credentials required."""
import json
import unittest
from unittest.mock import Mock

from werkzeug.exceptions import BadRequest
from cloud_share import public_trip, update_stops
from cloud_sync import encode_workspace, save


def example():
    route = dict(id="day", name="Walk", color="#156449", status="draft", stops=["ninen", "yasaka"])
    return dict(trip=dict(schemaVersion=5, routes=[route], visibleIds=["day"], activeRouteId="day",
                          pinnedIds=[], savedPlaces=[], travelProgress={"day": {"ninen": "visited", "yasaka": "skipped"}}),
                preferences=None)


class TravelProgressTests(unittest.TestCase):
    def test_round_trip_and_shared_edits(self):
        data = example()
        self.assertEqual(json.loads(encode_workspace(data)), data)
        route = data["trip"]["routes"][0]
        self.assertNotIn("travelProgress", public_trip("example", route))
        edited = json.loads(update_stops({"data": data}, route, ["yasaka", "coffee"]))
        self.assertEqual(edited["trip"]["travelProgress"], {"day": {"yasaka": "skipped"}})

    def test_only_known_marks_allowed(self):
        for invalid in ([], None, {"day": []}, {"day": {"a": True}}, {"day": {"b": {"lat": 0}}}):
            data = example()
            data["trip"]["travelProgress"] = invalid
            with self.assertRaises(BadRequest):
                encode_workspace(data)

    def test_old_clients_preserve_progress_but_new_clients_can_clear_it(self):
        ref = Mock()
        ref.get.return_value.to_dict.return_value = {"version": 2, "json": encode_workspace(example())}
        for old_client in (True, False):
            data = example()
            data["trip"]["routes"][0]["stops"] = ["ninen"]
            if old_client:
                del data["trip"]["travelProgress"]
            else:
                data["trip"]["travelProgress"] = {}
            result, status = save(Mock(), ref, 2, encode_workspace(data))
            self.assertEqual(status, 200)
            self.assertEqual(result["data"]["trip"]["travelProgress"], {"day": {"ninen": "visited"}} if old_client else {})
