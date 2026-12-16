#!/usr/bin/env python3
"""Offline unit tests for the Android live-feed diagnostic helpers."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from check_termux_feed import audit_series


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


if __name__ == "__main__":
    unittest.main()
