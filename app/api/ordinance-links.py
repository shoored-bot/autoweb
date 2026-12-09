# Vercel 함수: 현재 주소지 시·군의 계획조례 바로가기 링크와
# 국민참여입법센터(opinion.lawmaking.go.kr) 계획조례 입법예고 유무를 빠르게 조회한다.
import html as htmllib
import json
import os
import re
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import Request, urlopen

LAW_URL = "https://www.law.go.kr/DRF"
NOTICE_SITE = "https://opinion.lawmaking.go.kr"
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

PROVINCES = {
    "서울": "서울특별시", "부산": "부산광역시", "대구": "대구광역시", "인천": "인천광역시", "광주": "광주광역시",
    "대전": "대전광역시", "울산": "울산광역시", "세종": "세종특별자치시", "경기": "경기도", "강원": "강원특별자치도",
    "충북": "충청북도", "충남": "충청남도", "전북": "전북특별자치도", "전남": "전라남도", "경북": "경상북도",
    "경남": "경상남도", "제주": "제주특별자치도",
}


def split_address(address):
    tokens = str(address or "").split()
    if len(tokens) < 2:
        return "", ""
    province = PROVINCES.get(tokens[0][:2], tokens[0])
    for token in tokens[1:]:
        if token.endswith(("시", "군", "구")):
            return province, token
    return province, ""


def clean_html(text):
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", " ", text))).strip()


def walk(node):
    if isinstance(node, dict):
        yield node
        for v in node.values():
            yield from walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from walk(v)


def find_ordinance_via_law(oc, province, sigungu):
    if not oc:
        return None
    try:
        q = urlencode({"OC": oc, "target": "ordin", "type": "JSON", "query": f"{sigungu} 계획 조례", "display": 50, "page": 1})
        with urlopen(Request(f"{LAW_URL}/lawSearch.do?{q}", headers={"User-Agent": BROWSER_UA}), timeout=8) as res:
            data = json.load(res)
        for row in walk(data):
            if not isinstance(row, dict) or "자치법규명" not in row:
                continue
            name = str(row.get("자치법규명") or "")
            org = str(row.get("지자체기관명") or "")
            if sigungu not in org or (province and province[:2] not in org):
                continue
            plain = name.replace(" ", "")
            if "계획조례" not in plain or any(w in plain for w in ("시행규칙", "특별회계", "위원회")):
                continue
            return {
                "name": name,
                "date": str(row.get("시행일자") or ""),
                "link": f"https://www.law.go.kr/자치법규/{quote(plain)}",
            }
    except Exception:
        return None
    return None


def find_plan_notices(sigungu, ordinance_name=""):
    """국민참여입법센터에서 최근 1년 내(및 진행 중) 계획조례 입법예고를 조회한다."""
    today = datetime.now()
    # 최근 1년 내 공고된 계획조례 입법예고 확인
    since = (today - timedelta(days=365)).strftime("%Y%m%d")
    until = today.strftime("%Y%m%d")
    queries = []
    if ordinance_name:
        queries.append(ordinance_name)
    if sigungu.endswith("군"):
        queries.extend([f"{sigungu} 군계획 조례", f"{sigungu} 도시계획 조례", f"{sigungu} 계획 조례"])
    else:
        queries.extend([f"{sigungu} 도시계획 조례", f"{sigungu} 계획 조례"])

    seen = {}
    list_url = f"{NOTICE_SITE}/gcom/sgLmPp/list?{urlencode({'lsNm': f'{sigungu} 계획 조례'})}"

    for query in dict.fromkeys(queries):
        params = urlencode({"lsNm": query, "stYd": since, "edYd": until, "isOgYn": "Y", "pageIndex": 1})
        url = f"{NOTICE_SITE}/gcom/sgLmPp/list?{params}"
        try:
            req = Request(url, headers={"User-Agent": BROWSER_UA, "Referer": NOTICE_SITE + "/"})
            with urlopen(req, timeout=10) as res:
                html = res.read().decode("utf-8", "ignore")
        except Exception:
            continue

        for row in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
            num = re.search(r"/gcom/sgLmPp/(\d+)", row)
            if not num:
                continue
            cells = [clean_html(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
            link_m = re.search(r"<a[^>]*>(.*?)</a>", row, re.S)
            title = clean_html(link_m.group(1)) if link_m else (cells[1] if len(cells) > 1 else "")
            plain = title.replace(" ", "")
            if sigungu not in title or "계획조례" not in plain or any(w in plain for w in ("시행규칙", "특별회계")):
                continue
            nid = num.group(1)
            period = cells[4] if len(cells) > 4 else ""
            # 예고 종료일이 오늘 이후면 '진행 중'
            dates = re.findall(r"(\d{4})\D+(\d{1,2})\D+(\d{1,2})", period)
            end_day = f"{dates[-1][0]}{int(dates[-1][1]):02d}{int(dates[-1][2]):02d}" if dates else ""
            ongoing = bool(end_day and end_day >= until)
            seen[nid] = {
                "id": nid,
                "title": title,
                "period": period,
                "endDay": end_day,
                "ongoing": ongoing,
                "link": f"{NOTICE_SITE}/gcom/sgLmPp/{nid}",
            }
        if seen:
            break

    items = sorted(seen.values(), key=lambda x: (not x["ongoing"], x["endDay"]), reverse=False)
    items.sort(key=lambda x: (1 if x["ongoing"] else 0, x["endDay"]), reverse=True)
    return items[:5], list_url


def lookup_ordinance_links(address):
    province, sigungu = split_address(address)
    if not sigungu:
        return 400, {"error": "주소에서 시·군·구 이름을 찾지 못했어요."}

    oc = os.environ.get("LAW_OC", "").strip()
    ordinance = find_ordinance_via_law(oc, province, sigungu)
    if not ordinance:
        default_name = f"{sigungu} 군계획 조례" if sigungu.endswith("군") else f"{sigungu} 도시계획 조례"
        ordinance = {
            "name": default_name,
            "date": "",
            "link": f"https://www.law.go.kr/LSW/ordinSc.do?menuId=3&subMenuId=27&tabMenuId=139&query={quote(f'{sigungu} 계획 조례')}",
        }

    notices, notice_list_url = find_plan_notices(sigungu, ordinance["name"])
    return 200, {
        "province": province,
        "sigungu": sigungu,
        "ordinance": ordinance,
        "hasNotice": len(notices) > 0,
        "hasOngoingNotice": any(n["ongoing"] for n in notices),
        "notices": notices,
        "noticeListUrl": notice_list_url,
    }


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        q = parse_qs(urlsplit(self.path).query)
        address = q.get("address", [""])[0].strip()[:200]
        if not address:
            self.send_json(400, {"error": "주소가 필요해요."})
            return
        try:
            status, payload = lookup_ordinance_links(address)
        except Exception as err:
            self.send_json(502, {"error": f"조례·입법예고 조회에 실패했어요: {err}"})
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
