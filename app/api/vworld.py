# Vercel 함수(서울): 브라우저가 브이월드에 바로 못 갈 때(아이폰 사파리 'IP 주소 가리기' 등) 대신 받아서 넘겨준다
from http.server import BaseHTTPRequestHandler
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

ALLOWED = ("/req/wms", "/req/wmts/", "/req/data", "/req/search", "/req/address", "/ned/data/")


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        target = parse_qs(urlsplit(self.path).query).get("u", [""])[0]
        path = urlsplit(target).path  # 주소 뒤 domain=https://... 의 // 는 괜찮다. 경로만 본다
        if not target.startswith(ALLOWED) or "//" in path or "\\" in path or ".." in path:
            self.send_error(400)
            return
        # 브이월드 키는 등록한 사이트 주소로 확인하므로, 요청에 들어 있는 domain 을 출처로 같이 보낸다
        domain = parse_qs(urlsplit(target).query).get("domain", ["https://app-ebon-nine-54.vercel.app"])[0]
        request = Request("https://api.vworld.kr" + target, headers={"Referer": domain + "/", "User-Agent": "Mozilla/5.0"})
        try:
            with urlopen(request, timeout=10) as response:
                body = response.read()
                kind = response.headers.get("Content-Type", "application/octet-stream")
                status = response.status
        except HTTPError as error:
            body, kind, status = error.read(), error.headers.get("Content-Type", "text/plain"), error.code
        except (URLError, OSError):
            self.send_error(502)
            return
        self.send_response(status)
        self.send_header("Content-Type", kind)
        # 지도 그림은 하루 동안 다시 쓰고, 자료(JSON)는 매번 새로 받는다
        self.send_header("Cache-Control", "public, max-age=86400" if kind.startswith("image/") else "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
