'use client';
// 공적장부 자동발급 패널: 고른 필지 전체를 로컬 브릿지로 보내 토지이용계획 PDF 저장·등기 결제 직전까지 신청, 진행 상황·로그인 입력

import { useEffect, useRef, useState } from 'react';

const BRIDGE_URL = 'http://127.0.0.1:8000';
const BRIDGE_OFF = '이 컴퓨터의 로컬 브릿지가 꺼져 있어요. local_bridge 폴더의 start_bridge.bat 을 먼저 실행해 주세요.';
const STATE_TEXT = { running: '진행 중', login: '로그인 기다림', payment: '결제 기다림', done: '끝', error: '끝 (실패 있음)' };

async function post(path, body) {
  const res = await fetch(`${BRIDGE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '요청이 거절됐어요.');
  return data;
}

// Enter 를 눌러도 바깥 이격거리 계산 폼이 제출되지 않게 막는다
const noSubmit = (e) => { if (e.key === 'Enter') e.preventDefault(); };

export default function IssuePanel({ parcels }) {
  const [docs, setDocs] = useState({ landuse: false, ledger: false, registry: false });
  const [usage, setUsage] = useState('열람');
  const [scope, setScope] = useState('말소사항포함');
  const [building, setBuilding] = useState(false);
  const [printOut, setPrintOut] = useState(false);
  const [job, setJob] = useState(null);
  const [message, setMessage] = useState('');
  const [login, setLogin] = useState({ user_id: '', password: '', captcha: '' });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // 웹 화면을 새로 열어도 브릿지에서 진행 중인 작업을 이어서 보여 준다 (멈추기도 가능)
  useEffect(() => {
    fetch(`${BRIDGE_URL}/jobs-current`)
      .then((res) => res.json())
      .then((data) => {
        if (data.job && alive.current) {
          setJob(data.job);
          watch(data.job.id);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const busy = job && ['running', 'login', 'payment'].includes(job.state);
  const ready = parcels.length > 0 && (docs.landuse || docs.ledger || docs.registry) && !busy;

  async function watch(id) {
    while (alive.current) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      try {
        const res = await fetch(`${BRIDGE_URL}/jobs/${id}`);
        if (!res.ok) throw new Error();
        const next = await res.json();
        if (!alive.current) return;
        setJob(next);
        if (next.state === 'done' || next.state === 'error') return;
      } catch {
        setMessage('진행 중에 로컬 브릿지 연결이 끊겼어요.');
        return;
      }
    }
  }

  async function onStart() {
    setMessage('로컬 브릿지에 요청하는 중…');
    setJob(null);
    try {
      const data = await post('/issue', {
        parcels, landuse: docs.landuse, ledger: docs.ledger, registry: docs.registry, usage, scope, building, print_out: printOut,
      });
      setMessage('');
      setJob(data);
      watch(data.id);
    } catch (error) {
      setMessage(error instanceof TypeError ? BRIDGE_OFF : error.message);
    }
  }

  async function act(path, body) {
    try {
      await post(`/jobs/${job.id}${path}`, body);
    } catch (error) {
      setMessage(error instanceof TypeError ? BRIDGE_OFF : error.message);
    }
  }

  async function onLogin() {
    if (!login.user_id || !login.password || !login.captcha) {
      setMessage('아이디, 비밀번호, 자동입력 방지 숫자를 모두 입력해 주세요.');
      return;
    }
    setMessage('로그인 시도 중…');
    await act('/login', login);
    setLogin((l) => ({ ...l, password: '', captcha: '' })); // 비밀번호는 화면에도 남기지 않는다
  }

  return (
    <div className="detail-block">
      <h3 className="detail-label">공적장부 자동발급 (이 컴퓨터, {parcels.length}필지)</h3>
      <p className="detail-desc">위 부지 필지 전체를 한 번에 처리해요. 로그인과 등기 결제만 직접 하시면 돼요.</p>

      <div className="issue-options">
        <label className="issue-check">
          <input type="checkbox" checked={docs.landuse} disabled={busy} onChange={(e) => setDocs((d) => ({ ...d, landuse: e.target.checked }))} />
          토지이용계획확인원 (토지이음 열람본 PDF)
        </label>
        <label className="issue-check">
          <input type="checkbox" checked={docs.registry} disabled={busy} onChange={(e) => setDocs((d) => ({ ...d, registry: e.target.checked }))} />
          등기사항증명서 (결제 직전까지 자동 신청)
        </label>
        <label className="issue-check">
          <input type="checkbox" checked={docs.ledger} disabled={busy} onChange={(e) => setDocs((d) => ({ ...d, ledger: e.target.checked }))} />
          토지(임야)대장 (정부24 다량신청, PDF 저장)
        </label>
        {docs.registry && (
          <div className="issue-sub">
            <label>용도
              <select value={usage} disabled={busy} onChange={(e) => setUsage(e.target.value)}>
                <option value="열람">열람 (참고용, PDF 저장 가능)</option>
                <option value="발급">발급 (제출용, 출력)</option>
              </select>
            </label>
            <label>범위
              <select value={scope} disabled={busy} onChange={(e) => setScope(e.target.value)}>
                <option value="말소사항포함">말소사항 포함</option>
                <option value="현재유효사항">현재 유효사항만</option>
              </select>
            </label>
            <label className="issue-check">
              <input type="checkbox" checked={building} disabled={busy} onChange={(e) => setBuilding(e.target.checked)} />
              필지 위 건물 등기도 함께
            </label>
          </div>
        )}
        <label className="issue-check">
          <input type="checkbox" checked={printOut} disabled={busy} onChange={(e) => setPrintOut(e.target.checked)} />
          저장한 PDF를 기본 프린터로도 인쇄
        </label>
        {docs.registry && <p className="detail-desc">등기는 결제 뒤 등기소 창에서 열람·인쇄·PDF 저장을 직접 해 주세요.</p>}
        {docs.ledger && <p className="detail-desc">토지대장은 평소 크롬의 'OOA 정부24 도우미' 확장이 입력·신청하고, 처리완료되면 문서출력을 PDF로 저장해요(정부24 출력은 한 번뿐). 확장이 설치되어 있어야 해요.</p>}
      </div>

      {message && <p className="detail-desc" role="status">{message}</p>}

      {job && (
        <div className="issue-progress" role="status">
          <p className="issue-step"><strong>{STATE_TEXT[job.state] || job.state}</strong> · {job.step}</p>

          {job.state === 'login' && job.loginSite === 'gov24' && (
            <div className="issue-login">
              <p className="detail-desc">정부24 로그인: 평소 크롬에 열린 정부24 화면에서 간편인증 등으로 직접 로그인해 주세요. 로그인되면 도우미 확장이 이어서 입력·신청·PDF 저장을 해요.</p>
            </div>
          )}

          {job.state === 'login' && job.loginSite !== 'gov24' && (
            <div className="issue-login">
              <p className="detail-desc">등기소 로그인: 여기서 입력하거나, [등기소 창 열기]로 창에서 직접 로그인해도 돼요. 입력한 값은 이 컴퓨터의 브릿지로만 가고 저장하지 않아요.</p>
              {job.captcha
                ? <img className="issue-captcha" src={`data:image/png;base64,${job.captcha}`} alt="자동입력 방지 숫자" />
                : <p className="detail-desc">자동입력 방지 그림을 가져오지 못했어요. 등기소 창에서 직접 로그인해 주세요.</p>}
              <input type="text" placeholder="등기소 아이디" autoComplete="off" value={login.user_id} onKeyDown={noSubmit} onChange={(e) => setLogin((l) => ({ ...l, user_id: e.target.value }))} />
              <input type="password" placeholder="비밀번호" autoComplete="off" value={login.password} onKeyDown={noSubmit} onChange={(e) => setLogin((l) => ({ ...l, password: e.target.value }))} />
              <input type="text" placeholder="자동입력 방지 숫자" autoComplete="off" value={login.captcha} onKeyDown={noSubmit} onChange={(e) => setLogin((l) => ({ ...l, captcha: e.target.value }))} />
              {job.loginError && <p className="detail-desc issue-error">{job.loginError}</p>}
              <div className="issue-buttons">
                <button type="button" className="btn-primary" onClick={onLogin}>로그인</button>
                <button type="button" className="btn-secondary" onClick={() => act('/captcha')}>숫자 새로고침</button>
                <button type="button" className="btn-secondary" onClick={() => act('/front')}>등기소 창 열기</button>
              </div>
            </div>
          )}

          {job.state === 'payment' && (
            <div className="issue-login">
              <p className="detail-desc">결제대상에 담은 등기 {job.added.length}건이에요. 등기소 창에서 이 건들을 체크하고 [결제]를 눌러 주세요. 결제·출력이 끝나면 [마침]을 눌러 주세요. 등기소 창은 결제 화면 그대로 열어 둬요. 창을 닫지 않으면 다음 신청 때 다시 로그인하지 않아도 돼요(오래 두면 등기소가 로그인을 풀 수 있어요).</p>
              <ul className="issue-list">{job.added.map((a) => <li key={a}>{a}</li>)}</ul>
              <div className="issue-buttons">
                <button type="button" className="btn-primary" onClick={() => act('/front')}>등기소 창 열기</button>
                <button type="button" className="btn-secondary" onClick={() => act('/finish')}>마침</button>
              </div>
            </div>
          )}

          {job.files?.length > 0 && (
            <div className="issue-files">
              <p className="detail-desc">저장한 파일 ({job.folder})</p>
              <ul className="issue-list">
                {job.files.map((name, i) => (
                  <li key={name}><a href={`${BRIDGE_URL}/jobs/${job.id}/files/${i}`} target="_blank" rel="noreferrer">{name}</a></li>
                ))}
              </ul>
              <button type="button" className="btn-secondary" onClick={() => act('/open-folder')}>저장 폴더 열기</button>
            </div>
          )}

          <details className="issue-log">
            <summary>진행 기록</summary>
            <pre>{(job.log || []).join('\n')}</pre>
          </details>
        </div>
      )}

      {busy && job.state !== 'payment' && (
        <button type="button" className="btn-secondary issue-stop" onClick={() => act('/stop')}>작업 멈추기</button>
      )}
      <button type="button" className="btn-primary" onClick={onStart} disabled={!ready}>
        {busy ? '진행 중…' : `공적장부 자동발급 (${parcels.length}필지)`}
      </button>
    </div>
  );
}
