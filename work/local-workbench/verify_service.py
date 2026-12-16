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
                for sample in metrics["flow"]:
                    assert sample["time"] > 0 and sample["takerBuyBase"] >= 0 and sample["takerSellBase"] >= 0
                for sample in metrics["openInterest"]:
                    assert sample["time"] > 0 and sample["openInterestUsd"] > 0
                    assert sample["timestampBasis"] == "candle_close"
                if metrics["status"] == "ready":
                    assert metrics["flow"] and len(metrics["openInterest"]) >= 2
                    assert metrics["fundingRate"] is not None
                print(f"Perpetual metrics: {metrics['status']}, flow={len(metrics['flow'])}, OI={len(metrics['openInterest'])}")
                okx = json.loads(read_local(port, "/api/perpetual-metrics?symbol=BTCUSDT&interval=5m&venue=okx"))
                assert okx["symbol"] == "BTCUSDT" and okx["venue"] == "OKX USDT-SWAP"
                assert okx["interval"] == "5m" and okx["status"] in ("ready", "partial", "unavailable")
                assert isinstance(okx["asOf"], (int, float))
                assert isinstance(okx["flow"], list) and isinstance(okx["openInterest"], list)
                flow_times = [sample["time"] for sample in okx["flow"]]
                oi_times = [sample["time"] for sample in okx["openInterest"]]
                assert flow_times == sorted(set(flow_times)) and all(t > 0 and t % 300 == 0 for t in flow_times)
                assert oi_times == sorted(set(oi_times)) and all(t > 0 and t % 300 == 0 for t in oi_times)
                for sample in okx["flow"]:
                    assert sample["takerBuyBase"] >= 0 and sample["takerSellBase"] >= 0
                for sample in okx["openInterest"]:
                    assert sample["openInterestUsd"] > 0 and sample["timestampBasis"] == "unknown"
                # OKX Rubik docs do not define OI ts as candle-open or candle-close.
                # Until a live sample validates the boundary, unknown OI must never
                # promote the feed to ready or enter energy scoring.
                if okx["openInterest"]:
                    assert okx["status"] != "ready"
                    assert any("时间戳" in warning or "timestamp" in warning.lower() for warning in okx["warnings"])
                if okx["status"] == "ready":
                    assert len(okx["flow"]) >= 5 and len(okx["openInterest"]) >= 2
                    assert all(sample["timestampBasis"] != "unknown" for sample in okx["openInterest"])
                    assert okx["fundingRate"] is not None
                print(f"OKX perpetual metrics: {okx['status']}, flow={len(okx['flow'])}, OI={len(okx['openInterest'])}")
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
