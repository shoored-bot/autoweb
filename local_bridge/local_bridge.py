# 사무실 윈도우 PC에서 공동인증서로 토지이용계획확인원·토지대장·등기부등본을 받아 PDF로 저장하는 로컬 서버
"""
실행:  start_bridge.bat 더블클릭  (처음 한 번은 install_bridge.bat)
주소:  http://127.0.0.1:8000  (이 컴퓨터 안에서만 열림)

공적장부 자동 발급 (2026-12-06 사용자 결정):
- 토지이용계획확인원: 토지이음 열람본을 PDF로 저장 (로그인 없음, 증명 효력 없음), 고르면 기본 프린터로 인쇄.
- 등기사항증명서: 인터넷등기소에서 필지마다 검색해 결제대상에 담는 것까지 자동. 로그인과 결제는 사용자가 직접
  (로그인은 웹 화면에서 아이디·비밀번호·자동입력 방지 숫자를 입력하거나 등기소 창에서 직접).
- 토지(임야)대장: 정부24 다량신청(로그인은 창에서 직접) → 처리완료되면 [문서출력] 창을 PDF로 저장(출력은 한 번뿐).
비밀번호는 저장하지 않는다. 어느 단계에서 막히면 저장 폴더의 _debug 안에 화면 사진과 HTML이 남는다.
"""
import argparse
import base64
import getpass
import html as htmllib
import io
import json
import os
import re
import struct
import subprocess
import queue
import threading
import zlib
import time
import traceback
import uuid
import zipfile
from datetime import datetime
from pathlib import Path
from urllib.parse import quote, urlencode
from urllib.request import Request as UrlRequest
from urllib.request import urlopen

import keyring
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# ---------------------------------------------------------------- 설정
SAVE_ROOT = Path.home() / "Documents" / "공적장부"
CHROME_PROFILE = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "ooa-bridge-chrome"
ALLOWED_ORIGINS = ["https://app-ebon-nine-54.vercel.app", "http://127.0.0.1:56158"]
KEYRING_SERVICE = "ooa-bridge"
SECRETS = {
    "npki_password": "공동인증서 비밀번호",
    "iros_id": "인터넷등기소 아이디",
    "iros_password": "인터넷등기소 비밀번호",
    "iros_emoney_number": "선불전자지급수단 번호",
    "iros_emoney_password": "선불전자지급수단 비밀번호",
}

# ---- 조례·AI 검토 (웹의 [조례·AI 검토] 버튼)
LAW_OC = os.environ.get("LAW_OC", "hgsong85")  # 법제처 Open API 인증값
# 로컬 AI 주소. 비워 두면 아래 후보를 차례로 찾아본다. 찾지 못하면 AI 프로그램에 나오는 주소를 여기에 적는다 (예: "http://127.0.0.1:1234")
LLM_URL = os.environ.get("LLM_URL", "")
LLM_MODEL = os.environ.get("LLM_MODEL", "")  # 비워 두면 이름에 qwen 이 들어간 모델을 고른다
LLM_CANDIDATES = [
    "http://127.0.0.1:18080",  # Strata (이 PC에서 Qwen4-35B-A3B 실행, 2026-12-06 확인)
    "http://127.0.0.1:1234",   # LM Studio
    "http://127.0.0.1:11434",  # Ollama
    "http://127.0.0.1:8080",   # llama.cpp server
    "http://127.0.0.1:1337",   # Jan
    "http://127.0.0.1:5001",   # KoboldCpp
    "http://127.0.0.1:5000",   # text-generation-webui
    "http://127.0.0.1:8081",
]

EUM_URL = "https://www.eum.go.kr/web/ar/lu/luLandDet.jsp"
# ---------------------------------------------------------------- 비밀번호 보관
def setup_secrets():
    print("윈도우 자격 증명 관리자에 저장합니다. 입력한 글자는 화면에 보이지 않아요.")
    for name, label in SECRETS.items():
        value = getpass.getpass(f"{label} (건너뛰려면 Enter): ")
        if value:
            keyring.set_password(KEYRING_SERVICE, name, value)
            print(f"  저장함: {label}")
    print("끝났습니다.")


# ---------------------------------------------------------------- 작업 기록
JOBS = {}
LOCK = threading.Lock()  # 브라우저 작업은 한 번에 하나만


def safe_name(text):
    return re.sub(r'[\\/:*?"<>|]+', "_", text).strip() or "필지"


def jibun_of(pnu):
    """PNU → '445', '465-1', '산57-8'"""
    main, sub = int(pnu[11:15]), int(pnu[15:19])
    return f"{'산' if pnu[10] == '2' else ''}{main}{f'-{sub}' if sub else ''}"


def iros_address(address):
    """등기소 검색용 주소: 옛 도 이름은 지금 이름으로 바꾼다 (브이월드 주소에 옛 이름이 남아 있을 수 있음)."""
    text = " ".join((address or "").split())
    for old, new in (("전라북도 ", "전북특별자치도 "), ("강원도 ", "강원특별자치도 ")):
        if text.startswith(old):
            text = new + text[len(old):]
    return text


class Job:
    def __init__(self, body):
        self.id = uuid.uuid4().hex[:12]
        self.parcels = [{"pnu": p.pnu, "address": p.address} for p in body.parcels]
        self.options = body
        self.state = "running"  # running · login(로그인 기다림) · payment(결제 기다림) · done · error
        self.step = "시작"
        self.log = []
        self.files = []  # 저장한 파일 경로
        self.failed = 0
        self.added = []  # 등기소 결제대상에 담은 것
        first = self.parcels[0]
        ri = gov_ri(first["address"])
        label = f"{ri + ' ' if ri else ''}{jibun_of(first['pnu'])}"
        more = f" 외{len(self.parcels) - 1}필지" if len(self.parcels) > 1 else ""
        self.folder = SAVE_ROOT / safe_name(f"{datetime.now():%Y%m%d_%H%M}_{label}{more}")
        self.folder.mkdir(parents=True, exist_ok=True)
        # 웹 화면에서 오는 요청 (브라우저 작업 스레드가 처리한다)
        self.captcha = ""  # 등기소 로그인 자동입력 방지 그림 (base64 PNG)
        self.login_error = ""
        self.login_site = "iros"  # 로그인을 기다리는 곳: iros(등기소) · gov24(정부24)
        self.login_request = None
        self.want_captcha = False
        self.want_front = False
        self.want_finish = False
        self.want_stop = False  # [작업 멈추기]: 남은 단계까지 모두 멈춤

    def say(self, text):
        line = f"{datetime.now():%H:%M:%S} {text}"
        self.log.append(line)
        print(f"[{self.id}] {line}", flush=True)

    def fail(self, text):
        self.failed += 1
        self.say(f"  실패: {text}")

    def public(self):
        return {
            "id": self.id, "state": self.state, "step": self.step, "log": self.log[-60:],
            "folder": str(self.folder), "files": [Path(f).name for f in self.files],
            "captcha": self.captcha if self.state == "login" else "", "loginError": self.login_error, "loginSite": self.login_site,
            "added": self.added,
        }


def save_debug(job, page, step):
    """막힌 화면을 사진과 HTML로 남긴다 (화면 바뀜 확인용)."""
    folder = job.folder / "_debug"
    folder.mkdir(exist_ok=True)
    stamp = f"{datetime.now():%H%M%S}_{safe_name(step)}"
    try:
        page.screenshot(path=str(folder / f"{stamp}.png"), full_page=True)
        (folder / f"{stamp}.html").write_text(page.content(), encoding="utf-8")
        job.say(f"  화면 기록 저장: _debug\\{stamp}.png")
    except Exception:  # 화면 기록 실패는 무시 (원래 오류를 보여주는 게 중요)
        pass


def print_file(job, path):
    """기본 프린터로 인쇄 (윈도우의 PDF 기본 프로그램이 인쇄를 맡는다)."""
    try:
        os.startfile(str(path), "print")
        job.say(f"  인쇄 보냄: {Path(path).name}")
    except OSError as error:
        job.fail(f"인쇄를 보내지 못했어요 ({error}). PDF 파일을 열어 직접 인쇄해 주세요.")


# ---------------------------------------------------------------- 1) 토지이용계획확인원 (토지이음 열람본, 로그인 없음)
def chrome_like_pdf(url):
    """크롬에서 [인쇄]→PDF 로 저장한 것과 같게: 여백, 위에 날짜·제목, 아래에 주소·쪽 번호 (사용자 직접 저장본과 비교해 맞춤)."""
    now = datetime.now()
    stamp = f"{now:%y}. {now.month}. {now.day}. {'오전' if now.hour < 12 else '오후'} {now.hour % 12 or 12}:{now:%M}"
    style = "font-size:8px;width:100%;padding:0 10mm;display:flex;justify-content:space-between;font-family:sans-serif;"
    short = htmllib.escape(url if len(url) <= 110 else url[:110] + "…")
    return {
        "format": "A4", "print_background": True, "display_header_footer": True,
        "margin": {"top": "12mm", "bottom": "12mm", "left": "10mm", "right": "10mm"},
        "header_template": f'<div style="{style}"><span>{stamp}</span><span class="title"></span><span></span></div>',
        "footer_template": f'<div style="{style}"><span>{short}</span><span><span class="pageNumber"></span>/<span class="totalPages"></span></span></div>',
    }


def landuse_pdf(job, browser, parcel):
    """토지이음 열람 화면의 [인쇄] → [인쇄하기] 새 창(확인원 모양)을 PDF로 저장한다 (2026-12-06 화면 확인)."""
    pnu = parcel["pnu"]
    query = (
        f"selSido={pnu[0:2]}&selSgg={pnu[2:5]}&selUmd={pnu[5:8]}&selRi={pnu[8:10]}"
        f"&landGbn={pnu[10]}&bobn={pnu[11:15]}&bubn={pnu[15:19]}&pnu={pnu}&isNoScr=script&mode=search&selGbn=umd"
    )
    ri = gov_ri(parcel["address"])  # '용순리 산 53-18' 처럼 띄어 써도 '용순리' (2026-12-06 '산 산53-18' 이름 고침)
    path = job.folder / safe_name(f"토지이용계획_{ri + ' ' if ri else ''}{jibun_of(pnu)}.pdf")
    page = browser.new_page()
    try:
        page.goto(f"{EUM_URL}?{query}", wait_until="networkidle", timeout=60000)
        try:
            page.evaluate("openLandLayer('print_layer')")
            time.sleep(0.5)
            # '인쇄하기'는 창 제목과 버튼에 다 있다. 보이는 링크(버튼)를 눌러야 인쇄용 새 창이 열린다 (2026-12-06 확인)
            with page.expect_popup(timeout=20000) as info:
                page.evaluate("[...document.querySelectorAll('a')].find((a) => a.textContent.trim() === '인쇄하기' && a.offsetParent !== null).click()")
            popup = info.value
            popup.wait_for_load_state("networkidle", timeout=60000)
            popup.pdf(path=str(path), **chrome_like_pdf(popup.url))
            popup.close()
        except Exception:  # 인쇄용 새 창이 안 열리면 열람 화면 그대로 저장
            job.say("  인쇄용 화면이 열리지 않아 열람 화면을 그대로 저장해요.")
            page.pdf(path=str(path), format="A4", print_background=True)
        job.files.append(str(path))
        job.say(f"  저장: {path.name} (열람본, 증명 효력 없음)")
        return path
    except Exception:
        save_debug(job, page, "토지이음")
        raise
    finally:
        page.close()


