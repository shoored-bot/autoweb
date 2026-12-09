# Vercel 함수: 필지 번호(PNU)로 공개 소유권 변동 연혁을 가져온다 (serve_local.py 와 같은 로직)
import json
import re
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import urlopen


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        pnu = parse_qs(urlsplit(self.path).query).get("pnu", [""])[0]
        if not re.fullmatch(r"[0-9]{19}", pnu):
            self.send_json(400, {"error": True})
            return

        query = urlencode({"pnu": pnu})
        try:
            with urlopen(f"https://kgeop.go.kr/geopass/api/selectOneParcelInfo.do?{query}", timeout=8) as response:
                source = json.load(response)
            history = source["landOwnerShipHistList"]
            rows = []
            for record in history:
                date = record.get("ownshipChangeDe") or ""
                if re.fullmatch(r"[0-9]{8}", date):
                    date = f"{date[:4]}-{date[4:6]}-{date[6:]}"
                rows.append({
                    "category": record.get("posesnTyNm"),
                    "date": date,
                    "reason": record.get("ownshipChgcsNm"),
                })
            rows.sort(key=lambda row: row["date"], reverse=True)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            self.send_json(502, {"error": True})
            return
        self.send_json(200, {"rows": rows, "total": len(rows)})

    def send_json(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
