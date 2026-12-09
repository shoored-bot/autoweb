# 로컬 지도에 공개 소유권 연혁과 수치지형도 도엽 목록을 전달한다.
import json
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen


class MapHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/api/building-register":
            self.building_register(url.query)
            return
        if url.path == "/api/topographic-sheets":
            self.topographic_sheets(url.query)
            return
        if url.path == "/api/agri-canals":
            self.agri_canals(url.query)
            return
        if url.path == "/api/flood-levels":
            self.flood_levels(url.query)
            return
        if url.path == "/api/ordinance-links":
            self.ordinance_links(url.query)
            return
        if url.path != "/api/ownership-history":
            super().do_GET()
            return
        pnu = parse_qs(url.query).get("pnu", [""])[0]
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

    def building_register(self, query):
        params = parse_qs(query)
        pnu = params.get("pnu", [""])[0]
        section = params.get("section", ["title"])[0]
        page = params.get("page", ["1"])[0]
        operations = {
            "title": ("getBrTitleInfo", ("bldNm", "dongNm", "newPlatPlc", "regstrKindCdNm", "mainPurpsCdNm",
                       "strctCdNm", "archArea", "totArea", "grndFlrCnt", "ugrndFlrCnt", "useAprDay",
                       # 대장 양식 보기용 (일반건축물대장(갑) 항목)
                       "platPlc", "platArea", "bcRat", "vlRat", "vlRatEstmTotArea", "heit", "roofCdNm", "etcStrct",
                       "atchBldCnt", "atchBldArea", "hoCnt", "fmlyCnt", "hhldCnt")),
            "floor": ("getBrFlrOulnInfo", ("dongNm", "flrGbCdNm", "flrNoNm", "strctCdNm", "mainPurpsCdNm", "area",
                                          "flrNo", "etcPurps", "etcStrct", "mainAtchGbCdNm")),
            "unit": ("getBrExposInfo", ("dongNm", "hoNm", "flrGbCdNm", "flrNo")),
        }
        if (not re.fullmatch(r"[0-9]{10}[12][0-9]{8}", pnu)
                or section not in operations or not re.fullmatch(r"[1-9][0-9]{0,5}", page)):
            self.send_json(400, {"error": True})
            return
        try:
            key = Path(__file__).with_name(".building-hub-key").read_text(encoding="utf-8").strip()
        except OSError:
            self.send_json(503, {"error": True})
            return
        operation, fields = operations[section]
        request = urlencode({
            "serviceKey": key, "sigunguCd": pnu[:5], "bjdongCd": pnu[5:10],
            "platGbCd": "1" if pnu[10] == "2" else "0", "bun": pnu[11:15], "ji": pnu[15:],
            "_type": "json", "numOfRows": 15, "pageNo": page,
        })
        try:
            with urlopen(f"https://apis.data.go.kr/1613000/BldRgstHubService/{operation}?{request}", timeout=8) as response:
                payload = json.load(response)["response"]
            if payload["header"]["resultCode"] != "00":
                self.send_json(502, {"error": True})
                return
            body = payload["body"]
            items = body["items"]
            items = items.get("item", []) if isinstance(items, dict) else []
            if isinstance(items, dict):
                items = [items]
            rows = [{field: item.get(field) for field in fields} for item in items]
            total = int(body["totalCount"])
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            self.send_json(502, {"error": True})
            return
        self.send_json(200, {"rows": rows, "total": total, "pageSize": 15})

    def ordinance_links(self, query):
        address = parse_qs(query).get("address", [""])[0].strip()[:200]
        if not address:
            self.send_json(400, {"error": "주소가 필요해요."})
            return
        try:
            import importlib.util
            mod_path = Path(__file__).parent / "api" / "ordinance-links.py"
            spec = importlib.util.spec_from_file_location("ordinance_links", mod_path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            status, payload = mod.lookup_ordinance_links(address)
        except Exception as err:
            self.send_json(502, {"error": f"조례·입법예고 조회 실패: {err}"})
            return
        self.send_json(status, payload)

    def flood_levels(self, query):
        params = parse_qs(query)
        try:
            lat = float(params["lat"][0])
            lng = float(params["lng"][0])
            radius = max(1000, min(30000, int(params.get("radius", ["15000"])[0])))
        except (KeyError, ValueError):
            self.send_json(400, {"error": "위도(lat)·경도(lng) 좌표가 필요해요."})
            return
        try:
            import importlib.util
            mod_path = Path(__file__).parent / "api" / "flood-levels.py"
            spec = importlib.util.spec_from_file_location("flood_levels", mod_path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            status, payload = mod.query_nearby_stations(lat, lng, radius)
        except Exception as err:
            self.send_json(502, {"error": f"하천 홍수위 조회 실패: {err}"})
            return
        self.send_json(status, payload)

    def agri_canals(self, query):
        params = parse_qs(query)
        try:
            lat = float(params["lat"][0])
            lng = float(params["lng"][0])
            radius = max(100, min(5000, int(params.get("radius", ["1500"])[0])))
        except (KeyError, ValueError):
            self.send_json(400, {"error": "위도(lat)·경도(lng) 좌표가 필요해요."})
            return
        try:
            import importlib.util
            mod_path = Path(__file__).parent / "api" / "agri-canals.py"
            spec = importlib.util.spec_from_file_location("agri_canals", mod_path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            status, payload = mod.query_nearby_canals(lat, lng, radius)
        except Exception as err:
            self.send_json(502, {"error": f"농수로제원 API 조회 실패: {err}"})
            return
        self.send_json(status, payload)

    def topographic_sheets(self, query):
        params = parse_qs(query)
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


if __name__ == "__main__":
    output = Path(__file__).resolve().parent / "out"
    handler = partial(MapHandler, directory=str(output))
    with ThreadingHTTPServer(("127.0.0.1", 56158), handler) as httpd:
        httpd.serve_forever()