def landuse_all(job, playwright):
    job.step = "토지이용계획확인원 저장 중"
    job.say("토지이용계획확인원: 토지이음 열람본")
    browser = playwright.chromium.launch(headless=True)  # PDF 만들기는 화면 없는 모드에서만 된다
    try:
        for parcel in job.parcels:
            try:
                path = landuse_pdf(job, browser, parcel)
                if job.options.print_out:
                    print_file(job, path)
            except Exception as error:
                job.fail(f"{jibun_of(parcel['pnu'])} 토지이용계획: {error}")
                traceback.print_exc()
    finally:
        browser.close()


# ---------------------------------------------------------------- 2) 등기사항증명서 (인터넷등기소, 결제 직전까지 자동)
IROS_INDEX = "https://www.iros.go.kr/index.jsp"
IROS_LOGOUT = "#mf_wfm_potal_main_wf_header_btn_logout"  # 로그인되어 있으면 보이는 [로그아웃]
IROS_SEARCH = "#mf_wfm_potal_main_sch_realCorp___input"  # 첫 화면 주소 검색칸
IROS_SEARCH_BUTTON = "#mf_wfm_potal_main_btn_sch"  # 첫 화면 돋보기 버튼
IROS_CONTENT = "[id^=mf_wfm_potal_main_wfm_content_]"  # 첫 화면을 떠나 신청 화면이 열리면 생기는 요소


def iros_search(page, address):
    """첫 화면 검색칸에 주소를 넣고 검색한다. 한꺼번에 붙여 넣으면 검색이 안 돼서(2026-12-06 실제 실행) 한 글자씩 누른다."""
    def moved(seconds):
        for _ in range(int(seconds * 2)):
            time.sleep(0.5)
            if page.locator(IROS_CONTENT).count():
                return True
        return False

    for attempt in range(2):
        if attempt:  # 첫 화면이 덜 준비돼 검색이 안 먹은 경우(2026-12-06 넷째 필지): 다시 불러와서 한 번 더
            page.goto(IROS_INDEX, wait_until="domcontentloaded", timeout=60000)
        try:
            page.wait_for_load_state("networkidle", timeout=15000)
        except Exception:
            pass
        time.sleep(1)
        box = page.locator(IROS_SEARCH)
        box.wait_for(state="visible", timeout=30000)
        box.click()
        box.fill("")
        box.press_sequentially(address, delay=40)
        time.sleep(0.5)
        box.press("Enter")
        if moved(6):
            return
        page.locator(IROS_SEARCH_BUTTON).click()  # Enter 로 안 넘어가면 돋보기 버튼
        if moved(6):
            return
    raise RuntimeError("등기소 첫 화면에서 주소 검색이 되지 않았어요 (로그인이 풀렸는지 등기소 창을 확인해 주세요).")

# 등기소 로그인 화면에서 아이디·비밀번호·자동입력 방지 칸을 찾아 표시해 둔다 (data-ooa 속성).
# 비밀번호 칸이 들어 있고 [로그인] 버튼과 그림이 함께 있는 묶음을 아이디 로그인 칸으로 본다.
IROS_MARK_LOGIN = r"""() => {
  const vis = (e) => !!(e && e.offsetParent !== null);
  const pw = [...document.querySelectorAll('input[type=password]')].find(vis);
  if (!pw) return 'no-password';
  let box = pw.parentElement;
  while (box && !(box.querySelector('img') && [...box.querySelectorAll('a,button')].some((b) => vis(b) && b.textContent.trim() === '로그인'))) box = box.parentElement;
  if (!box) return 'no-box';
  const texts = [...box.querySelectorAll('input[type=text],input:not([type])')].filter(vis);
  const cap = texts.find((e) => /자동|문자|숫자/.test((e.placeholder || '') + (e.title || '')));
  const id = texts.find((e) => e !== cap);
  const imgs = [...box.querySelectorAll('img')].filter(vis);
  const img = imgs.find((i) => /captcha|capt/i.test(i.src + i.id + i.className)) || imgs.sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const btn = [...box.querySelectorAll('a,button')].filter(vis).find((b) => b.textContent.trim() === '로그인');
  const again = [...box.querySelectorAll('a,button')].filter(vis).find((b) => b.textContent.trim() === '새로고침');
  document.querySelectorAll('[data-ooa]').forEach((e) => e.removeAttribute('data-ooa'));
  [[id, 'id'], [pw, 'pw'], [cap, 'cap'], [img, 'capimg'], [btn, 'login'], [again, 'again']].forEach(([e, n]) => e && e.setAttribute('data-ooa', n));
  return [id, cap, img, btn].map((e) => (e ? 'o' : 'x')).join('');
}"""

# 등기소 신청 화면 한 단계 처리 (2026-12-06 크롬에서 실제 화면으로 확인한 id).
# 반환: {status: done|message|acted|nomatch|wait, text, marker(이 화면이 사라졌는지 볼 요소 id)}
IROS_STEP = r"""(a) => {
  const P = 'mf_wfm_potal_main_wfm_content_';
  const $ = (id) => document.getElementById(id);
  const vis = (e) => !!(e && e.offsetParent !== null);
  const setSel = (el, v) => { if (el && el.value !== v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); } };
  const box = [...document.querySelectorAll('[id*=message_popup][id$=grp_msg_box]')].find(vis);
  if (box) {
    const text = box.innerText.replace(/\s+/g, ' ').replace(/확인$/, '').trim();
    const ok = [...document.querySelectorAll('[id*=message_popup][id$=btn_confirm1]')].find(vis);
    if (ok) ok.click();
    return { status: 'message', text };
  }
  if (vis($(P + 'btn_bpay'))) return { status: 'done' };
  const dup = $(P + 'grd_dup_bpay_list');
  if (vis(dup)) {  // 중복결제 확인: 같은 부동산이 이미 결제대상이거나 결제됨 (2026-12-06 실제 화면)
    const rows = [...dup.querySelectorAll('tbody tr')].map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const same = rows.find((t) => t.startsWith(a.usage) && t.includes(a.scope));
    if (same) {
      $(P + 'btn_srch_scrn_move').click();  // [처음으로] — 같은 걸 또 담지 않는다
      return { status: 'duplicate', text: same.replace(/\s*이동$/, '') };
    }
    $(P + 'btn_next').click();  // 용도·범위가 다르면 이어서 신청
    return { status: 'acted', text: '중복 확인(용도·범위가 달라 계속)', marker: P + 'grd_dup_bpay_list' };
  }
  const multi = 'G_' + P + 'grd_efect_cfrm_rslt___checkbox_chk_sel_0';
  if (vis($(multi))) {  // 2건 이상: 행마다 용도·유형을 고르는 표
    for (let i = 0; i < 50; i += 1) {
      const cb = $('G_' + P + 'grd_efect_cfrm_rslt___checkbox_chk_sel_' + i);
      if (!cb) break;
      setSel($(P + `grd_efect_cfrm_rslt_dynamic_select_${i}_2_input_0`), a.usage === '발급' ? '발급(출력)' : '열람');
      setSel($(P + `grd_efect_cfrm_rslt_dynamic_select_${i}_7_input_0`), a.scope);
      if (!cb.checked) cb.click();
    }
    $(P + 'btn_next').click();
    return { status: 'acted', text: '용도·유형(여러 건)', marker: multi };
  }
  if (vis($(P + 'rad_usg_cls_input_1'))) {  // 1건: 용도 라디오 + 유형 고르기
    $(P + 'rad_usg_cls_input_' + (a.usage === '발급' ? 1 : 0)).click();
    setSel($(P + 'sel_cpab_kncd_input_0'), a.scope);
    $(P + 'btn_next').click();
    return { status: 'acted', text: '용도·유형', marker: P + 'rad_usg_cls_input_1' };
  }
  if (vis($(P + 'rad_enr_no_publc_yn_input_0'))) {  // (주민)등록번호 미공개
    if (!$(P + 'rad_enr_no_publc_yn_input_0').checked) $(P + 'rad_enr_no_publc_yn_input_0').click();
    $(P + 'btn_next').click();
    return { status: 'acted', text: '공개여부', marker: P + 'rad_enr_no_publc_yn_input_0' };
  }
  const cbs = [...document.querySelectorAll('input[id^="G_' + P + '"][id*="___checkbox_chk_sel_"]')].filter(vis);
  if (cbs.length && vis($(P + 'btn_next'))) {  // 검색 결과 / 소재지번 선택
    const re = new RegExp('(^|\\s|\\[)' + a.ri + '\\s*' + a.jibun + '(\\s|$|\\])');
    const rows = cbs.map((cb) => ({ cb, text: cb.closest('tr').innerText.replace(/\s+/g, ' ').trim() }));
    const want = rows.filter((r) => re.test(r.text) && a.kinds.some((k) => (' ' + r.text + ' ').includes(' ' + k + ' ')) && !/전산폐쇄/.test(r.text));
    if (!want.length) return { status: 'nomatch', text: rows.map((r) => r.text.slice(0, 90)).join(' | ') };
    rows.forEach((r) => { if (r.cb.checked !== want.includes(r)) r.cb.click(); });
    $(P + 'btn_next').click();
    return { status: 'acted', text: '부동산 선택 ' + want.map((r) => r.text.replace(/^선택\s*/, '').slice(0, 60)).join(' / '), marker: cbs[0].id };
  }
  return { status: 'wait' };
}"""


def iros_logged_in(page):
    try:
        return page.locator(IROS_LOGOUT).is_visible()
    except Exception:
        return False


def iros_capture(job, page, refresh=False):
    """로그인 화면의 자동입력 방지 그림을 웹 화면에 보여주려고 사진으로 떠 둔다."""
    try:
        marks = page.evaluate(IROS_MARK_LOGIN)
        if refresh and page.locator("[data-ooa=again]").count():
            page.locator("[data-ooa=again]").click()
            time.sleep(1.5)
            page.evaluate(IROS_MARK_LOGIN)
        if page.locator("[data-ooa=capimg]").count():
            job.captcha = base64.b64encode(page.locator("[data-ooa=capimg]").screenshot()).decode()
        else:
            job.captcha = ""
            job.say(f"  로그인 칸을 찾지 못했어요({marks}). 등기소 창에서 직접 로그인해 주세요.")
    except Exception as error:
        job.captcha = ""
        job.say(f"  자동입력 방지 그림을 가져오지 못했어요: {error}")


