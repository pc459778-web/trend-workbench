#!/usr/bin/env python3
"""Probe the running Android Trend Workbench against live candle and derivatives APIs.

Run from the repository root while the Termux server is running:
  python work/local-workbench/android/check-termux-feed.py
"""
import argparse
import json
import math
import sys
import time
from urllib.error import URLError
from urllib.request import urlopen


def get_json(base_url, path):
    with urlopen(base_url.rstrip("/") + path, timeout=30) as response:
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status} for {path}")
        return json.loads(response.read().decode("utf-8"))


def audit_series(rows, interval_seconds):
    times = [row.get("time") if isinstance(row, dict) else None for row in rows]
    valid = [
        value for value in times
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    ]
    missing_slots = 0
    for left, right in zip(valid, valid[1:]):
        delta = right - left
        if delta > interval_seconds:
            missing_slots += max(0, round(delta / interval_seconds) - 1)
    return {
        "rows": len(rows),
        "invalid_timestamp_rows": len(rows) - len(valid),
        "ordered": valid == sorted(valid),
        "unique_timestamps": len(set(valid)) == len(valid),
        "off_interval_grid": sum(1 for value in valid if value <= 0 or value % interval_seconds != 0),
        "missing_slots_between_rows": missing_slots,
        "latest_sample_age_seconds": round(time.time() - max(valid), 1) if valid else None,
    }


def series_warnings(audit, max_age_seconds):
    warnings = []
    if audit["rows"] == 0 or audit["invalid_timestamp_rows"]:
        warnings.append("missing or invalid timestamps")
    if not audit["ordered"] or not audit["unique_timestamps"] or audit["off_interval_grid"]:
        warnings.append("timestamp order, uniqueness or interval grid is invalid")
    if audit["missing_slots_between_rows"]:
        warnings.append(f'{audit["missing_slots_between_rows"]} missing interval slots')
    age = audit["latest_sample_age_seconds"]
    if age is None:
        warnings.append("no timestamped samples")
    elif age < -30:
        warnings.append("latest sample timestamp is in the future")
    elif age > max_age_seconds:
        warnings.append(f"latest sample is stale ({age:.1f}s old)")
    return warnings


def check_candles(base_url, symbol):
    path = f"/api/candles?market=crypto&symbol={symbol}&interval=1h&limit=800"
    data = get_json(base_url, path)
    if not isinstance(data, dict):
        raise RuntimeError(f"Malformed candle response for {symbol}: expected an object")
    candles = data.get("candles")
    instrument = data.get("instrument")
    if not isinstance(instrument, dict) or instrument.get("symbol") != symbol or data.get("interval") != "1h":
        raise RuntimeError(f"Unexpected candle identity for {symbol}")
    if not isinstance(candles, list) or not candles:
        raise RuntimeError(f"No hourly candles returned for {symbol}")
    audit = audit_series(candles, 3600)
    warnings = series_warnings(audit, 3 * 3600)
    if warnings:
        raise RuntimeError(f"Candle health check failed for {symbol}: {warnings}; audit={audit}")
    return {"symbol": symbol, "audit": audit, "warnings": warnings}


def check_metrics(base_url, venue, query):
    data = get_json(base_url, "/api/perpetual-metrics?symbol=BTCUSDT&interval=5m" + query)
    if not isinstance(data, dict):
        raise RuntimeError(f"Malformed derivatives response for {venue}: expected an object")
    if data.get("symbol") != "BTCUSDT" or data.get("interval") != "5m" or data.get("venue") != venue:
        raise RuntimeError(f"Unexpected derivatives identity for {venue}")
    if data.get("status") not in ("ready", "partial", "unavailable"):
        raise RuntimeError(f"Invalid provider status for {venue}: {data.get('status')!r}")
    flow, oi = data.get("flow"), data.get("openInterest")
    if not isinstance(flow, list) or not isinstance(oi, list):
        raise RuntimeError(f"Missing derivatives series for {venue}")
    if not all(isinstance(row, dict) for row in flow):
        raise RuntimeError(f"Malformed flow sample from {venue}: expected objects")
    if not all(isinstance(row, dict) for row in oi):
        raise RuntimeError(f"Malformed open-interest sample from {venue}: expected objects")
    flow_audit, oi_audit = audit_series(flow, 300), audit_series(oi, 300)
    max_sample_age = 3 * (300 if data["interval"] == "5m" else 900)
    diagnostic_warnings = []
    for label, audit in (("flow", flow_audit), ("openInterest", oi_audit)):
        if audit["invalid_timestamp_rows"] or not audit["ordered"] or not audit["unique_timestamps"] or audit["off_interval_grid"]:
            raise RuntimeError(f"Invalid {label} timestamps from {venue}: {audit}")
        for warning in series_warnings(audit, max_sample_age):
            diagnostic_warnings.append(f"{label}: {warning}")
    as_of = data.get("asOf")
    if not isinstance(as_of, (int, float)) or isinstance(as_of, bool) or not math.isfinite(as_of):
        raise RuntimeError(f"Invalid asOf timestamp from {venue}")
    response_age = time.time() - as_of / 1000
    if response_age < -30 or response_age > 120:
        raise RuntimeError(f"Stale or future response timestamp from {venue}: {response_age:.1f}s")
    if venue == "OKX USDT-SWAP" and any(row.get("timestampBasis") != "unknown" for row in oi):
        raise RuntimeError("OKX OI timestamp basis changed; review the adapter before scoring it")
    if venue == "Binance USDⓈ-M" and any(row.get("timestampBasis") != "candle_close" for row in oi):
        raise RuntimeError("Unexpected Binance OI timestamp basis")
    provider_warnings = data.get("warnings", [])
    if not isinstance(provider_warnings, list) or not all(isinstance(item, str) for item in provider_warnings):
        raise RuntimeError(f"Malformed provider warnings from {venue}: expected a list of strings")
    return {
        "venue": venue,
        "status": data["status"],
        "response_age_seconds": round(response_age, 1),
        "flow": flow_audit,
        "open_interest": oi_audit,
        "funding_rate_present": data.get("fundingRate") is not None,
        "warnings": provider_warnings + diagnostic_warnings,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:43127")
    args = parser.parse_args()
    report = {"base_url": args.base_url, "candles": [], "derivatives": []}
    try:
        for symbol in ("XRPUSDT", "BTCUSDT"):
            report["candles"].append(check_candles(args.base_url, symbol))
        report["derivatives"].append(check_metrics(args.base_url, "Binance USDⓈ-M", ""))
        report["derivatives"].append(check_metrics(args.base_url, "OKX USDT-SWAP", "&venue=okx"))
    except (URLError, TimeoutError, ValueError, KeyError, TypeError, RuntimeError) as error:
        print(json.dumps({"ok": False, "error": str(error), "partial_report": report}, ensure_ascii=False, indent=2))
        return 1
    report["ok"] = True
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("Note: partial/unavailable provider status is reported honestly; endpoint reachability is not a guarantee of complete evidence.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
