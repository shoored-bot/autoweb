# Vercel 함수(서울): 필지가 있는 읍·면·동의 농업생산기반시설(저수지·양수장·양배수장·배수장)을 농어촌공사 RAWRIS 검색에서 찾아 관리 지사와 함께 돌려준다
import json
import re
from html.parser import HTMLParser
from http.cookiejar import CookieJar
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener

BASE = "https://rawris.ekr.or.kr"
KINDS = {"1": "저수지", "2": "양수장", "3": "양배수장", "4": "배수장"}
MAX_PAGES = 5  # 한 종류당 10건 × 5쪽까지 (한 면에 이보다 많은 경우는 드묾)


class TableParser(HTMLParser):
    """검색 결과 표(첫 번째 table)의 머리글과 줄을 글자로 읽는다."""

    def __init__(self):
        super().__init__()
        self.depth = 0  # table 안이면 1 이상
        self.done = False
        self.section = ""
        self.cell = None
        self.row = None
        self.head = []
        self.rows = []

    def handle_starttag(self, tag, attrs):
        if self.done:
            return
        if tag == "table":
            self.depth += 1
        elif self.depth and tag in ("thead", "tbody"):
            self.section = tag
        elif self.depth and tag == "tr":
            self.row = []
        elif self.depth and tag in ("td", "th"):
            self.cell = []

    def handle_endtag(self, tag):
        if self.done:
            return
        if self.depth and tag in ("td", "th") and self.cell is not None:
            text = re.sub(r"\s+", " ", " ".join(self.cell)).strip()  # <br> 로 나뉜 "전북본부 익산지사" 사이에 띄어쓰기
            if self.section == "thead":
                self.head.append(text)
            elif self.row is not None:
                self.row.append(text)
            self.cell = None
        elif self.depth and tag == "tr":
            if self.section == "tbody" and self.row:
                self.rows.append(self.row)
            self.row = None
        elif tag == "table" and self.depth:
            self.depth -= 1
            if not self.depth:
                self.done = True

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)


def search(opener, token, place, kind):
    """한 시설 종류를 쪽마다 읽어 [{머리글: 값}] 으로."""
    out = []
    for page in range(1, MAX_PAGES + 1):
        body = urlencode({
            "CSRFToken": token, "mngtOrg": "", "addr1": place["sido"], "addr2": place["sigungu"],
            "addr3": place["emd"], "addr4": "", "bonbuCd": "000", "jisaCd": "", "facName": "",
            "sisul": kind, "classCode": "", "pageIndex": str(page),
        }).encode()
        request = Request(f"{BASE}/selectFacList.do", data=body,
                          headers={"Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Mozilla/5.0"})
        with opener.open(request, timeout=10) as response:
            parser = TableParser()
            parser.feed(response.read().decode("utf-8", "replace"))
        rows = [dict(zip(parser.head, r)) for r in parser.rows if len(r) == len(parser.head)]
        out += rows
        if len(parser.rows) < 10:
            break
    return out


def pick(row, *names):
    for name in names:
        if row.get(name):
            return row[name]
    return ""


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        q = parse_qs(urlsplit(self.path).query)
        place = {key: q.get(key, [""])[0].strip() for key in ("sido", "sigungu", "emd", "ri")}
        if not (place["sido"] and place["sigungu"] and place["emd"]) or any(len(v) > 30 for v in place.values()):
            self.send_json(400, {"error": "주소(시도·시군구·읍면동)가 필요해요."})
            return
        try:
            opener = build_opener(HTTPCookieProcessor(CookieJar()))
            # 검색 화면을 먼저 열어 세션과 CSRF 토큰을 받는다 (사이트가 요구)
            with opener.open(Request(f"{BASE}/selectFacList.do", headers={"User-Agent": "Mozilla/5.0"}), timeout=10) as response:
                page = response.read().decode("utf-8", "replace")
            match = re.search(r'name="CSRFToken"[^>]*value="([^"]*)"', page) or re.search(r'value="([^"]*)"[^>]*name="CSRFToken"', page)
            token = match.group(1) if match else ""
            facilities = []
            for kind, label in KINDS.items():
                for row in search(opener, token, place, kind):
                    address = pick(row, "소재지")
                    facilities.append({
                        "kind": label,
                        "name": pick(row, "시설명"),
                        "role": pick(row, "구분"),  # 주수원/보조수원 등 (저수지만)
                        "address": address,
                        "manager": pick(row, "시설관리자", "시설담당자"),
                        "phone": pick(row, "연락처", "담당자연락처"),
                        "managerType": pick(row, "관리자"),  # 공사 / 시군
                        "sameRi": bool(place["ri"]) and f" {place['ri']} " in f" {address} ",
                    })
        except (OSError, ValueError) as error:
            self.send_json(502, {"error": f"농촌용수종합정보시스템(RAWRIS)에 연결하지 못했어요: {error}"})
            return
        facilities.sort(key=lambda f: (not f["sameRi"], f["kind"], f["name"]))
        self.send_json(200, {"place": place, "facilities": facilities, "source": f"{BASE}/selectFacList.do"})

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        # 시설 목록은 자주 바뀌지 않으니 하루 동안 다시 쓴다
        self.send_header("Cache-Control", "public, max-age=86400" if status == 200 else "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