def iros_try_login(job, page, request):
    """웹 화면에서 받은 아이디·비밀번호·숫자를 넣고 [로그인]. 값은 기억하지 않는다."""
    job.login_error = ""
    try:
        page.evaluate(IROS_MARK_LOGIN)
        page.locator("[data-ooa=id]").fill(request["user_id"])
        # 비밀번호 칸은 키보드 보안(TouchEn)이 있어 한 글자씩 누른다. 막히면 창에서 직접 로그인해야 한다.
        page.locator("[data-ooa=pw]").click()
        page.locator("[data-ooa=pw]").fill("")
        page.keyboard.type(request["password"], delay=60)
        page.locator("[data-ooa=cap]").fill(request["captcha"])
        page.locator("[data-ooa=login]").click()
        for _ in range(10):
            time.sleep(1)
            if iros_logged_in(page):
                job.say("  등기소 로그인 완료 (웹 화면 입력)")
                return
            state = page.evaluate(IROS_STEP, {"ri": "", "jibun": "", "kinds": [], "usage": "", "scope": ""})
            if state["status"] == "message":
                job.login_error = state["text"]
                break
        job.login_error = job.login_error or "로그인되지 않았어요."
        job.login_error += " 숫자를 다시 입력하거나, 등기소 창에서 직접 로그인해 주세요(키보드 보안 프로그램이 자동 입력을 막을 수 있어요)."
        job.say(f"  로그인 실패: {job.login_error}")
    except Exception as error:
        job.login_error = f"자동 로그인 중 오류: {error}. 등기소 창에서 직접 로그인해 주세요."
        job.say(f"  {job.login_error}")
    iros_capture(job, page)


def serve_requests(job, page):
    """웹 화면 버튼 요청을 처리한다 (창 앞으로, 그림 새로고침, 로그인)."""
    if job.want_front:
        job.want_front = False
        try:
            (BROWSER.get("front") or page).bring_to_front()
        except Exception:
            pass
    if job.state == "login":
        if job.want_captcha:
            job.want_captcha = False
            iros_capture(job, page, refresh=True)
        if job.login_request:
            request, job.login_request = job.login_request, None
            iros_try_login(job, page, request)


def iros_user(page):
    """머리글의 '○○○ 님' 글자 (로그인 확인용)."""
    try:
        return page.evaluate("() => (document.querySelector('[id*=wf_header]')?.innerText.match(/(\\S+)\\s*님/) || [])[1] || ''")
    except Exception:
        return ""


def iros_open_login(page, address):
    """주소를 넣기 전에 로그인 화면을 연다: 머리글 [로그인] → 안 되면 주소 검색(로그인 화면으로 넘어감)."""
    try:
        page.locator("[id*=wf_header] a:visible", has_text=re.compile(r"^\s*로그인\s*$")).first.click(timeout=5000)
        page.locator("input[type=password]:visible").first.wait_for(timeout=8000)
        return "header"
    except Exception:
        pass
    try:  # 머리글 메뉴 안에 '로그인'이 한 번 더 있는 경우
        page.locator("a:visible", has_text=re.compile(r"^\s*로그인\s*$")).first.click(timeout=3000)
        page.locator("input[type=password]:visible").first.wait_for(timeout=8000)
        return "menu"
    except Exception:
        pass
    iros_search(page, iros_address(address))
    return "search"


def iros_login(job, page, again=False):
    """again=True: 머리글은 로그인 상태인데 등기소가 로그인 화면을 다시 띄운 경우 (2026-12-06 실제 실행) → 그 화면에서 로그인할 때까지 기다린다."""
    if not again and iros_logged_in(page):
        job.say(f"  등기소 로그인 확인: {iros_user(page) or '로그인됨'} 님 (전에 로그인한 상태가 남아 있어 바로 진행)")
        return
    if not again:
        how = iros_open_login(page, job.parcels[0]["address"])
        job.say(f"  로그인 화면 열기 ({'머리글 로그인' if how != 'search' else '주소 검색으로 이동'})")
    time.sleep(1.5)
    job.state, job.login_site = "login", "iros"
    job.step = "등기소 로그인을 기다리는 중 (웹 화면에서 입력하거나 등기소 창에서 직접 로그인)"
    job.say("등기소 로그인을 기다려요.")
    iros_capture(job, page)
    deadline = time.time() + 15 * 60
    while time.time() < deadline:
        if job.want_finish:
            raise RuntimeError("사용자가 작업을 멈췄어요.")
        if iros_logged_in(page) and not page.locator("input[type=password]:visible").count():
            job.state, job.captcha = "running", ""
            job.say(f"  등기소 로그인 확인: {iros_user(page) or '로그인됨'} 님")
            return
        serve_requests(job, page)
        time.sleep(1)
    raise RuntimeError("15분 안에 등기소 로그인이 되지 않아 멈췄어요.")


class LoginAgain(Exception):
    """등기 신청 중에 등기소가 로그인 화면을 다시 띄운 경우."""


class StepStuck(RuntimeError):
    """다음 화면이 나오지 않은 경우 (2026-12-06 산53-18: 같은 필지를 크롬에서 직접 하면 정상 → 그 순간 로그인이 풀린 것으로 판단)."""


def iros_add(job, page, parcel, opts):
    """필지 하나를 검색해 결제대상 목록에 담는다 (결제는 하지 않음)."""
    pnu = parcel["pnu"]
    found = re.findall(r"(\S+(?:리|동|가))\s+(?:산\s*)?\d", iros_address(parcel["address"]))
    ri = found[-1] if found else ""  # 예: '전북특별자치도 익산시 금마면 용순리 산 53-18' → '용순리'
    jibun = jibun_of(pnu)
    args = {
        "ri": re.escape(ri), "jibun": re.escape(jibun).replace("산", "산\\s?"),
        "kinds": ["토지", "건물"] if opts.building else ["토지"],
        "usage": opts.usage, "scope": opts.scope,
    }
    name = f"{ri} {jibun}".strip()
    job.step = f"등기 신청 담는 중: {name}"
    page.goto(IROS_INDEX, wait_until="domcontentloaded", timeout=60000)
    iros_search(page, iros_address(parcel["address"]))
    waited = 0
    for _ in range(40):
        serve_requests(job, page)
        state = page.evaluate(IROS_STEP, args)
        status = state["status"]
        if status == "done":
            job.added.append(f"{name} ({opts.usage}, {opts.scope}{', 건물 포함' if opts.building else ''})")
            job.say(f"  {name}: 결제대상에 담음")
            return
        if status == "duplicate":
            time.sleep(2)  # [처음으로] 화면 바뀜이 끝난 뒤 다음 필지로
            job.added.append(f"{name} ({opts.usage}, {opts.scope}) — 이미 결제대상/결제됨")
            job.say(f"  {name}: 같은 등기가 이미 있어서 다시 담지 않음 ({state['text'][:80]})")
            return
        if status == "message":
            raise RuntimeError(f"등기소 안내: {state['text']}")
        if status == "nomatch":
            raise RuntimeError(f"검색 결과에서 {name} 을(를) 찾지 못했어요 ({state['text'][:200]})")
        if status == "wait" and page.locator("input[type=password]:visible").count():
            raise LoginAgain()
        if status == "acted":
            job.say(f"  {name}: {state['text']}")
            # 같은 화면을 두 번 누르지 않게, 그 화면이 사라질 때까지 기다린다
            try:
                page.wait_for_function(
                    "(id) => { const e = document.getElementById(id); return !e || e.offsetParent === null || document.querySelector('[id*=message_popup][id$=grp_msg_box]')?.offsetParent; }",
                    arg=state["marker"], timeout=30000,
                )
            except Exception:
                raise RuntimeError(f"'{state['text']}' 다음 화면으로 넘어가지 않았어요.")
            time.sleep(0.8)
            waited = 0
            continue
        waited += 1
        if waited > 20:
            shown = page.evaluate("() => (document.querySelector('[id=mf_wfm_potal_main_wfm_content]') || document.body).innerText.replace(/\\s+/g, ' ').slice(0, 160)")
            raise StepStuck(f"등기소 화면에 다음 단계가 나오지 않아 멈췄어요 (화면 글자: {shown})")
        time.sleep(1)
    raise RuntimeError("단계가 너무 많아 멈췄어요.")


# 등기소 크롬 창은 작업이 끝나도 열어 둔다 (로그인 유지). 모든 작업은 한 작업 스레드에서 돌아서 같은 창을 다시 쓸 수 있다.
BROWSER = {"context": None, "page": None, "job": None}


def on_dialog(dialog):
    try:
        if BROWSER["job"]:
            BROWSER["job"].say(f"  알림창: {dialog.message}")
        dialog.accept()
    except Exception:
        pass


def iros_page(playwright):
    """열려 있는 등기소 창을 다시 쓰고, 사용자가 닫았으면 새로 연다."""
    context, page = BROWSER["context"], BROWSER["page"]
    if context is None or page is None or page.is_closed():
        if context is not None:
            try:
                context.close()
            except Exception:
                pass
        context = playwright.chromium.launch_persistent_context(
            str(CHROME_PROFILE), channel="chrome", headless=False, no_viewport=True, args=["--start-maximized"],
        )
        context.on("close", lambda _: BROWSER.update(context=None, page=None, gov=None, front=None))
        # 알림·확인 창은 지금 작업 기록에 남기고 [확인] (주소검색·문서출력 같은 새 창 포함)
        context.on("page", lambda p: p.on("dialog", on_dialog))
        for existing in context.pages:
            existing.on("dialog", on_dialog)
        page = context.pages[0] if context.pages else context.new_page()
        BROWSER.update(context=context, page=page)
    return page


