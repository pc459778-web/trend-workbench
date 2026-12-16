"""Verify the locally served application from a relocated extraction directory."""
import http.client
import json
import queue
import re
import socket
import subprocess
import threading
import time


def read_local(port, path):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
    try:
        conn.request("GET", path)
        response = conn.getresponse()
        body = response.read()
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status} on {path}: {body[:180]!r}")
        return body
    finally:
        conn.close()


def audit_series(samples, interval_seconds, basis_key=None):
    """Return a transparent integrity summary without treating sparse evidence as complete."""
    times = [sample.get("time") for sample in samples]
    numeric = [value for value in times if isinstance(value, (int, float))]
    ordered = numeric == sorted(numeric)
    unique = len(set(numeric)) == len(numeric)
    off_grid = sum(1 for value in numeric if value <= 0 or value % interval_seconds != 0)
    missing_slots = 0
    for left, right in zip(numeric, numeric[1:]):
        steps = round((right - left) / interval_seconds)
        if steps > 1:
            missing_slots += steps - 1
    basis_counts = {}
    if basis_key:
        for sample in samples:
            basis = sample.get(basis_key, "missing")
            basis_counts[basis] = basis_counts.get(basis, 0) + 1
    latest_age_seconds = round(time.time() - max(numeric), 1) if numeric else None
    return {
        "rows": len(samples),
        "invalid_timestamp_rows": len(samples) - len(numeric),
        "ordered": ordered,
        "unique_timestamps": unique,
        "off_interval_grid": off_grid,
        "missing_slots_between_rows": missing_slots,
        "latest_sample_age_seconds": latest_age_seconds,
        "timestamp_basis": basis_counts,
    }


def audit_perpetual_metrics(metrics, venue, interval_seconds):
    flow = metrics["flow"]
    oi = metrics["openInterest"]
    flow_audit = audit_series(flow, interval_seconds)
    oi_audit = audit_series(oi, interval_seconds, "timestampBasis")
    assert flow_audit["invalid_timestamp_rows"] == 0
    assert oi_audit["invalid_timestamp_rows"] == 0
    assert flow_audit["ordered"] and flow_audit["unique_timestamps"]
    assert oi_audit["ordered"] and oi_audit["unique_timestamps"]
    assert flow_audit["off_interval_grid"] == 0
    assert oi_audit["off_interval_grid"] == 0
    for sample in flow:
        assert sample["takerBuyBase"] >= 0 and sample["takerSellBase"] >= 0
    for sample in oi:
        assert sample["openInterestUsd"] > 0
    if venue == "OKX USDT-SWAP":
        assert all(sample["timestampBasis"] == "unknown" for sample in oi)
        if oi:
            assert metrics["status"] != "ready"
            assert any("时间戳" in warning or "timestamp" in warning.lower() for warning in metrics["warnings"])
    else:
        assert all(sample["timestampBasis"] == "candle_close" for sample in oi)
    if metrics["status"] == "ready":
        assert len(flow) >= 1 and len(oi) >= 2 and metrics["fundingRate"] is not None
        assert all(sample["timestampBasis"] != "unknown" for sample in oi)
    as_of_age = round(time.time() - metrics["asOf"] / 1000, 1)
    report = {
        "venue": venue,
        "symbol": metrics["symbol"],
        "interval": metrics["interval"],
        "status": metrics["status"],
        "response_age_seconds": as_of_age,
        "funding_rate_present": metrics["fundingRate"] is not None,
        "flow": flow_audit,
        "open_interest": oi_audit,
        "warnings": metrics["warnings"],
    }
    print("DERIVATIVES_AUDIT " + json.dumps(report, ensure_ascii=False, sort_keys=True))
    return report


