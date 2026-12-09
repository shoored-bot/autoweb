# Vercel 함수: 한강홍수통제소(HRFCO) Open API에서 전국 수위관측소 제원(영점표고·계획홍수위·주의/경계/심각)을
# 불러와 선택한 부지 좌표(lat, lng)에서 가장 가까운 관측소 목록을 돌려준다.
import json
import math
import os
import re
import time
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

DEFAULT_KEY = "52832662-D130-4239-9C5F-730AD3BE6BC6"
CACHE_TTL = 43200  # 12시간 캐시
_CACHE = {"ts": 0.0, "items": []}


def dms_to_deg(val):
    s = str(val or "").strip()
    if not s:
        return None
    m = re.match(r"^(\d+)-(\d+)-([\d.]+)$", s)
    if m:
        return float(m.group(1)) + float(m.group(2)) / 60.0 + float(m.group(3)) / 3600.0
    try:
        return float(s)
    except ValueError:
        return None


def to_float(val):
    try:
        v = float(str(val).strip())
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def load_stations():
    now = time.time()
    if _CACHE["items"] and (now - _CACHE["ts"]) < CACHE_TTL:
        return _CACHE["items"]
    key = os.environ.get("HRFCO_API_KEY", "").strip() or DEFAULT_KEY
    url = f"https://api.hrfco.go.kr/{key}/waterlevel/info.json"
    req = Request(url, headers={"User-Agent": "OOA-Toolbox/1.0"})
    with urlopen(req, timeout=12) as res:
        data = json.loads(res.read().decode("utf-8", "replace"))
    parsed = []
    for row in data.get("content") or []:
        lat = dms_to_deg(row.get("lat"))
        lng = dms_to_deg(row.get("lon"))
        if lat is None or lng is None or not (32.0 <= lat <= 39.5 and 124.0 <= lng <= 132.0):
            continue
        gdt = to_float(row.get("gdt"))
        pfh = to_float(row.get("pfh"))
        parsed.append({
            "code": str(row.get("wlobscd") or "").strip(),
            "name": str(row.get("obsnm") or "").strip(),
            "agency": str(row.get("agcnm") or "").strip(),
            "address": " ".join(x for x in [str(row.get("addr") or "").strip(), str(row.get("etcaddr") or "").strip()] if x),
            "lat": lat,
            "lng": lng,
            "gdt": gdt,
            "pfh": pfh,
            "pfhEl": round(gdt + pfh, 2) if (gdt is not None and pfh is not None) else None,
            "attwl": to_float(row.get("attwl")),
            "wrnwl": to_float(row.get("wrnwl")),
            "almwl": to_float(row.get("almwl")),
            "srswl": to_float(row.get("srswl")),
        })
    _CACHE["ts"] = now
    _CACHE["items"] = parsed
    return parsed


def haversine_m(lat1, lng1, lat2, lng2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def query_nearby_stations(lat, lng, radius_m=15000):
    items = load_stations()
    hits = []
    for it in items:
        d = haversine_m(lat, lng, it["lat"], it["lng"])
        if d <= radius_m:
            hits.append({**it, "distance": round(d, 1)})
    hits.sort(key=lambda x: x["distance"])
    return 200, {"stations": hits[:8], "total": len(hits), "radius": radius_m}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        q = parse_qs(urlsplit(self.path).query)
        try:
            lat = float(q["lat"][0])
            lng = float(q["lng"][0])
            radius = max(1000, min(30000, int(q.get("radius", ["15000"])[0])))
        except (KeyError, ValueError):
            self.send_json(400, {"error": "위도(lat)·경도(lng) 좌표가 필요해요."})
            return
        try:
            status, payload = query_nearby_stations(lat, lng, radius)
        except (OSError, ValueError) as err:
            self.send_json(502, {"error": f"하천 홍수위(HRFCO) 조회에 실패했어요: {err}"})
            return
        self.send_json(status, payload)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "public, max-age=3600" if status == 200 else "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