def registry_all(job, playwright):
    opts = job.options
    job.step = "등기소 여는 중"
    job.say(f"등기사항증명서: 인터넷등기소 ({opts.usage}, {opts.scope}{', 토지+건물' if opts.building else ', 토지'}) — 결제 직전까지")
    page = iros_page(playwright)
    try:
        page.goto(IROS_INDEX, wait_until="domcontentloaded", timeout=60000)
        time.sleep(2)
        iros_login(job, page)
        for parcel in job.parcels:
            if job.want_finish:
                job.say("  사용자가 작업을 멈췄어요.")
                return
            try:
                try:
                    iros_add(job, page, parcel, opts)
                except LoginAgain:
                    job.say("  등기소가 로그인을 다시 요구해요. 다시 로그인하면 이 필지부터 이어서 해요.")
                    iros_login(job, page, again=True)
                    iros_add(job, page, parcel, opts)
                except StepStuck as stuck:
                    # 화면이 비어 멈췄으면 로그인이 풀렸는지 보고(같은 아이디로 다른 크롬에서 로그인하면 풀릴 수 있음), 한 번 더 한다
                    job.say(f"  {stuck} → 첫 화면부터 한 번 더 해요.")
                    page.goto(IROS_INDEX, wait_until="domcontentloaded", timeout=60000)
                    time.sleep(2)
                    if not iros_logged_in(page) or page.locator("input[type=password]:visible").count():
                        job.say("  등기소 로그인이 풀려 있어요. 다시 로그인해 주세요.")
                        iros_login(job, page)
                    iros_add(job, page, parcel, opts)
            except Exception as error:
                job.fail(f"{jibun_of(parcel['pnu'])} 등기: {error}")
                save_debug(job, page, f"등기_{jibun_of(parcel['pnu'])}")
                traceback.print_exc()
        if not job.added:
            return
        # 결제는 사용자가 직접: 결제대상 화면을 앞으로 띄우고 기다린다
        try:
            page.locator("#mf_wfm_potal_main_wfm_content_btn_bpay").wait_for(state="visible", timeout=10000)
        except Exception:
            pass
        page.bring_to_front()
        job.state = "payment"
        job.step = f"등기소 창에서 결제해 주세요: 담은 {len(job.added)}건을 체크하고 [결제] (끝나면 [마침])"
        job.say("결제를 기다려요. 결제와 출력은 등기소 창에서 직접 해 주세요.")
        deadline = time.time() + 2 * 60 * 60
        while time.time() < deadline and not job.want_finish:
            if page.is_closed():
                break
            serve_requests(job, page)
            time.sleep(1)
    finally:
        pass  # 등기소 창은 닫지 않고 결제 화면 그대로 둔다 (2026-12-06 사용자 요청, 로그인 유지)


# ---------------------------------------------------------------- 3) 토지(임야)대장 (정부24 다량신청, 2026-12-06 실제 화면·시험 신청으로 확인)
# - 신청서: 리(법정동) 하나에 번지 여러 줄. 자동입력 방지 숫자 없음.
# - 신청하면 MyGOV '서비스 신청 내역'으로 넘어가고, 처리완료가 되면 줄마다 [문서출력].
# - [문서출력]은 새 창(AA040CertPrintView.do)에 문서를 보여 준다. 출력은 한 번만 된다([출력완료]로 바뀜) → 그 창에서 반드시 PDF로 저장.
GOV_FORM = "https://www.gov.kr/mw/AA040OfferMainFrm.do?capp_biz_cd=SG4CADM2015&HighCtgCD=-&FAX_TYPE=N&img=02&selectedSeq="
GOV_LIST = "https://plus.gov.kr/mypage/mbrAplySrvcList/"
GOV_ID = "토지임야대장다량신청서_IN-토지임야대장다량신청서_"


def gov_page(playwright):
    """등기소와 같은 브릿지 크롬 창 안에 정부24 탭을 하나 두고 다시 쓴다."""
    iros_page(playwright)  # 브릿지 크롬이 없으면 연다
    page = BROWSER.get("gov")
    if page is None or page.is_closed():
        page = BROWSER["context"].new_page()
        BROWSER["gov"] = page
    return page


def gov_ri(address):
    found = re.findall(r"(\S+(?:리|동|가))\s+(?:산\s*)?\d", iros_address(address))
    return found[-1] if found else ""


# 정부24는 브릿지 크롬(자동화 표시 navigator.webdriver=true)을 로그인 뒤 차단한다(2026-12-06 진단).
# 그래서 토지대장은 사용자의 평소 크롬 + 'OOA 정부24 도우미' 확장(gov24_extension 폴더)이 맡는다.
# 브릿지는 할 일(리별 번지 목록)을 내주고, 확장이 보고하는 진행·PDF 를 받아 저장한다. 로그인만 사용자가 직접.
GOV_TASK = {"job": None, "groups": [], "index": 0, "phase": "idle", "since": "", "expected": 0, "saved": 0, "seen": 0,
            "start_ts": 0.0, "moved": []}


def pdf_dirs():
    """크롬 '인쇄 창 없이 바로 인쇄'(--kiosk-printing)로 'PDF로 저장'한 파일이 떨어질 수 있는 폴더들."""
    dirs = []
    user_data = Path(os.environ.get("LOCALAPPDATA", "")) / "Google" / "Chrome" / "User Data"
    for prefs in list(user_data.glob("*/Preferences"))[:10]:
        try:
            data = json.loads(prefs.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for key in ("savefile", "download"):
            folder = (data.get(key) or {}).get("default_directory")
            if folder:
                dirs.append(Path(folder))
    dirs += [Path.home() / "Downloads", Path.home() / "Documents"]
    seen, out = set(), []
    for folder in dirs:
        if folder.is_dir() and str(folder).lower() not in seen:
            seen.add(str(folder).lower())
            out.append(folder)
    return out


def grab_print_pdf(job, label, wait=15):
    """방금 [인쇄]로 크롬이 바로 저장한 PDF를 찾아 작업 폴더로 옮긴다. 인쇄 창을 쓴 경우(파일 없음)는 빈 글자.
    15초 안에 없으면(사람이 인쇄 창·윈도우 저장 창에서 저장하는 중) 뒤에서 5분 더 지켜보다가 생기면 옮긴다 (2026-12-08)."""
    end = time.time() + wait
    while time.time() < end:
        found = []
        for folder in pdf_dirs():
            for path in folder.glob("*.pdf"):
                try:
                    if path.stat().st_mtime >= GOV_TASK["start_ts"] and str(path) not in GOV_TASK["moved"]:
                        found.append(path)
                except OSError:
                    continue
        if found:
            path = max(found, key=lambda p: p.stat().st_mtime)
            size = -1
            while size != path.stat().st_size:  # 다 써질 때까지
                size = path.stat().st_size
                time.sleep(1)
            target = job.folder / safe_name(f"토지대장_{label}.pdf")
            n = 2
            while target.exists():
                target = job.folder / safe_name(f"토지대장_{label}_{n}.pdf")
                n += 1
            path.replace(target)
            GOV_TASK["moved"].append(str(path))
            GOV_TASK["moved"].append(str(target))
            job.files.append(str(target))
            if job.options.print_out:
                print_file(job, target)
            return target.name
        time.sleep(1)
    if wait == 15:
        def later():
            name = grab_print_pdf(job, label, wait=300)
            if name:
                job.say(f"  나중에 저장된 토지대장을 옮겼어요: {name}")
        threading.Thread(target=later, daemon=True).start()
    return ""


def chrome_print_state():
    """크롬이 '인쇄 창 없이 저장'(--kiosk-printing)으로 켜져 있는지, 마지막 인쇄 대상이 'PDF로 저장'인지 본다.
    running: 크롬이 켜져 있나, kiosk: 그 크롬에 옵션이 있나, dest: 마지막 인쇄 대상 이름 (2026-12-08 사무실 PC에서 윈도우 인쇄 창이 떠서 멈춤)"""
    state = {"running": False, "kiosk": False, "dest": ""}
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | ForEach-Object { $_.CommandLine }"],
            capture_output=True, text=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).stdout
        main = [line for line in out.splitlines() if line.strip() and "--type=" not in line]  # 화면 프로세스만
        state["running"] = bool(main)
        state["kiosk"] = any("--kiosk-printing" in line for line in main)
    except (OSError, subprocess.SubprocessError):
        pass
    prefs = Path(os.environ.get("LOCALAPPDATA", "")) / "Google" / "Chrome" / "User Data" / "Default" / "Preferences"
    try:
        sticky = json.loads(prefs.read_text(encoding="utf-8")).get("printing", {}).get("print_preview_sticky_settings", {})
        recent = json.loads(sticky.get("appState") or "{}").get("recentDestinations") or []
        state["dest"] = recent[0].get("id", "") if recent else ""
    except (OSError, ValueError, AttributeError):
        pass
    return state


def chrome_exe():
    for base in (os.environ.get("PROGRAMFILES", ""), os.environ.get("PROGRAMFILES(X86)", ""), os.environ.get("LOCALAPPDATA", "")):
        path = Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe"
        if base and path.exists():
            return str(path)
    return ""


def ledger_all(job, playwright):
    job.say("토지(임야)대장: 정부24 다량신청 (평소 크롬 + OOA 정부24 도우미 확장)")
    groups = {}
    for parcel in job.parcels:  # 같은 리(법정동 코드)·같은 대장(토지/임야)끼리 신청서 한 장
        groups.setdefault((parcel["pnu"][:10], parcel["pnu"][10]), []).append(parcel)
    tasks = []
    for (code, kind), items in groups.items():
        tasks.append({
            "code": code, "forest": kind == "2", "ri": gov_ri(items[0]["address"]),
            "names": ", ".join(jibun_of(p["pnu"]) for p in items),
            "rows": [{"san": "2" if p["pnu"][10] == "2" else "1", "bun": str(int(p["pnu"][11:15])),
                      "ho": str(int(p["pnu"][15:19])) if int(p["pnu"][15:19]) else ""} for p in items],
        })
    GOV_TASK.update(job=job, groups=tasks, index=0, phase="apply", since=datetime.now().strftime("%Y%m%d %H:%M:%S"),
                    expected=sum(len(t["rows"]) for t in tasks), saved=0, seen=0, start_ts=time.time(), moved=[])
    exe = chrome_exe()
    state = chrome_print_state()
    save_pdf = state["dest"] == "Save as PDF"
    if not save_pdf:
        job.say(f"  주의: 크롬의 마지막 인쇄 대상이 'PDF로 저장'이 아니에요 (지금: {state['dest'] or '모름'}). "
                "출력 때 윈도우 저장 창이나 프린터로 가요. 크롬에서 Ctrl+P → 대상 'PDF로 저장'으로 한 번 바꿔 두세요.")
    if state["running"] and not state["kiosk"]:
        job.say("  주의: 크롬이 '인쇄 창 없이 저장' 모드가 아니라 출력 때마다 인쇄 창이 떠요. "
                "[저장]을 누르고 문서출력 창을 닫으면 이어서 진행돼요. 자동으로 하려면 크롬을 모두 닫고 다시 시작하세요.")
    try:
        if exe:
            # 크롬이 꺼져 있고 인쇄 대상이 'PDF로 저장'이면 '인쇄 창 없이 저장'으로 켠다 (이미 켜진 크롬에는 옵션이 안 먹는다)
            kiosk = ["--kiosk-printing"] if not state["running"] and save_pdf else []
            subprocess.Popen([exe, *kiosk, GOV_FORM])  # 평소 크롬(사용자 프로필)에 새 탭
            if kiosk:
                job.say("  크롬을 '인쇄 창 없이 저장' 모드로 켰어요. 이 크롬에서는 다른 사이트 인쇄도 바로 PDF로 저장돼요.")
        else:
            os.startfile(GOV_FORM)
    except OSError as error:
        job.fail(f"평소 크롬을 열지 못했어요: {error}")
        GOV_TASK["phase"] = "idle"
        return
    job.step = "평소 크롬에서 정부24 다량신청 진행 중 (도우미 확장이 입력·신청·저장)"
    job.say("  평소 크롬에 정부24 다량신청 화면을 열었어요. 로그인이 필요하면 직접 로그인해 주세요.")
    started = time.time()
    while time.time() < started + 40 * 60 and not job.want_finish and GOV_TASK["phase"] not in ("done", "idle"):
        if GOV_TASK["seen"] == 0 and time.time() > started + 60:  # 1분이 지나도 확장이 소식이 없으면 안내
            job.step = "도우미 확장의 응답이 없어요. 평소 크롬에 'OOA 정부24 도우미'가 설치·켜져 있는지 확인해 주세요."
        time.sleep(1)
    if GOV_TASK["saved"] < GOV_TASK["expected"]:
        job.say(f"  토지대장 {GOV_TASK['expected'] - GOV_TASK['saved']}건은 저장하지 못했어요 (정부24 처리 전이거나 중단). "
                "정부24 MyGOV > 서비스 신청 내역에서 처리완료 뒤 [문서출력]으로 받아 주세요.")
    GOV_TASK.update(job=None, phase="idle")
    if job.state == "login":
        job.state = "running"