def check_server(resources, host_node, check_feed):
    process = subprocess.Popen(
        [host_node, str(resources / "server.mjs"), "--port", "0", "--announce-ready"],
        cwd=resources.parent, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    ready = queue.Queue()
    threading.Thread(target=lambda: ready.put(process.stdout.readline()), daemon=True).start()
    try:
        result = re.fullmatch(r"TREND_WORKBENCH_READY (\d+)\s*", ready.get(timeout=20))
        assert result, "Service did not emit the launcher handshake"
        port = int(result[1])
        lease = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        lease.request("GET", "/session")
        session = lease.getresponse()
        try:
            assert session.status == 200 and session.readline() == b"event: connected\n"
            health = json.loads(read_local(port, "/health"))
            assert health["pid"] == process.pid and health["activeWindows"] == 1
            manifest = json.loads((resources / "build-info.json").read_text(encoding="utf-8"))
            assert health["version"] == manifest["version"]
            assert re.fullmatch(r"[a-f0-9]{64}", manifest["buildId"]) and health["buildId"] == manifest["buildId"]
            assert "趋势判断工作台" in read_local(port, "/").decode()
            script = read_local(port, "/app.js")
            assert b"https://x.com/bi_9527zx" in script and b"https://t.me/jujishou9527" in script
            assert read_local(port, "/style.css")
            for sound in ("rifle", "cannon", "impact"):
                assert read_local(port, f"/battle-audio/{sound}.wav")[:4] == b"RIFF"
            assert b"attribution" in read_local(port, "/battle-audio/credits.txt").lower()
            search = json.loads(read_local(port, "/api/search?market=commodity&q=WTI"))
            assert "CL=F" in json.dumps(search)
            report = json.loads(read_local(port, "/forecast-validation.json"))
            assert report == {"available": False, "matchesInstalledBuild": False}
            if check_feed:
                for symbol in ("XRPUSDT", "BTCUSDT"):
                    data = json.loads(read_local(port, f"/api/candles?market=crypto&symbol={symbol}&interval=1h&limit=800"))
                    candles = data["candles"]
                    assert data["instrument"]["symbol"] == symbol and data["interval"] == "1h"
                    assert data["instrument"]["currency"] == "USDT" and data["source"]
                    assert len(candles) >= 100, f"Insufficient hourly history for {symbol}"
                    times = [bar["time"] for bar in candles]
                    assert times == sorted(set(times)) and all(t % 3600 == 0 for t in times)
                    assert -60 <= time.time() - times[-1] <= 7200, f"Stale hourly history for {symbol}"
                    assert all(0 < c["low"] <= min(c["open"], c["close"]) <= max(c["open"], c["close"]) <= c["high"] for c in candles)
                    print(f"Received {len(candles)} recent {symbol} hourly candles")
                metrics = json.loads(read_local(port, "/api/perpetual-metrics?symbol=BTCUSDT&interval=5m"))
                assert metrics["symbol"] == "BTCUSDT" and metrics["venue"] == "Binance USDⓈ-M"
                assert metrics["interval"] == "5m" and metrics["status"] in ("ready", "partial", "unavailable")
                assert isinstance(metrics["asOf"], (int, float))
                assert isinstance(metrics["flow"], list) and isinstance(metrics["openInterest"], list)
                audit_perpetual_metrics(metrics, "Binance USDⓈ-M", 300)
                okx = json.loads(read_local(port, "/api/perpetual-metrics?symbol=BTCUSDT&interval=5m&venue=okx"))
                assert okx["symbol"] == "BTCUSDT" and okx["venue"] == "OKX USDT-SWAP"
                assert okx["interval"] == "5m" and okx["status"] in ("ready", "partial", "unavailable")
                assert isinstance(okx["asOf"], (int, float))
                assert isinstance(okx["flow"], list) and isinstance(okx["openInterest"], list)
                flow_times = [sample["time"] for sample in okx["flow"]]
                oi_times = [sample["time"] for sample in okx["openInterest"]]
                assert flow_times == sorted(set(flow_times)) and all(t > 0 and t % 300 == 0 for t in flow_times)
                assert oi_times == sorted(set(oi_times)) and all(t > 0 and t % 300 == 0 for t in oi_times)
                # OKX Rubik OI timestamps remain unknown until the boundary is validated.
                audit_perpetual_metrics(okx, "OKX USDT-SWAP", 300)
        finally:
            session.close()
            lease.close()
        assert process.wait(timeout=15) == 0, "Service failed to exit after the final window closed"
        with socket.socket() as probe:
            assert probe.connect_ex(("127.0.0.1", port)) != 0, "Port remained in use"
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=15)
