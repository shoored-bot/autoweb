# Vercel 함수: 시·군 계획 조례에서 발전시설 조항을 찾고, 이격거리 숫자와 함께 AI 판정 의견을 만든다.
# 필요한 환경변수 (Vercel > Settings > Environment Variables)
#   LAW_OC            : 법제처 국가법령정보 공동활용 Open API 인증값(OC, 가입한 이메일 아이디)
#   ANTHROPIC_API_KEY : Claude API 키 (console.anthropic.com)
import json
import os
import re
from http.server import BaseHTTPRequestHandler
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

LAW_URL = "https://www.law.go.kr/DRF"
AI_MODEL = "claude-sonnet-5-5"
PROVINCES = {
    "서울": "서울특별시", "부산": "부산광역시", "대구": "대구광역시", "인천": "인천광역시", "광주": "광주광역시",
    "대전": "대전광역시", "울산": "울산광역시", "세종": "세종특별자치시", "경기": "경기도", "강원": "강원특별자치도",
    "충북": "충청북도", "충남": "충청남도", "전북": "전북특별자치도", "전남": "전라남도", "경북": "경상북도",
    "경남": "경상남도", "제주": "제주특별자치도",
}
KEYWORDS = ("태양", "발전시설")


def split_address(address):
    """'전남 영암군 삼호읍 …' → ('전라남도', '영암군')"""
    tokens = address.split()
    if len(tokens) < 2:
        return "", ""
    province = PROVINCES.get(tokens[0][:2], tokens[0])
    for token in tokens[1:]:
        if token.endswith(("시", "군", "구")):
            return province, token
    return province, ""


def walk(node):
    """JSON 안의 모든 사전(dict)과 글자(str)를 차례로 내놓는다 (응답 모양이 바뀌어도 읽히게)."""
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from walk(value)
    elif isinstance(node, list):
        for value in node:
            yield from walk(value)
    elif isinstance(node, str):
        yield node


def get_json(url, timeout=8):
    with urlopen(Request(url, headers={"User-Agent": "OOA-Toolbox/1.0"}), timeout=timeout) as response:
        return json.load(response)


def find_ordinances(oc, province, sigungu):
    found = {}
    for page in (1, 2, 3):
        query = urlencode({"OC": oc, "target": "ordin", "type": "JSON", "query": sigungu, "display": 100, "page": page})
        data = get_json(f"{LAW_URL}/lawSearch.do?{query}")
        rows = [d for d in walk(data) if isinstance(d, dict) and "자치법규명" in d]
        for row in rows:
            name = str(row.get("자치법규명") or "")
            org = str(row.get("지자체기관명") or "")
            if sigungu not in org or (province and province[:2] not in org):
                continue
            if "시행규칙" in name or not ("계획 조례" in name or "계획조례" in name or any(k in name for k in KEYWORDS)):
                continue
            serial = str(row.get("자치법규일련번호") or row.get("자치법규 일련번호") or "")
            if serial:
                found[serial] = {"serial": serial, "name": name, "date": str(row.get("시행일자") or "")}
        if len(rows) < 100:
            break
    return list(found.values())[:3]


def related_text(oc, serial, limit=6000):
    query = urlencode({"OC": oc, "target": "ordin", "MST": serial, "type": "JSON"})
    data = get_json(f"{LAW_URL}/lawService.do?{query}")
    pieces = []
    for text in walk(data):
        if isinstance(text, str) and any(k in text for k in KEYWORDS) and text not in pieces:
            pieces.append(text.strip())
    return "\n".join(pieces)[:limit]


def ask_claude(key, address, measurements, ordinances):
    law_text = "\n\n".join(f"[{o['name']}]\n{o['text'] or '(발전시설 관련 문장을 찾지 못함)'}" for o in ordinances) or "(조례 본문 없음)"
    prompt = (
        f"대상지: {address}\n\n"
        f"계산된 이격거리 (브이월드 공개자료, 필지 경계 기준 최단거리, 단위 m):\n"
        f"{json.dumps(measurements, ensure_ascii=False, indent=1)}\n\n"
        f"해당 지자체 조례에서 찾은 발전시설 관련 문장:\n{law_text}"
    )
    system = (
        "당신은 대한민국 개발행위허가 실무 검토자입니다. 노지형 태양광 발전시설 입지를 검토합니다. "
        "주어진 거리 숫자와 조례 문장만 근거로 쓰고, 숫자를 새로 계산하거나 지어내지 마세요. "
        "조례 문장에 없는 기준은 '조례에서 확인 불가'라고 쓰세요. "
        "다음 순서로 짧게 쓰세요. 1) 종합 의견(적합 / 부적합 / 추가 확인 필요 중 하나) "
        "2) 근거 조문과 기준값 3) 계산값과의 비교 4) 현장·서류로 추가 확인할 것. "
        "도로 거리는 도로 중심선 기준이고, 주소 없는 건물은 자료에서 빠질 수 있다는 점을 고려하세요."
    )
    body = json.dumps({
        "model": AI_MODEL,
        "max_tokens": 1500,
        "system": system,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")
    request = Request(
        "https://api.anthropic.com/v1/messages",
        data=body,
        headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
    )
    with urlopen(request, timeout=50) as response:
        data = json.load(response)
    return "".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text")


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 20000:
                raise ValueError("too large")
            payload = json.loads(self.rfile.read(length) or b"{}")
            pnu = str(payload.get("pnu") or "")
            address = str(payload.get("address") or "")[:200]
            measurements = payload.get("measurements")
            if not re.fullmatch(r"[0-9]{19}", pnu) or not isinstance(measurements, dict):
                raise ValueError("bad input")
        except (ValueError, TypeError):
            self.send_json(400, {"message": "요청 내용이 올바르지 않아요."})
            return

        oc = os.environ.get("LAW_OC", "").strip()
        ai_key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
        notices = []
        ordinances = []
        province, sigungu = split_address(address)

        if not oc:
            notices.append("법제처 Open API 인증값(LAW_OC)이 설정되지 않아 조례를 찾지 않았어요.")
        elif not sigungu:
            notices.append("주소에서 시·군·구 이름을 찾지 못해 조례를 찾지 않았어요.")
        else:
            try:
                for item in find_ordinances(oc, province, sigungu):
                    item["text"] = related_text(oc, item["serial"])
                    item["link"] = f"https://www.law.go.kr/자치법규/{quote(item['name'].replace(' ', ''))}"
                    ordinances.append(item)
                if not ordinances:
                    notices.append(f"{sigungu}의 계획 조례를 찾지 못했어요.")
            except (OSError, ValueError):
                notices.append("법제처에 연결하지 못했어요. 잠시 뒤 다시 눌러 주세요.")

        report = ""
        if not ai_key:
            notices.append("Claude API 키(ANTHROPIC_API_KEY)가 설정되지 않아 AI 판정은 건너뛰었어요.")
        else:
            try:
                report = ask_claude(ai_key, address, measurements, ordinances)
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                notices.append("AI 판정 요청이 실패했어요. 잠시 뒤 다시 눌러 주세요.")

        notices.append("최근 입법예고(개정 예정 조례)는 자동 확인하지 않아요. 해당 시·군 누리집 입법예고를 확인해 주세요.")
        self.send_json(200, {
            "sigungu": sigungu,
            "ordinances": [{"name": o["name"], "date": o["date"], "link": o["link"], "found": bool(o["text"])} for o in ordinances],
            "report": report,
            "notice": " ".join(notices),
        })

    def send_json(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