# ---------------------------------------------------------------- 작업 실행
JOB_QUEUE = queue.Queue()
WORKER = {"thread": None}


def worker_loop():
    """브라우저 작업 스레드: Playwright 를 한 번 켜 두고 작업을 차례로 처리한다 (등기소 창·로그인 유지)."""
    from playwright.sync_api import sync_playwright

    playwright = sync_playwright().start()
    while True:
        item = JOB_QUEUE.get()
        if callable(item):  # 진단 같은 짧은 작업
            item(playwright)
        else:
            run_job(item, playwright)


# 브라우저가 자동화로 보이는 특징 (정부24 차단 원인 확인용, 2026-12-06). 값을 읽기만 한다.
FINGERPRINT_JS = r"""() => ({
  webdriver: navigator.webdriver,
  userAgent: navigator.userAgent,
  uaBrands: (navigator.userAgentData && navigator.userAgentData.brands || []).map((b) => b.brand + ' ' + b.version).join(', '),
  languages: (navigator.languages || []).join(','),
  plugins: navigator.plugins.length,
  chromeObject: typeof window.chrome,
  chromeRuntime: !!(window.chrome && window.chrome.runtime),
  hardware: navigator.hardwareConcurrency,
  screen: screen.width + 'x' + screen.height,
  window: window.outerWidth + 'x' + window.outerHeight + ' / ' + window.innerWidth + 'x' + window.innerHeight,
  permissionsNotification: typeof Notification === 'undefined' ? 'none' : Notification.permission,
  cdcKeys: Object.keys(window).filter((k) => /cdc_|\$cdc|__playwright|__pw/.test(k)).join(','),
})"""
DIAG = {"result": None}


def diag_gov24(playwright):
    """브릿지 크롬으로 정부24 다량신청 안내·신청 화면을 열어 보고 도착 주소와 자동화 특징을 기록한다."""
    result = {"steps": [], "fingerprint": None}
    try:
        page = gov_page(playwright)
        for url in ("https://www.gov.kr/mw/AA020InfoCappView.do?CappBizCD=SG4CADM2015", GOV_FORM):
            page.goto(url, wait_until="domcontentloaded", timeout=60000)
            time.sleep(6)
            result["steps"].append({"open": url, "arrived": page.url, "blocked": "mbuster" in page.url,
                                    "title": page.title()})
        result["fingerprint"] = page.evaluate(FINGERPRINT_JS)
    except Exception as error:
        result["error"] = str(error)
    DIAG["result"] = result


def start_job(job):
    if not (WORKER["thread"] and WORKER["thread"].is_alive()):
        WORKER["thread"] = threading.Thread(target=worker_loop, daemon=True)
        WORKER["thread"].start()
    JOB_QUEUE.put(job)


def run_job(job, playwright):
    with LOCK:
        BROWSER["job"] = job
        try:
            if True:
                if job.options.landuse:
                    landuse_all(job, playwright)
                if job.options.ledger:
                    try:
                        ledger_all(job, playwright)
                    except Exception as error:
                        job.fail(f"정부24: {error}")
                        traceback.print_exc()
                    job.want_finish = job.want_stop  # [마침]으로 토지대장 기다림만 끝냈으면 등기는 이어서, [작업 멈추기]면 멈춤
                if job.options.registry:
                    try:
                        registry_all(job, playwright)
                    except Exception as error:
                        job.fail(f"등기소: {error}")
                        traceback.print_exc()
        except Exception as error:
            job.fail(str(error))
            traceback.print_exc()
        job.state = "error" if job.failed else "done"
        job.step = "끝" if not job.failed else f"끝 (실패 {job.failed}건, 저장 폴더의 _debug 확인)"
        job.say(job.step)
        try:
            (job.folder / "진행기록.txt").write_text("\n".join(job.log), encoding="utf-8")
        except OSError:
            pass


# ---------------------------------------------------------------- 조례 찾기 (법제처, api/solar-review.py 와 같은 방식)
LAW_URL = "https://www.law.go.kr/DRF"
# 법제처는 요청한 페이지 주소(Referer)가 없으면 "필수입력요소 검증 실패"로 막는다 (2026-12-06 크롬에서 확인).
# 법제처에 등록한 우리 사이트 주소를 보낸다.
LAW_REFERER = "https://app-ebon-nine-54.vercel.app/"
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


def law_json(path, params):
    query = urlencode({"OC": LAW_OC, "type": "JSON", **params})
    headers = {"User-Agent": "OOA-Bridge/1.0", "Referer": LAW_REFERER}
    with urlopen(UrlRequest(f"{LAW_URL}/{path}?{query}", headers=headers), timeout=15) as response:
        data = json.load(response)
    # 법제처 오류는 {"result": "...", "msg": "..."} 모양으로 온다 (예: IP 미등록)
    if isinstance(data, dict) and "result" in data and "msg" in data:
        raise RuntimeError(f"법제처: {data['result']} {data['msg']}")
    return data


def find_ordinances(province, sigungu):
    found = {}
    for page in (1, 2, 3):
        data = law_json("lawSearch.do", {"target": "ordin", "query": sigungu, "display": 100, "page": page})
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
                found[serial] = {"serial": serial, "name": name, "date": str(row.get("시행일자") or ""),
                                 "promulgated": str(row.get("공포일자") or "")}
        if len(rows) < 100:
            break
    return list(found.values())[:3]


# ---- 한글(HWP 5.0) 파일에서 글자만 꺼내기 (추가 설치 없이 파이썬 기본 기능만 사용)
# 조례의 실제 이격거리 기준은 본문이 아니라 별표(HWP 첨부파일)에 있는 경우가 많다 (예: 군산시 도시계획 조례 별표 25).
def ole_streams(data):
    """HWP 5.0 파일(OLE 복합문서)을 열어 {'BodyText/Section0': bytes, ...} 로 돌려준다."""
    if data[:8] != bytes.fromhex("d0cf11e0a1b11ae1"):
        raise ValueError("HWP 5.0 파일이 아니에요.")
    sector = 1 << struct.unpack_from("<H", data, 0x1E)[0]
    mini_sector = 1 << struct.unpack_from("<H", data, 0x20)[0]
    n_fat, first_dir = struct.unpack_from("<II", data, 0x2C)
    cutoff, first_minifat, n_minifat, first_difat, n_difat = struct.unpack_from("<IIIII", data, 0x38)

    def read_sector(i):
        return data[(i + 1) * sector:(i + 2) * sector]

    fat_ids = [x for x in struct.unpack_from("<109I", data, 0x4C) if x < 0xFFFFFFFA]
    next_difat = first_difat
    for _ in range(n_difat):
        block = struct.unpack(f"<{sector // 4}I", read_sector(next_difat))
        fat_ids += [x for x in block[:-1] if x < 0xFFFFFFFA]
        next_difat = block[-1]
    fat = []
    for i in fat_ids[:n_fat]:
        fat += struct.unpack(f"<{sector // 4}I", read_sector(i))

    def chain(start, table):
        out, seen = [], set()
        while start < 0xFFFFFFFA and start not in seen and start < len(table):
            seen.add(start)
            out.append(start)
            start = table[start]
        return out

    def read_chain(start):
        return b"".join(read_sector(i) for i in chain(start, fat))

    directory = read_chain(first_dir)
    entries = []
    for off in range(0, len(directory) - 127, 128):
        e = directory[off:off + 128]
        name_len = struct.unpack_from("<H", e, 0x40)[0]
        entries.append({
            "name": e[:max(name_len - 2, 0)].decode("utf-16-le", "ignore"),
            "type": e[0x42],
            "left": struct.unpack_from("<I", e, 0x44)[0],
            "right": struct.unpack_from("<I", e, 0x48)[0],
            "child": struct.unpack_from("<I", e, 0x4C)[0],
            "start": struct.unpack_from("<I", e, 0x74)[0],
            "size": struct.unpack_from("<I", e, 0x78)[0],
        })
    root = entries[0]
    mini_stream = read_chain(root["start"])
    minifat = []
    for i in chain(first_minifat, fat)[:n_minifat]:
        minifat += struct.unpack(f"<{sector // 4}I", read_sector(i))

    def stream_bytes(e):
        if e["size"] < cutoff:
            raw = b"".join(mini_stream[i * mini_sector:(i + 1) * mini_sector] for i in chain(e["start"], minifat))
        else:
            raw = read_chain(e["start"])
        return raw[:e["size"]]

    streams = {}

    def visit(index, prefix):
        if index >= len(entries):
            return
        e = entries[index]
        visit(e["left"], prefix)
        path = f"{prefix}{e['name']}"
        if e["type"] == 2:
            streams[path] = stream_bytes(e)
        elif e["type"] == 1:
            visit(e["child"], path + "/")
        visit(e["right"], prefix)

    visit(root["child"], "")
    return streams


