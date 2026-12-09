# Vercel 함수: 좌표로 수치지형도 도엽 목록을 가져온다 (serve_local.py 와 같은 로직)
import json
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        params = parse_qs(urlsplit(self.path).query)
        try:
            x = float(params["x"][0])
            y = float(params["y"][0])
            if not (500_000 <= x <= 1_500_000 and 1_000_000 <= y <= 2_500_000):
                raise ValueError("Coordinates outside Korea 2000 / Unified CS")
        except (KeyError, ValueError):
            self.send_json(400, {"error": True})
            return

        body = urlencode({"minx": x, "miny": y, "type": "0"}).encode("ascii")
        request = Request(
            "https://map.ngii.go.kr/ms/map/suchiQuery.do",
            data=body,
            headers={"User-Agent": "OOA-Toolbox/1.0", "Accept": "application/json"},
        )
        try:
            with urlopen(request, timeout=8) as response:
                source = json.load(response)
            sheets = {}
            for item in source["items"]:
                number = str(item["num"])
                scale = int(item["scale"])
                year = str(item.get("makeYer") or "")
                sheets[number, scale, year] = {
                    "number": number,
                    "name": str(item.get("name") or ""),
                    "scale": scale,
                    "year": year,
                }
            rows = sorted(sheets.values(), key=lambda item: (item["scale"], item["number"], item["year"]))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            self.send_json(502, {"error": True})
            return
        self.send_json(200, {"rows": rows})

    def send_json(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
