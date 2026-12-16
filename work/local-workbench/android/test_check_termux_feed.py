#!/usr/bin/env python3
"""Offline unit tests for the Android live-feed diagnostic helpers."""
import importlib.util
import unittest
from pathlib import Path

helper_path = Path(__file__).with_name("check-termux-feed.py")
spec = importlib.util.spec_from_file_location("check_termux_feed", helper_path)
if spec is None or spec.loader is None:
    raise RuntimeError(f"Cannot load diagnostic helper: {helper_path}")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
audit_series = module.audit_series


class AuditSeriesTests(unittest.TestCase):
    def test_reports_ordered_unique_on_grid_series(self):
        result = audit_series(
            [{"time": 300}, {"time": 600}, {"time": 900}],
            300,
        )
        self.assertEqual(result["rows"], 3)
        self.assertEqual(result["invalid_timestamp_rows"], 0)
        self.assertTrue(result["ordered"])
        self.assertTrue(result["unique_timestamps"])
        self.assertEqual(result["off_interval_grid"], 0)
        self.assertEqual(result["missing_slots_between_rows"], 0)

    def test_reports_gaps_without_filling_them(self):
        result = audit_series(
            [{"time": 300}, {"time": 900}, {"time": 1500}],
            300,
        )
        self.assertEqual(result["missing_slots_between_rows"], 2)
        self.assertEqual(result["rows"], 3)

    def test_reports_duplicates_and_invalid_timestamps(self):
        result = audit_series(
            [{"time": 300}, {"time": 300}, {"time": "bad"}, {"time": 650}],
            300,
        )
        self.assertEqual(result["invalid_timestamp_rows"], 1)
        self.assertFalse(result["unique_timestamps"])
        self.assertEqual(result["off_interval_grid"], 1)

    def test_rejects_boolean_and_non_finite_timestamps(self):
        result = audit_series(
            [
                {"time": 300},
                {"time": True},
                {"time": float("nan")},
                {"time": float("inf")},
                {"time": 600},
            ],
            300,
        )
        self.assertEqual(result["invalid_timestamp_rows"], 3)
        self.assertTrue(result["ordered"])
        self.assertTrue(result["unique_timestamps"])
        self.assertEqual(result["off_interval_grid"], 0)
        self.assertEqual(result["missing_slots_between_rows"], 0)


if __name__ == "__main__":
    unittest.main()
