// 정부24 도우미 확장의 뒤쪽 일꾼: 로컬 브릿지와 통신, 새 창 허용, 확인창 자동 [확인]

const BRIDGE = 'http://127.0.0.1:8000';

// 정부24 주소검색·문서출력은 새 창으로 열린다. 사람이 누르지 않아도 열리게 이 두 사이트만 팝업을 허용한다.
function allowPopups() {
  for (const pattern of ['https://www.gov.kr/*', 'https://plus.gov.kr/*']) {
    chrome.contentSettings.popups.set({ primaryPattern: pattern, setting: 'allow' });
  }
}
chrome.runtime.onInstalled.addListener(allowPopups);
chrome.runtime.onStartup.addListener(allowPopups);

async function bridge(path, body) {
  const res = await fetch(`${BRIDGE}${path}`, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    try {
      if (msg.type === 'task') return reply(await bridge('/gov24/task'));
      if (msg.type === 'event') return reply(await bridge('/gov24/event', msg.body));
      if (msg.type === 'main') {
        // 페이지 자체의 확인·알림창은 자동으로 [확인] (알림 글자는 브릿지 기록으로)
        await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id },
          world: 'MAIN',
          func: () => {
            if (window.__ooaDialogs) return;
            window.__ooaDialogs = true;
            window.confirm = (m) => { document.documentElement.dataset.ooaDialog = String(m); return true; };
            window.alert = (m) => { document.documentElement.dataset.ooaDialog = String(m); };
          },
        });
        return reply({ ok: true });
      }
      if (msg.type === 'goto') {
        await chrome.tabs.update(sender.tab.id, { url: msg.url });
        return reply({ ok: true });
      }
      return reply({ ok: false });
    } catch (error) {
      const text = String(error && error.message ? error.message : error);
      bridge('/gov24/event', { event: 'error', text: `${msg.type}: ${text}` }).catch(() => {});
      return reply({ ok: false, error: text });
    }
  })();
  return true; // 비동기로 답한다
});
