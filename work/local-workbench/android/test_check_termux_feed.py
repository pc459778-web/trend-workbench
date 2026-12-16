#!/usr/bin/env python3
"""Offline unit tests for the Android live-feed diagnostic helpers."""
import importlib.util
import unittest
import time
from unittest.mock import patch
from pathlib import Path

helper_path = Path(__file__).with_name("check-termux-feed.py")
spec = importlib.util.spec_from_file_location("check_termux_feed", helper_path)
if spec is None or spec.loader is None:
    raise RuntimeError(f"Cannot load diagnostic helper: {helper_path}")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
audit_series = module.audit_series
series_warnings = module.series_warnings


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

    def test_warns_on_stale_samples_and_missing_slots(self):
        audit = {
            "rows": 2,
            "invalid_timestamp_rows": 0,
            "ordered": True,
            "unique_timestamps": True,
            "off_interval_grid": 0,
            "missing_slots_between_rows": 2,
            "latest_sample_age_seconds": 1200,
        }
        warnings = series_warnings(audit, 900)
        self.assertTrue(any("missing interval slots" in item for item in warnings))
        self.assertTrue(any("stale" in item for item in warnings))

    def test_warns_when_provider_has_no_samples(self):
        audit = {
            "rows": 0,
            "invalid_timestamp_rows": 0,
            "ordered": True,
            "unique_timestamps": True,
            "off_interval_grid": 0,
            "missing_slots_between_rows": 0,
            "latest_sample_age_seconds": None,
        }
        warnings = series_warnings(audit, 900)
        self.assertTrue(any("no timestamped samples" in item for item in warnings))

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


    def test_rejects_non_object_candle_response(self):
        with patch.object(module, "get_json", return_value=[]):
            with self.assertRaisesRegex(RuntimeError, "Malformed candle response"):
                module.check_candles("http://127.0.0.1:43127", "BTCUSDT")

    def test_rejects_non_object_derivatives_response(self):
        with patch.object(module, "get_json", return_value=[]):
            with self.assertRaisesRegex(RuntimeError, "Malformed derivatives response"):
                module.check_metrics("http://127.0.0.1:43127", "Binance USDⓈ-M", "")

    def test_rejects_non_object_derivative_samples(self):
        payload = {
            "symbol": "BTCUSDT",
            "interval": "5m",
            "venue": "Binance USDⓈ-M",
            "status": "partial",
            "flow": ["bad-row"],
            "openInterest": [],
            "asOf": time.time() * 1000,
            "warnings": [],
        }
        with patch.object(module, "get_json", return_value=payload):
            with self.assertRaisesRegex(RuntimeError, "Malformed flow sample"):
                module.check_metrics("http://127.0.0.1:43127", "Binance USDⓈ-M", "")

    def test_rejects_non_list_provider_warnings(self):
        payload = {
            "symbol": "BTCUSDT",
            "interval": "5m",
            "venue": "Binance USDⓈ-M",
            "status": "partial",
            "flow": [],
            "openInterest": [],
            "asOf": time.time() * 1000,
            "warnings": None,
        }
        with patch.object(module, "get_json", return_value=payload):
            with self.assertRaisesRegex(RuntimeError, "Malformed provider warnings"):
                module.check_metrics("http://127.0.0.1:43127", "Binance USDⓈ-M", "")


if __name__ == "__main__":
    unittest.main()