def hwp_paragraphs(data):
    """HWP 5.0 본문의 문단 글자 목록 (표 안 글자 포함)."""
    streams = ole_streams(data)
    flags = struct.unpack_from("<I", streams.get("FileHeader", b"\0" * 40), 36)[0]
    if flags & 2:
        raise ValueError("암호가 걸린 한글 파일이에요.")
    sections = sorted((k for k in streams if k.startswith("BodyText/Section")), key=lambda k: int(k.rsplit("Section", 1)[1] or 0))
    if not sections:
        raise ValueError("본문을 찾지 못했어요 (배포용 문서일 수 있어요).")
    paragraphs = []
    for name in sections:
        body = streams[name]
        if flags & 1:
            body = zlib.decompress(body, -15)
        pos = 0
        while pos + 4 <= len(body):
            header = struct.unpack_from("<I", body, pos)[0]
            pos += 4
            tag, size = header & 0x3FF, header >> 20
            if size == 0xFFF:
                size = struct.unpack_from("<I", body, pos)[0]
                pos += 4
            if tag == 67:  # HWPTAG_PARA_TEXT
                chars, raw, i = [], body[pos:pos + size], 0
                while i + 1 < len(raw):
                    code = struct.unpack_from("<H", raw, i)[0]
                    if code < 32:
                        if code in (9, 10, 13, 24, 25, 26, 27, 28, 29, 30, 31) or code == 0:
                            chars.append(" " if code in (9, 10) else "")
                            i += 2 if code not in (9,) else 16
                        else:
                            i += 16  # 글자 안에 들어간 개체(표, 그림 등) 자리: 8글자 크기
                        continue
                    chars.append(chr(code))
                    i += 2
                text = "".join(chars).strip()
                if text:
                    paragraphs.append(text)
            pos += size
    return paragraphs


def focus_text(paragraphs, limit):
    """태양·발전 이 나오는 문단 주변(앞뒤 12문단)만 남긴다. 표의 기준값이 이웃 칸에 있어서 넓게 남긴다."""
    hits = [i for i, p in enumerate(paragraphs) if any(k in p for k in KEYWORDS)]
    if not hits:
        return "\n".join(paragraphs)[:limit]
    keep = sorted({j for i in hits for j in range(max(0, i - 12), min(len(paragraphs), i + 13))})
    out, last = [], -2
    for j in keep:
        if j != last + 1:
            out.append("…")
        out.append(paragraphs[j])
        last = j
    return "\n".join(out)[:limit]


def download(url):
    request = UrlRequest(url, headers={"User-Agent": "OOA-Bridge/1.0", "Referer": LAW_REFERER})
    with urlopen(request, timeout=20) as response:
        return response.read()


def solar_articles(data):
    """조례 본문 조문 중 태양·발전시설 관련 조문 글 (부칙 제외).
    제목에 태양·발전이 들어간 조문(예: 익산시 제19조의2 태양광발전시설에 대한 개발행위허가 제한)을 맨 앞에 둔다."""
    service = data.get("LawService", data) if isinstance(data, dict) else {}
    articles = service.get("조문")
    if isinstance(articles, dict):
        articles = articles.get("조", articles)
    if articles is None:  # 응답 모양이 다르면 부칙만 빼고 전체에서 찾는다
        articles = [v for k, v in service.items() if k != "부칙"]
    articles = articles if isinstance(articles, list) else [articles]
    ranked = []
    for article in articles:
        if not isinstance(article, dict) or article.get("조문여부") == "N":  # 장·절 제목 줄은 건너뜀
            continue
        title = str(article.get("조제목") or "")
        text = " ".join(t.strip() for t in walk(article) if isinstance(t, str) and len(t.strip()) > 6)
        if any(k in title for k in KEYWORDS):
            ranked.append((0, text))
        elif any(k in text for k in KEYWORDS):
            ranked.append((1, text))
    return [text for _, text in sorted(ranked, key=lambda r: r[0])]


def related_text(serial, limit=2500):
    """조례 본문에서 발전시설 관련 조문 + 그 조문이 가리키는 별표(HWP) 내용."""
    data = law_json("lawService.do", {"target": "ordin", "MST": serial})
    article_text = "\n".join(solar_articles(data))[:limit]

    # 발전시설 조문이 가리키는 별표 번호 (예: "별표 25의 기준을 따른다")
    # 조례 자기 별표만 (「건축법 시행령」 별표1, 영 별표 1의2 처럼 상위 법령의 별표는 빼고)
    wanted = {int(n) for before, n in re.findall(r"(\S{0,6})\s*별표\s*(\d+)", article_text)
              if not re.search(r"[영령법」]$", before)}
    tables = [d for d in walk(data) if isinstance(d, dict) and "별표제목" in d]
    table_texts = []
    for t in tables:
        title = str(t.get("별표제목") or "")
        number = re.search(r"별표\s*(\d+)", title)
        if not ((number and int(number.group(1)) in wanted) or any(k in title for k in KEYWORDS)):
            continue
        link = str(t.get("별표첨부파일명") or "")
        if str(t.get("별표내용") or "").strip():
            table_texts.append(f"{title}\n{focus_text(str(t['별표내용']).splitlines(), limit)}")
        elif link.startswith("http") and str(t.get("별표첨부파일구분") or "").lower() == "hwp":
            try:
                table_texts.append(f"{title}\n{focus_text(hwp_paragraphs(download(link)), limit)}")
            except (OSError, ValueError, struct.error, zlib.error) as error:
                table_texts.append(f"{title}\n(별표 파일을 읽지 못함: {error})")
        else:
            table_texts.append(f"{title}\n(별표가 {t.get('별표첨부파일구분') or '알 수 없는'} 파일이라 읽지 못함)")
    # 기준이 본문 조문에 있는 조례(익산시)도, 별표에 있는 조례(군산시)도 있어서 둘 다 넉넉하게
    return "\n\n".join([article_text, *table_texts])[:limit * 2]


# ---------------------------------------------------------------- 상위 법령 (국가 기준)
# 재생에너지법 제27조의3(2026.9.18 시행)과 시행령 제27조의3(2026.11.17 시행)은 지자체 조례의 이격거리 적용 범위를 제한한다.
# 태양광 검토마다 항상 가져와 AI에 넘긴다. 조문 번호 JO=002703 (제27조의3). 2026-12-06 크롬에서 확인.
UPPER_LAWS = [
    ("재생에너지 개발ㆍ이용ㆍ보급 촉진법", "002703", "제27조의3"),
    ("재생에너지 개발ㆍ이용ㆍ보급 촉진법 시행령", "002703", "제27조의3"),
]


def upper_law_articles(limit=1000):
    found = []
    for name, jo, label in UPPER_LAWS:
        search = law_json("lawSearch.do", {"target": "law", "query": name, "display": 20})
        row = next((r for r in walk(search) if isinstance(r, dict) and r.get("법령명한글") == name), None)
        if not row:
            continue
        data = law_json("lawService.do", {"target": "law", "MST": row["법령일련번호"], "JO": jo})
        body = data.get("법령", data) if isinstance(data, dict) else {}
        pieces = [t.strip() for t in walk(body.get("조문", body)) if isinstance(t, str) and len(t.strip()) > 3 and not t.strip().isdigit()]
        text = re.sub(r"\s+", " ", " ".join(pieces))
        text = re.sub(r"2\. 풍력을 이용한 발전설비.*?(?=③|$)", "", text)  # 풍력 부분은 태양광 검토에 필요 없어 뺀다
        effective = str(row.get("시행일자") or "")
        found.append({"name": name, "article": label, "effective": effective,
                      "link": f"https://www.law.go.kr/법령/{quote(name.replace(' ', ''))}/{label}",
                      "text": text[:limit]})
    return found


# ---------------------------------------------------------------- 입법예고 (국민참여입법센터 (지방)입법예고)
# 자치법규정보시스템(elis.go.kr) 게시 내용을 국민참여입법센터가 모아 보여준다. 키 없이 공개된 목록·첨부파일을 읽는다.
# 2026-12-06 크롬에서 확인: 목록 /gcom/sgLmPp/list?lsNm=시군명, 상세 /gcom/sgLmPp/{번호},
# 첨부파일 버튼 fnDownload2('공고번호','파일번호') → /nl4lo/ls/lmSts/sgLmPp/mgtDownloadFile/{공고번호}/{파일번호}
NOTICE_SITE = "https://opinion.lawmaking.go.kr"
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"


def get_page(url):
    request = UrlRequest(url, headers={"User-Agent": BROWSER_UA, "Referer": NOTICE_SITE + "/"})
    with urlopen(request, timeout=20) as response:
        return response.read()


def clean_html(text):
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", " ", text))).strip()


def notice_day(text):
    """'2023. 1. 2.' → '20230102' (비교용)."""
    m = re.search(r"(\d{4})\D+(\d{1,2})\D+(\d{1,2})", text or "")
    return f"{m.group(1)}{int(m.group(2)):02d}{int(m.group(3)):02d}" if m else ""


