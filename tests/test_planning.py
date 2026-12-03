"""No network or account needed. Run from the project root using unittest."""
import json
import unittest
from werkzeug.exceptions import BadRequest
from cloud_sync import encode_workspace
from cloud_share import public_trip, update_stops


def example():
    route = dict(id="r", name="Walk", color="#156449", status="draft", stops=["ninen", "yasaka"],
                 schedule=dict(start=540, stays={"ninen": 35}, hours={"ninen": {"open": 1200, "close": 60}}))
    journey = dict(id="j", name="Kyoto", startDate="2026-12-31", days=["r"], unassigned=["coffee"],
                   poolSchedule={"stays": {"coffee": 45}, "hours": {}})
    return dict(trip=dict(schemaVersion=5, routes=[route], visibleIds=["r"], activeRouteId="r",
                          pinnedIds=[], savedPlaces=[], journeys=[journey]), preferences=None)


class PlanningTests(unittest.TestCase):
    def test_round_trip_and_old_data(self):
        data = example()
        self.assertEqual(json.loads(encode_workspace(data)), data)
        del data["trip"]["journeys"]
        del data["trip"]["routes"][0]["schedule"]
        self.assertEqual(json.loads(encode_workspace(data)), data)

    def test_invalid_dates_references_and_minutes(self):
        for field, value in (("days", ["missing"]), ("days", ["r", "r"]), ("startDate", "2027-02-29")):
            data = example()
            data["trip"]["journeys"][0][field] = value
            with self.assertRaises(BadRequest):
                encode_workspace(data)
        for value in (-1, True, 1440):
            data = example()
            data["trip"]["routes"][0]["schedule"]["start"] = value
            with self.assertRaises(BadRequest):
                encode_workspace(data)

    def test_sharing_keeps_dates_and_times_private(self):
        data = example()
        route = data["trip"]["routes"][0]
        shared = public_trip("share", route)
        self.assertNotIn("journeys", shared)
        self.assertNotIn("schedule", shared["routes"][0])
        edited = json.loads(update_stops({"data": data}, route, ["yasaka", "coffee"]))
        schedule = edited["trip"]["routes"][0]["schedule"]
        self.assertEqual(schedule, {"start": 540, "stays": {}, "hours": {}})
        self.assertEqual(edited["trip"]["journeys"][0]["days"], ["r"])
