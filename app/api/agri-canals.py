# Vercel 함수: 행정안전부 재난안전데이터공유플랫폼 농수로제원 API(DSSP-IF-20289)에서
# 선택한 부지 좌표(lat, lng) 반경 내 농수로 계측지점(이름·거리·폭·높이·수위·주소)을 돌려준다.
import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

API_URL = "https://www.safetydata.go.kr/V2/api/DSSP-IF-20289"
CACHE_TTL = 43200  # 12시간 캐시 (전국 3,854건)
_CACHE = {"ts": 0.0, "items": []}


def get_api_key():
    key = os.environ.get("CANAL_API_KEY", "").strip()
    if key:
        return key
    key_file = Path(__file__).resolve().parent.parent / ".canal-api-key"
    try:
        return key_file.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def fetch_page(key, page_no, num_rows=1000):
    qs = urlencode({
        "serviceKey": key,
        "returnType": "json",
        "pageNo": str(page_no),
        "numOfRows": str(num_rows),
    })
    req = Request(f"{API_URL}?{qs}", headers={"User-Agent": "OOA-Toolbox/1.0"})
    with urlopen(req, timeout=12) as res:
        return json.loads(res.read().decode("utf-8", "replace"))


def load_all_canals(key):
    now = time.time()
    if _CACHE["items"] and (now - _CACHE["ts"]) < CACHE_TTL:
        return _CACHE["items"]

    first = fetch_page(key, 1, 1000)
    if first.get("header", {}).get("resultCode") != "00":
        raise ValueError(first.get("header", {}).get("resultMsg") or "API 응답 오류")
    total = int(first.get("totalCount") or 0)
    raw_items = list(first.get("body") or [])
    total_pages = min(10, math.ceil(total / 1000)) if total > 1000 else 1

    if total_pages > 1:
        with ThreadPoolExecutor(max_workers=4) as ex:
            futures = [ex.submit(fetch_page, key, p, 1000) for p in range(2, total_pages + 1)]
            for fut in futures:
                data = fut.result()
                raw_items.extend(data.get("body") or [])

    parsed = []
    for row in raw_items:
        try:
            lat = float(row.get("LAT"))
            lng = float(row.get("LOT"))
        except (TypeError, ValueError):
            continue
        if not (32.0 <= lat <= 39.5 and 124.0 <= lng <= 132.0):
            continue
        w = row.get("WTRC_WDTH")
        h = row.get("WTRC_HGT")
        fwle = row.get("FWLE")
        parsed.append({
            "code": row.get("WTRC_MSRMT_FPOTG_CD") or "",
            "name": (row.get("WTRC_MSRMT_FPOTG_NM") or "").strip() or "농수로",
            "address": (row.get("ADDR") or "").strip(),
            "lat": lat,
            "lng": lng,
            "width": w if isinstance(w, (int, float)) and w > 0 else None,
            "height": h if isinstance(h, (int, float)) and h > 0 else None,
            "waterLevel": fwle if isinstance(fwle, (int, float)) and fwle > 0 else None,
            "operCd": str(row.get("OPER_CD") or ""),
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


def query_nearby_canals(lat, lng, radius_m=1500):
    key = get_api_key()
    if not key:
        return 503, {"error": "농수로제원 API 키(CANAL_API_KEY)가 설정되지 않았어요."}
    items = load_all_canals(key)
    # 1도 위도 ≈ 111km, 경도 ≈ 88km로 빠른 1차 바운딩 필터 후 정밀 거리 계산
    dlat = (radius_m / 111000.0) * 1.15
    dlng = (radius_m / 88000.0) * 1.15
    hits = []
    for it in items:
        if abs(it["lat"] - lat) > dlat or abs(it["lng"] - lng) > dlng:
            continue
        d = haversine_m(lat, lng, it["lat"], it["lng"])
        if d <= radius_m:
            hits.append({**it, "distance": round(d, 1)})
    hits.sort(key=lambda x: x["distance"])
    return 200, {"canals": hits[:30], "total": len(hits), "radius": radius_m}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        q = parse_qs(urlsplit(self.path).query)
        try:
            lat = float(q["lat"][0])
            lng = float(q["lng"][0])
            radius = int(q.get("radius", ["1500"])[0])
            radius = max(100, min(5000, radius))
        except (KeyError, ValueError):
            self.send_json(400, {"error": "위도(lat)·경도(lng) 좌표가 필요해요."})
            return
        try:
            status, payload = query_nearby_canals(lat, lng, radius)
        except (OSError, ValueError) as err:
            self.send_json(502, {"error": f"농수로제원 API 조회에 실패했어요: {err}"})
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