def find_latest_plan_notice(sigungu, ordinance_names):
    """그 시·군 계획 조례의 가장 최근 입법예고 1건 (기간 제한 없음).
    이름 검색은 낱말마다 따로 맞춰서 '도시계획시설 특별회계' 같은 다른 조례도 걸리므로 제목으로 한 번 더 거른다."""
    queries = list(ordinance_names) or [f"{sigungu} 도시계획 조례", f"{sigungu} 군계획 조례"]
    today = datetime.now()
    best = None
    for query in queries:
        params = urlencode({"lsNm": query, "stYd": "20000101", "edYd": f"{today:%Y%m%d}", "isOgYn": "Y", "pageIndex": 1})
        html = get_page(f"{NOTICE_SITE}/gcom/sgLmPp/list?{params}").decode("utf-8", "ignore")
        for row in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
            number = re.search(r"/gcom/sgLmPp/(\d+)", row)
            if not number:
                continue
            cells = [clean_html(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
            link = re.search(r"<a[^>]*>(.*?)</a>", row, re.S)
            title = clean_html(link.group(1)) if link else (cells[1] if len(cells) > 1 else "")
            plain = title.replace(" ", "")
            if sigungu not in title or "계획조례" not in plain or any(w in plain for w in ("시행규칙", "특별회계")):
                continue
            date = cells[4] if len(cells) > 4 else ""
            item = {"id": number.group(1), "title": title, "date": date, "day": notice_day(date),
                    "link": f"{NOTICE_SITE}/gcom/sgLmPp/{number.group(1)}"}
            if best is None or item["day"] > best["day"]:
                best = item
    return best


def hwpx_paragraphs(data):
    """한글 HWPX(압축된 XML) 파일의 문단 글자 목록."""
    paragraphs = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        sections = sorted(n for n in z.namelist() if re.match(r"Contents/section\d+\.xml$", n))
        for name in sections:
            xml = z.read(name).decode("utf-8", "ignore")
            for para in re.split(r"</hp:p>", xml):
                text = "".join(htmllib.unescape(t) for t in re.findall(r"<hp:t[^>]*>(.*?)</hp:t>", para, re.S))
                text = re.sub(r"<[^>]+>", "", text).strip()
                if text:
                    paragraphs.append(text)
    return paragraphs


def notice_text(notice_id, limit=2500):
    """입법예고 첨부파일 중 개정(제정)안 파일의 글자에서 태양·발전 주변만."""
    html = get_page(f"{NOTICE_SITE}/gcom/sgLmPp/{notice_id}").decode("utf-8", "ignore")
    files = re.findall(r"fnDownload2\('(\d+)'\s*,\s*'(\d+)'\)[\s\S]{0,300}?([^<>\"]+\.(?:hwpx|hwp))", html)
    if not files:
        return "(첨부된 한글 파일이 없음)"
    # 공고문·의견서·검토서보다 '조례안' 파일을 먼저 읽는다
    files.sort(key=lambda f: any(w in f[2] for w in ("의견서", "공고문", "요청서", "통보서", "검토")))
    seq, file_no, name = files[0]
    data = get_page(f"{NOTICE_SITE}/nl4lo/ls/lmSts/sgLmPp/mgtDownloadFile/{seq}/{file_no}")
    paragraphs = hwpx_paragraphs(data) if data[:2] == b"PK" else hwp_paragraphs(data)
    # 앞쪽 공고문(의견 제출 방법·연락처)은 건너뛰고 실제 조례안("…를 다음과 같이 개정한다")부터 읽는다
    start = next((i for i, p in enumerate(paragraphs) if re.search(r"다음과 같이 (일부)?(개정|제정)한다", p)), None)
    if start is not None:
        head = paragraphs[:start]
        first = next((i for i, p in enumerate(head) if re.search(r"제안이유|개정이유", p)), None)
        reason = []
        if first is not None:  # 제안이유·주요내용 부분만 (의견제출 안내 전까지, 최대 8문단)
            for p in head[first:first + 8]:
                if re.search(r"의견\s*제출", p):
                    break
                reason.append(p)
        paragraphs = reason + paragraphs[start:]
    return f"(첨부: {name.strip()})\n" + focus_text(paragraphs, limit)


def collect_notices(sigungu, ordinances):
    """계획 조례의 가장 최근 입법예고 1건과 그 개정안 글. 현행 조례보다 먼저 나온 예고인지도 표시한다."""
    try:
        latest = find_latest_plan_notice(sigungu, [o["name"] for o in ordinances])
    except (OSError, ValueError) as error:
        return [], f"입법예고 검색 실패: {error}"
    if not latest:
        return [], f"{sigungu} 계획 조례의 입법예고를 찾지 못했어요."
    current = max((o.get("promulgated") or o.get("date") or "" for o in ordinances), default="")
    if current and latest["day"] and latest["day"] <= current:
        latest["status"] = (f"현행 조례(공포 {current[:4]}.{current[4:6]}.{current[6:]})보다 먼저 나온 예고라 "
                            "이미 반영됐거나 폐기된 것으로 보임 (참고용)")
    else:
        latest["status"] = "현행 조례 이후의 예고 — 개정 예정(아직 확정 전)"
    try:
        latest["text"] = notice_text(latest["id"])
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, struct.error, zlib.error) as error:
        latest["text"] = f"(첨부파일을 읽지 못함: {error})"
    return [latest], ""


# ---------------------------------------------------------------- 로컬 AI (OpenAI 방식 주소)
def http_json(url, body=None, timeout=5):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = UrlRequest(url, data=data, headers={"Content-Type": "application/json"})
    with urlopen(request, timeout=timeout) as response:
        return json.load(response)


def find_llm():
    """(주소, 모델이름) 을 찾는다. 못 찾으면 RuntimeError."""
    tried = []
    for base in ([LLM_URL] if LLM_URL else LLM_CANDIDATES):
        base = base.rstrip("/")
        try:
            models = [m.get("id") or m.get("name") for m in http_json(f"{base}/v1/models", timeout=3).get("data", [])]
        except Exception:
            tried.append(base)
            continue
        models = [m for m in models if m]
        if LLM_MODEL:
            return base, LLM_MODEL
        if not models:
            tried.append(f"{base}(모델 없음)")
            continue
        qwen = [m for m in models if "qwen" in m.lower()]
        return base, (qwen or models)[0]
    raise RuntimeError("로컬 AI를 찾지 못했어요. AI 프로그램에서 서버(API)를 켰는지 확인하고, 주소를 local_bridge.py 의 LLM_URL 에 적어 주세요. 찾아본 주소: " + ", ".join(tried))


# Strata 의 Qwen 은 한 번에 8192 토큰까지만 읽는다(입력+답). 조례 글은 4000자, 답은 1500 토큰으로 줄여 넘치지 않게 한다
LAW_TEXT_LIMIT = 3500
UPPER_TEXT_LIMIT = 2000  # 재생에너지법·시행령 제27조의3
NOTICE_TEXT_LIMIT = 2000  # 입법예고 글. 상위법 2000 + 조례 3500 + 예고 2000 = 7500자 ≈ 5400 토큰 + 답 1500 토큰 < 8192


def ask_local_ai(address, measurements, ordinances, notices, laws):
    base, model = find_llm()
    law_text = "\n\n".join(f"[{o['name']}]\n{o['text'] or '(발전시설 관련 문장을 찾지 못함)'}" for o in ordinances) or "(조례 본문 없음)"
    law_text = law_text[:LAW_TEXT_LIMIT]
    law_block = "\n\n".join(
        f"[{l['name']} {l['article']} / 시행 {l['effective'][:4]}.{l['effective'][4:6]}.{l['effective'][6:]}]\n{l['text']}" for l in laws
    )[:UPPER_TEXT_LIMIT] or "(상위 법령을 가져오지 못함)"
    notice_block = "\n\n".join(f"[{n['title']} / 공고일 {n['date']} / {n.get('status', '')}]\n{n.get('text') or ''}" for n in notices)[:NOTICE_TEXT_LIMIT] or "(관련 입법예고 없음)"
    prompt = (
        f"대상지: {address}\n\n"
        f"계산된 이격거리 (브이월드 공개자료, 필지 경계 기준 최단거리, 단위 m):\n"
        f"{json.dumps(measurements, ensure_ascii=False, indent=1)}\n\n"
        f"상위 법령(국가 기준, 조례보다 우선):\n{law_block}\n\n"
        f"해당 지자체 현행 조례에서 찾은 발전시설 관련 문장:\n{law_text}\n\n"
        f"계획 조례의 가장 최근 입법예고:\n{notice_block}"
    )
    system = (
        "당신은 대한민국 개발행위허가 실무 검토자입니다. 노지형 태양광 발전시설 입지를 검토합니다. "
        "주어진 거리 숫자와 조례 문장만 근거로 쓰고, 숫자를 새로 계산하거나 지어내지 마세요. "
        "조례 문장에 없는 기준은 '조례에서 확인 불가'라고 쓰세요. "
        "다음 순서로 짧게 한국어로 쓰세요. 1) 종합 의견(적합 / 부적합 / 추가 확인 필요 중 하나) "
        "2) 근거 조문과 기준값 3) 계산값과의 비교 4) 현장·서류로 추가 확인할 것. "
        "입법예고가 '개정 예정'이면 현행 기준과 무엇이 달라지는지, 계산값이 개정안 기준으로는 어떻게 되는지 따로 한 항목으로 쓰고 아직 확정 전이라는 점을 밝히세요. "
        "입법예고가 '이미 반영됐거나 폐기된 것으로 보임'이면 판정 근거로 쓰지 말고 참고로 한 줄만 쓰세요. "
        f"오늘은 {datetime.now():%Y년 %m월 %d일}입니다. 상위 법령은 시행일이 지났으면 조례보다 우선합니다. "
        "조례의 이격거리 기준이 상위 법령이 허용하는 범위(지역·대상·거리)를 넘는 것으로 보이면 '상위법과 충돌 가능성'으로 따로 적고, 최종 판단은 허가권자 확인이 필요하다고 쓰세요. "
        "도로 거리는 도로 중심선 기준이고, 주소 없는 건물은 자료에서 빠질 수 있다는 점을 고려하세요. "
        "화면에 글자 그대로 보이므로 #, **, 표(|) 같은 마크다운 기호 없이 평범한 문장과 '- ' 목록으로만 쓰세요."
    )
    answer = http_json(f"{base}/v1/chat/completions", {
        "model": model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}],
        "temperature": 0.2,
        "max_tokens": 1500,
        "stream": False,
    }, timeout=900)  # 로컬 모델은 느릴 수 있어 15분까지 기다린다
    text = answer["choices"][0]["message"].get("content") or ""
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()  # 생각 과정은 빼고 답만
    return text, model


# ---------------------------------------------------------------- 웹 서버
app = FastAPI(title="OOA 로컬 브릿지")
app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS, allow_methods=["GET", "POST"], allow_headers=["Content-Type"])


@app.middleware("http")
async def allow_private_network(request: Request, call_next):
    # https 사이트가 이 컴퓨터(127.0.0.1)를 부를 때 크롬이 묻는 "사설망 접근 허용" 답
    response = await call_next(request)
    if request.headers.get("access-control-request-private-network") == "true":
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


class Parcel(BaseModel):
    pnu: str = Field(pattern=r"^[0-9]{19}$")
    address: str = Field(default="", max_length=200)


class IssueRequest(BaseModel):
    parcels: list[Parcel] = Field(min_length=1, max_length=30)
    landuse: bool = True  # 토지이용계획확인원 (토지이음 열람본 PDF)
    ledger: bool = False  # 토지(임야)대장 (정부24 다량신청)
    registry: bool = False  # 등기사항증명서 (결제 직전까지)
    usage: str = Field(default="열람", pattern="^(열람|발급)$")
    scope: str = Field(default="말소사항포함", pattern="^(말소사항포함|현재유효사항)$")
    building: bool = False  # 그 필지 위 건물 등기도 함께
    print_out: bool = False  # 저장한 PDF를 기본 프린터로 인쇄


class LoginRequest(BaseModel):
    user_id: str = Field(min_length=1, max_length=50)
    password: str = Field(min_length=1, max_length=100)
    captcha: str = Field(min_length=1, max_length=20)


class ReviewRequest(BaseModel):
    pnu: str = Field(pattern=r"^[0-9]{19}$")
    address: str = Field(default="", max_length=200)
    measurements: dict


@app.get("/llm")
def llm_status():
    """로컬 AI 연결 확인용: 브라우저에서 http://127.0.0.1:8000/llm 을 열어 보면 된다."""
    try:
        base, model = find_llm()
        return {"ok": True, "url": base, "model": model}
    except RuntimeError as error:
        return {"ok": False, "message": str(error)}


