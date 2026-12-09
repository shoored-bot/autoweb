// 정부24 화면마다 할 일: 다량신청서 입력·신청, 주소검색 창 고르기, 신청 내역에서 문서출력, 출력 창의 [인쇄] 누르기

const ID = '토지임야대장다량신청서_IN-토지임야대장다량신청서_';
const FORM_URL = 'https://www.gov.kr/mw/AA040OfferMainFrm.do?capp_biz_cd=SG4CADM2015&HighCtgCD=-&FAX_TYPE=N&img=02&selectedSeq=';
const LIST_URL = 'https://plus.gov.kr/mypage/mbrAplySrvcList/';

const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const visible = (el) => !!(el && el.offsetParent !== null);
const log = (text) => send({ type: 'event', body: { event: 'log', text } });
const fail = (text) => send({ type: 'event', body: { event: 'error', text } });
const store = {
  get: (key) => new Promise((resolve) => chrome.storage.local.get(key, (v) => resolve(v[key]))),
  set: (obj) => new Promise((resolve) => chrome.storage.local.set(obj, resolve)),
};

// 정부24 신청 내역의 시각 글자(한국 시간 'YYYYMMDD HH:MM:SS')로 바꾼다
function kst(ms) {
  const d = new Date(ms + 9 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

async function waitFor(check, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await sleep(300);
  }
  return null;
}

function badge(text) {
  let box = document.getElementById('ooa-badge');
  if (!box) {
    box = document.createElement('div');
    box.id = 'ooa-badge';
    box.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;background:#1c3faa;color:#fff;padding:8px 12px;border-radius:6px;font:13px sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.3);max-width:360px';
    document.body.appendChild(box);
  }
  box.textContent = `OOA 도우미: ${text}`;
}

function setValue(el, value) {
  el.focus();
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.blur();
}

// ---------------------------------------------------------------- 다량신청서
async function fillForm(task) {
  const g = task.group;
  const ver = chrome.runtime.getManifest().version;
  badge(`토지대장 입력 중 (v${ver}): ${g.ri} ${g.names}`);
  log(`도우미 v${ver}: 신청서 입력 시작 (${g.ri} ${g.names})`);
  // 이 화면의 확인·알림창 자동 [확인]. 답이 안 와도 5초 뒤 그냥 진행한다 (2026-12-07)
  await Promise.race([send({ type: 'main' }), sleep(5000)]);
  // 정부24 입력칸 id 에는 눈에 안 띄는 '.' 이 들어 있다 (예: 대장구분_.라디오코드_1, 2026-12-07 확인)
  document.getElementById(`${ID}대장구분_.라디오코드_${g.forest ? 2 : 1}`).click();

  // 소재지: 주소검색 새 창에서 리 이름으로 찾고 법정동 코드가 같은 줄을 고른다 (그 창의 일은 아래 pickArea 가 한다)
  const nameBox = document.getElementById(`${ID}신청토지소재지_지역정보_지역명`); // 이 칸만 type 속성이 없다 (2026-12-07 확인)
  const codeBox = document.querySelector(`input[id="${ID}신청토지소재지_지역정보_지역코드"]`);
  if (!(codeBox && codeBox.value === g.code && nameBox.value)) {
    await store.set({ ooaPick: { ri: g.ri, code: g.code, at: Date.now() } });
    document.getElementById('addrbtn').click();
    const ok = await waitFor(() => nameBox.value && codeBox.value === g.code, 40000);
    if (!ok) return fail(`소재지(${g.ri})를 고르지 못했어요. 주소검색 창이 막혔는지 확인해 주세요.`);
  }
  log(`소재지: ${nameBox.value}`);

  // 번지 줄: 첫 줄을 채우고 다음 필지마다 [+추가]
  const lines = () => ({
    san: [...document.querySelectorAll(`select[id="${ID}신청토지소재지_상세주소_산_.코드"]`)].filter(visible),
    bun: [...document.querySelectorAll(`input[type=text][id="${ID}신청토지소재지_상세주소_번지"]`)].filter(visible),
    ho: [...document.querySelectorAll(`input[type=text][id="${ID}신청토지소재지_상세주소_호"]`)].filter(visible),
  });
  for (let i = 0; i < g.rows.length; i += 1) {
    if (lines().bun.length <= i) {
      document.getElementById('add2').click();
      await waitFor(() => lines().bun.length > i, 5000);
    }
    const l = lines();
    setValue(l.san[i], g.rows[i].san);
    setValue(l.bun[i], g.rows[i].bun);
    setValue(l.ho[i], g.rows[i].ho); // 자동완성 글자가 남지 않게 덮어쓴다
  }
  const filled = lines().bun.slice(0, g.rows.length).map((b) => b.value).join(',');
  log(`번지 ${g.rows.length}줄: ${filled}`);

  // 수령방법: 온라인발급(본인출력)
  const recv = document.querySelector('input[type=text][id$="RECEIVE-TYPE"]');
  if (!recv.value.includes('온라인발급(본인출력)')) {
    await store.set({ ooaRecv: Date.now() });
    document.getElementById('수령방법선택').click();
    await sleep(1500);
    const inPage = [...document.querySelectorAll('a, button, label, li, td')].find((e) => visible(e) && e.textContent.trim() === '온라인발급(본인출력)');
    if (inPage) inPage.click();
    const ok = await waitFor(() => recv.value.includes('온라인발급(본인출력)'), 20000);
    if (!ok) return fail('수령방법(온라인발급 본인출력)을 고르지 못했어요.');
  }

  await store.set({ ooaSubmitted: { index: task.index, at: Date.now() } });
  badge(`민원신청하기: ${g.ri} ${g.names}`);
  document.getElementById('btn_end').click();
  // 신청이 되면 신청 내역 화면으로 넘어간다. 안 넘어가면 알림 글자를 남긴다
  await sleep(15000);
  const said = document.documentElement.dataset.ooaDialog;
  if (location.href.includes('AA040') || location.href.includes('EgovPageLink')) {
    fail(`민원신청 뒤 화면이 넘어가지 않았어요${said ? ` (정부24 안내: ${said})` : ''}`);
  }
}

// ---------------------------------------------------------------- 주소검색 새 창
async function pickArea() {
  const pick = await store.get('ooaPick');
  if (!pick || Date.now() - pick.at > 120000) return;
  const input = document.getElementById('txtAddr');
  const link = [...document.querySelectorAll('a')].find((a) => (a.getAttribute('onclick') || '').includes(pick.code));
  if (link) {
    await store.set({ ooaPick: null });
    link.click(); // 고르면 창이 스스로 신청서에 값을 넣고 닫힌다
    return;
  }
  if (input && input.value !== pick.ri) {
    setValue(input, pick.ri);
    const button = [...document.querySelectorAll('button, a, input[type=button]')].find((b) => (b.textContent || b.value || '').trim() === '검색');
    if (button) button.click();
  }
}

// ---------------------------------------------------------------- 수령방법 새 창 (모양을 아직 못 봐서 글자로 찾는다)
async function pickReceive() {
  const at = await store.get('ooaRecv');
  if (!at || Date.now() - at > 60000) return;
  // 표 칸(td)이 아니라 그 안의 링크(a)를 눌러야 값이 들어간다 (2026-12-07 확인: td 를 먼저 잡아 실패)
  const item = await waitFor(() => [...document.querySelectorAll('a, button')].find((e) => visible(e) && e.textContent.trim() === '온라인발급(본인출력)'), 8000);
  if (item) {
    await store.set({ ooaRecv: null });
    item.click();
  }
}

// ---------------------------------------------------------------- 신청 내역
async function listPage(task) {
  const submitted = await store.get('ooaSubmitted');
  if (task.phase === 'apply' && submitted && submitted.index === task.index && Date.now() - submitted.at < 180000) {
    // 신청 내역에 [민원신청하기]를 누른 뒤(1분 여유) 접수된 대장 줄이 실제로 있어야 신청 완료로 본다.
    // (2026-12-07: 신청이 안 됐는데 이 화면을 열었다는 것만으로 완료 처리된 일이 있었다)
    const after = kst(submitted.at - 60000);
    const row = await waitFor(() => [...document.querySelectorAll('table tbody tr')].find((tr) => {
      const t = tr.innerText.replace(/\s+/g, ' ');
      const when = (t.match(/\[(\d{8} \d{2}:\d{2}:\d{2})\]/) || [])[1] || '';
      return t.includes('대장') && when >= after;
    }), 15000);
    if (!row) return badge('방금 누른 민원신청이 신청 내역에 없어요. 신청서 화면의 안내를 확인해 주세요');
    await store.set({ ooaSubmitted: null });
    const next = await send({ type: 'event', body: { event: 'applied', index: task.index } });
    if (next && next.phase === 'apply') return send({ type: 'goto', url: FORM_URL });
    task = next || task;
  }
  if (task.phase !== 'print') return;
  const hold = await store.get('ooaHold');
  if (hold && Date.now() - hold < 600000) { // 출력 창이 열려 있는 동안(최대 10분)은 다음 문서를 누르지 않는다
    badge('출력 창에서 [저장]을 기다리는 중이에요');
    await sleep(10000);
    return location.reload();
  }
  badge(`토지대장 문서출력 기다리는 중 (저장 ${task.saved}/${task.expected})`);
  const busy = await store.get('ooaViewer');
  if (busy && Date.now() - busy < 90000) { // 출력 창을 저장하는 중
    await sleep(10000);
    return location.reload();
  }
  // 신청 내역 표는 화면이 열린 뒤 늦게 그려진다. 표가 나올 때까지 기다린 뒤 찾는다 (2026-12-07 확인)
  const findMine = () => [...document.querySelectorAll('table tbody tr')].find((tr) => {
    const t = tr.innerText.replace(/\s+/g, ' ');
    const when = (t.match(/\[(\d{8} \d{2}:\d{2}:\d{2})\]/) || [])[1] || '';
    return t.includes('대장') && when >= task.since && [...tr.querySelectorAll('button, a')].some((b) => b.textContent.trim() === '문서출력');
  });
  const mine = await waitFor(findMine, 15000);
  if (mine) {
    const receipt = (mine.innerText.match(/(\d{8}-\d{8})/) || [])[1] || '';
    await store.set({ ooaViewer: Date.now(), ooaLabel: receipt });
    [...mine.querySelectorAll('button, a')].find((b) => b.textContent.trim() === '문서출력').click();
    await sleep(15000);
  } // 못 찾았으면 아직 처리 전 → 다시 불러와 본다 (위에서 이미 15초 기다림)
  location.reload();
}

// ---------------------------------------------------------------- 문서출력 창
// 출력 창은 문서 보호(DRM)가 걸린 pdf.js 뷰어다. 화면을 찍거나 원본을 따로 빼내지 않고,
// 사이트가 정한 [인쇄]를 눌러 크롬 인쇄 창을 띄운다. 사람은 대상(PDF로 저장 또는 프린터)을 고르고 [저장]/[인쇄]만 누른다.
// 인쇄 창이 닫히면(afterprint) 브릿지에 알리고, 사람이 이 창을 닫으면 다음 문서로 넘어간다 (2026-12-07)
async function viewer() {
  await store.set({ ooaHold: Date.now() }); // 이 창이 끝날 때까지 신청 내역 화면은 다음 [문서출력]을 누르지 않는다
  const frame = await waitFor(() => {
    const f = document.getElementById('viewerFrame');
    const d = f && f.contentDocument;
    return d && d.querySelector('#viewer .page canvas') ? f : null;
  }, 30000);
  const label = (await store.get('ooaLabel')) || '문서'; // 신청 내역의 접수번호 (문서는 그림이라 글자를 못 읽는다)
  // 인쇄 창을 [취소]로 닫아도 사이트는 출력완료로 기록한다 (2026-12-07 확인).
  // 그래서 이 창은 자동으로 닫지 않는다. 사람이 저장을 확인하고 닫으면 그때 다음 문서로 넘어간다.
  let done = false;
  const finish = async () => {
    if (done) return;
    done = true;
    const res = await send({ type: 'event', body: { event: 'printed', text: label } });
    if (res && res.file) { // '토지대장용 크롬'으로 바로 저장되어 브릿지가 파일을 옮겼다 → 창을 닫고 다음 문서
      badge(`저장됨: ${res.file} — 다음 문서로 넘어가요`);
      await sleep(1500);
      window.close();
      return;
    }
    badge('저장이 끝났으면 이 창을 닫아 주세요. 닫으면 다음 문서로 넘어가요. (인쇄 창을 실수로 닫았다면 위쪽 [인쇄]를 다시 눌러 보세요)');
  };
  window.addEventListener('pagehide', () => { chrome.storage.local.set({ ooaHold: null, ooaViewer: null }); });
  window.addEventListener('afterprint', finish);
  if (frame) frame.contentWindow.addEventListener('afterprint', finish);
  badge(`[인쇄] 누르는 중 (${label}). 인쇄 창이 뜨면 대상을 [PDF로 저장]으로 두고 [저장]을 눌러 주세요`);
  await sleep(1500);
  const button = document.getElementById('btnPrint');
  if (button) button.click();
  else badge('[인쇄] 버튼을 못 찾았어요. 이 창 위쪽의 [인쇄]를 직접 눌러 주세요');
}

// ---------------------------------------------------------------- 시작
(async () => {
  const path = location.pathname;
  if (path.includes('AA040ProcIncSearch') || path.includes('/post/search/')) return pickArea();
  const task = await send({ type: 'task' });
  if (!task || task.phase === 'idle') return;
  if (path.includes('AA040CertPrintView')) return viewer();
  if (path.startsWith('/login')) {
    badge('정부24에 로그인해 주세요. 로그인하면 이어서 자동으로 진행해요.');
    return send({ type: 'event', body: { event: 'login' } });
  }
  if (path.includes('mbrAplySrvcList')) return listPage(task);
  if (document.getElementById('addrbtn') && document.getElementById('btn_end')) {
    if (task.phase === 'apply' && task.group) {
      try {
        await fillForm(task);
      } catch (error) {
        badge(`멈춤: ${error.message}`);
        fail(`신청서 입력 중 오류: ${error.message}`);
      }
    }
    return;
  }
  if (await store.get('ooaRecv')) return pickReceive();
})();
