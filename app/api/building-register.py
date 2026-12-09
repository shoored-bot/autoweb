# Vercel 함수: 필지 번호(PNU)로 건축물대장(표제부·층별·전유부)을 가져온다 (serve_local.py 와 같은 로직, 키는 환경변수)
import json
import os
import re
import time
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import urlopen


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        params = parse_qs(urlsplit(self.path).query)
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
        key = os.environ.get("BUILDING_HUB_KEY", "").strip()
        if not key:
            self.send_json(503, {"error": True})
            return
        operation, fields = operations[section]
        request = urlencode({
            "serviceKey": key, "sigunguCd": pnu[:5], "bjdongCd": pnu[5:10],
            "platGbCd": "1" if pnu[10] == "2" else "0", "bun": pnu[11:15], "ji": pnu[15:],
            "_type": "json", "numOfRows": 15, "pageNo": page,
        })
        # 공공데이터포털이 가끔 일시적으로 실패하므로 한 번 더 시도한다.
        # 바로 다시 부르면 호출이 몰려 막힘이 길어지므로 잠깐 쉬고 부른다 (2026-12-06)
        for attempt in range(2):
            if attempt:
                time.sleep(0.7)
            try:
                with urlopen(f"https://apis.data.go.kr/1613000/BldRgstHubService/{operation}?{request}", timeout=8) as response:
                    payload = json.load(response)["response"]
                if payload["header"]["resultCode"] != "00":
                    raise ValueError(payload["header"]["resultCode"])
                body = payload["body"]
                items = body["items"]
                items = items.get("item", []) if isinstance(items, dict) else []
                if isinstance(items, dict):
                    items = [items]
                rows = [{field: item.get(field) for field in fields} for item in items]
                total = int(body["totalCount"])
                break
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                if attempt == 1:
                    self.send_json(502, {"error": True})
                    return
        self.send_json(200, {"rows": rows, "total": total, "pageSize": 15})

    def send_json(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