@app.post("/review")
def review(body: ReviewRequest):
    messages = []  # 화면 아래에 보여줄 안내문
    ordinances = []
    province, sigungu = split_address(body.address)
    if not sigungu:
        messages.append("주소에서 시·군·구 이름을 찾지 못해 조례를 찾지 않았어요.")
    else:
        try:
            for item in find_ordinances(province, sigungu):
                item["text"] = related_text(item["serial"])
                item["link"] = f"https://www.law.go.kr/자치법규/{quote(item['name'].replace(' ', ''))}"
                ordinances.append(item)
            if not ordinances:
                messages.append(f"{sigungu}의 계획 조례를 찾지 못했어요.")
        except (OSError, ValueError, RuntimeError) as error:
            messages.append(f"조례 검색 실패: {error}")

    notices = []
    if sigungu:
        notices, note = collect_notices(sigungu, ordinances)
        if note:
            messages.append(note)

    laws = []
    try:
        laws = upper_law_articles()
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        messages.append(f"상위 법령(재생에너지법) 조회 실패: {error}")

    report, model = "", ""
    try:
        report, model = ask_local_ai(body.address, body.measurements, ordinances, notices, laws)
    except (OSError, ValueError, KeyError, TypeError, IndexError, RuntimeError) as error:
        messages.append(f"AI 판정 실패: {error}")

    return {
        "sigungu": sigungu,
        "ordinances": [{"name": o["name"], "date": o["date"], "link": o["link"], "found": bool(o["text"])} for o in ordinances],
        "notices": [{"title": n["title"], "date": n["date"], "link": n["link"], "status": n.get("status", "")} for n in notices],
        "laws": [{"name": l["name"], "article": l["article"], "effective": l["effective"], "link": l["link"]} for l in laws],
        "report": report,
        "model": model,
        "notice": " ".join(messages),
    }


@app.get("/law-test")
def law_test(address: str = "전북특별자치도 군산시 나포면 서포리 465-6"):
    """조례 검색 확인용: 브라우저에서 http://127.0.0.1:8000/law-test 를 열면 찾은 조례와 AI에 넘길 글을 보여준다."""
    province, sigungu = split_address(address)
    try:
        items = find_ordinances(province, sigungu)
        for item in items:
            item["text"] = related_text(item["serial"])
        notices, note = collect_notices(sigungu, items)
        return {"ok": True, "sigungu": sigungu, "ordinances": items, "notices": notices, "notices_note": note,
                "laws": upper_law_articles()}
    except (OSError, ValueError, RuntimeError) as error:
        return {"ok": False, "sigungu": sigungu, "message": str(error)}


@app.get("/health")
def health():
    return {"ok": True, "folder": str(SAVE_ROOT)}


@app.post("/issue")
def issue(body: IssueRequest):
    if LOCK.locked():
        raise HTTPException(409, "다른 발급 작업이 진행 중이에요. 결제를 기다리는 중이면 [마침]을 누른 뒤 다시 시작해 주세요.")
    if not (body.landuse or body.ledger or body.registry):
        raise HTTPException(400, "받을 문서를 하나 이상 골라 주세요.")
    job = Job(body)
    JOBS[job.id] = job
    job.say(f"작업 시작: {len(job.parcels)}필지")
    start_job(job)
    return job.public()


@app.get("/jobs-current")
def job_current():
    """진행 중인 발급 작업 (없으면 null). 웹 화면을 새로고침해도 이어서 보거나 멈출 수 있게."""
    job = BROWSER.get("job")
    if job is None or job.state in ("done", "error"):
        return {"job": None}
    return {"job": job.public()}


def find_job(job_id):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "작업을 찾지 못했어요. 브릿지를 다시 켰다면 처음부터 시작해 주세요.")
    return job


@app.get("/jobs/{job_id}")
def job_status(job_id: str):
    return find_job(job_id).public()


@app.post("/jobs/{job_id}/login")
def job_login(job_id: str, body: LoginRequest):
    """웹 화면에서 입력한 등기소 로그인 값. 작업 스레드가 한 번 쓰고 바로 버린다 (저장·기록하지 않음)."""
    job = find_job(job_id)
    if job.state != "login":
        raise HTTPException(409, "지금은 로그인 단계가 아니에요.")
    job.login_error = ""
    job.login_request = body.model_dump()
    return {"ok": True}


class Gov24Event(BaseModel):
    event: str = Field(pattern="^(login|log|error|applied|printed)$")
    text: str = Field(default="", max_length=500)
    index: int = -1


class Gov24Pdf(BaseModel):
    label: str = Field(max_length=40)
    data: str = Field(max_length=30_000_000)  # base64 PDF


def gov_public():
    t = GOV_TASK
    group = t["groups"][t["index"]] if t["phase"] == "apply" and t["index"] < len(t["groups"]) else None
    return {"phase": t["phase"], "index": t["index"], "group": group, "since": t["since"],
            "expected": t["expected"], "saved": t["saved"]}


@app.get("/gov24/task")
def gov24_task():
    """도우미 확장이 묻는 지금 할 일 (없으면 idle)."""
    if GOV_TASK["job"] is not None:
        GOV_TASK["seen"] += 1
    return gov_public()


@app.post("/gov24/event")
def gov24_event(body: Gov24Event):
    job = GOV_TASK["job"]
    if job is None:
        return gov_public()
    if job.want_stop:
        return {"phase": "idle"}  # 멈춘 작업이면 확장도 손을 뗀다
    if body.event == "login":
        job.state, job.login_site = "login", "gov24"
        job.step = "정부24 로그인을 기다리는 중 (평소 크롬에서 직접 로그인)"
        return gov_public()
    if job.state == "login":
        job.state = "running"
    if body.event == "log":
        job.say(f"  정부24: {body.text}")
    elif body.event == "error":
        job.fail(f"정부24: {body.text}")
    elif body.event == "applied" and body.index == GOV_TASK["index"]:
        group = GOV_TASK["groups"][GOV_TASK["index"]]
        job.say(f"  정부24 신청 완료: {group['ri']} {group['names']}")
        GOV_TASK["index"] += 1
        if GOV_TASK["index"] >= len(GOV_TASK["groups"]):
            GOV_TASK["phase"] = "print"
            job.step = f"토지대장 처리완료를 기다렸다가 출력 중 (0/{GOV_TASK['expected']}) — 인쇄 창에서 [저장]을 눌러 주세요"
    elif body.event == "printed":
        # 출력 창의 [인쇄]로 사람이 저장(또는 종이 출력)을 마쳤다. 문서 보호 때문에 파일은 브릿지가 만들지 않는다 (2026-12-07)
        GOV_TASK["saved"] += 1
        name = grab_print_pdf(job, body.text or "문서")  # '토지대장용 크롬'(인쇄 창 없이 바로 저장)이면 파일을 옮긴다
        job.say(f"  정부24 출력 완료 ({GOV_TASK['saved']}/{GOV_TASK['expected']}): {name or body.text}")
        job.step = f"토지대장 출력 중 ({GOV_TASK['saved']}/{GOV_TASK['expected']}) — 인쇄 창에서 [저장]을 눌러 주세요"
        if GOV_TASK["saved"] >= GOV_TASK["expected"]:
            GOV_TASK["phase"] = "done"
        return {**gov_public(), "file": name}
    return gov_public()


@app.post("/gov24/pdf")
def gov24_pdf(body: Gov24Pdf):
    """확장이 문서출력 창을 PDF로 만든 것을 저장한다 (+ 인쇄)."""
    job = GOV_TASK["job"]
    if job is None:
        raise HTTPException(409, "진행 중인 토지대장 작업이 없어요.")
    path = job.folder / safe_name(f"토지대장_{body.label}.pdf")
    path.write_bytes(base64.b64decode(body.data))
    job.files.append(str(path))
    job.say(f"  저장: {path.name}")
    GOV_TASK["saved"] += 1
    job.step = f"토지대장 처리완료를 기다렸다가 PDF로 저장 중 ({GOV_TASK['saved']}/{GOV_TASK['expected']})"
    if job.options.print_out:
        print_file(job, path)
    if GOV_TASK["saved"] >= GOV_TASK["expected"]:
        GOV_TASK["phase"] = "done"
    return {"ok": True}


@app.post("/diag/gov24")
def diag_start():
    """진단 시작: 브릿지 크롬으로 정부24를 열어 본다. 결과는 GET /diag/gov24."""
    if LOCK.locked():
        raise HTTPException(409, "발급 작업이 진행 중이에요.")
    DIAG["result"] = None
    if not (WORKER["thread"] and WORKER["thread"].is_alive()):
        WORKER["thread"] = threading.Thread(target=worker_loop, daemon=True)
        WORKER["thread"].start()
    JOB_QUEUE.put(diag_gov24)
    return {"ok": True}


@app.get("/diag/gov24")
def diag_result():
    return {"done": DIAG["result"] is not None, "result": DIAG["result"]}


@app.post("/jobs/{job_id}/captcha")
def job_captcha(job_id: str):
    find_job(job_id).want_captcha = True
    return {"ok": True}


@app.post("/jobs/{job_id}/front")
def job_front(job_id: str):
    find_job(job_id).want_front = True
    return {"ok": True}


@app.post("/jobs/{job_id}/finish")
def job_finish(job_id: str):
    find_job(job_id).want_finish = True
    return {"ok": True}


@app.post("/jobs/{job_id}/stop")
def job_stop(job_id: str):
    job = find_job(job_id)
    job.want_stop = job.want_finish = True
    return {"ok": True}


@app.post("/jobs/{job_id}/open-folder")
def job_open_folder(job_id: str):
    os.startfile(str(find_job(job_id).folder))
    return {"ok": True}


@app.get("/jobs/{job_id}/files/{index}")
def job_file(job_id: str, index: int):
    job = find_job(job_id)
    if not 0 <= index < len(job.files):
        raise HTTPException(404, "파일이 없어요.")
    return FileResponse(Path(job.files[index]), media_type="application/pdf", headers={"Content-Disposition": "inline"})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--setup", action="store_true", help="비밀번호를 윈도우 자격 증명 관리자에 저장")
    args = parser.parse_args()
    if args.setup:
        setup_secrets()
    else:
        SAVE_ROOT.mkdir(parents=True, exist_ok=True)
        print(f"로컬 브릿지 시작: http://127.0.0.1:8000  (저장 폴더 {SAVE_ROOT})")
        # reload=True: 이 파일이 바뀌면 브릿지가 스스로 다시 켜진다 (창을 닫았다 열 필요 없음)
        uvicorn.run("local_bridge:app", host="127.0.0.1", port=8000, reload=True,
                    reload_dirs=[str(Path(__file__).resolve().parent)])
