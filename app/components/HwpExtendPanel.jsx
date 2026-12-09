'use client';
// 개발행위 기간연장 변경 서류(한글 .hwp) 자동 편집 패널 (100% 브라우저 내 처리 · 서버 전송 없음)

import { useEffect, useRef, useState } from 'react';
import { extendHwp, inspectHwp } from './hwpExtend';

const DB_NAME = 'ooaHwpPrefs';
const STORE_NAME = 'handles';
const DIR_KEY = 'saveDir';

const closeIcon = (
  <svg viewBox="0 0 20 20" fill="currentColor" width="14" height="14" aria-hidden="true">
    <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
  </svg>
);

/* ---------- IndexedDB에 저장 폴더 핸들 기억하기 ---------- */
function openPrefDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadSavedDir() {
  try {
    const db = await openPrefDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(DIR_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function persistSavedDir(handle) {
  try {
    const db = await openPrefDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      if (handle) tx.objectStore(STORE_NAME).put(handle, DIR_KEY);
      else tx.objectStore(STORE_NAME).delete(DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // 저장 실패 시 현재 세션에서만 유지
  }
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function makeOutputName(name) {
  if (/\(변경\)\.hwp$/i.test(name)) return name;
  return name.replace(/\.hwp$/i, '') + '(변경).hwp';
}

async function ensureWritePermission(dirHandle) {
  const opts = { mode: 'readwrite' };
  if ((await dirHandle.queryPermission(opts)) === 'granted') return true;
  return (await dirHandle.requestPermission(opts)) === 'granted';
}

export default function HwpExtendPanel({ onClose, onToast }) {
  const now = new Date();
  // files item: { file, buffer, info, error, expanded, overrides, excludedIds }
  const [files, setFiles] = useState([]);
  const [saveDir, setSaveDir] = useState(null);
  const [canPickDir, setCanPickDir] = useState(false);
  const [endYear, setEndYear] = useState(String(now.getFullYear() + 3));
  const [endMonth, setEndMonth] = useState('12');
  const [endDay, setEndDay] = useState('');
  const [docYear, setDocYear] = useState(String(now.getFullYear()));
  const [docMonth, setDocMonth] = useState(String(now.getMonth() + 1).padStart(2, '0'));
  const [docDay, setDocDay] = useState('');
  const [includeReason, setIncludeReason] = useState(true);
  const [reasonText, setReasonText] = useState('한전 계통 연계 지연');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [resultMsg, setResultMsg] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    setCanPickDir(typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function');
    loadSavedDir().then((handle) => {
      if (handle) setSaveDir(handle);
    });
  }, []);

  async function onPickSaveDir() {
    if (!canPickDir) return;
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      setSaveDir(handle);
      await persistSavedDir(handle);
      onToast?.(`저장 폴더를 '${handle.name}'(으)로 설정했어요.`);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setResultMsg('저장 폴더를 선택하지 못했어요. 다시 시도해 주세요.');
      }
    }
  }

  async function onClearSaveDir() {
    setSaveDir(null);
    await persistSavedDir(null);
    onToast?.('지정된 저장 폴더를 해제했어요. 기본 다운로드 폴더로 저장됩니다.');
  }

  async function handleFiles(fileList) {
    const arr = Array.from(fileList || []).filter((f) => /\.hwp$/i.test(f.name));
    if (arr.length === 0) {
      setResultMsg('한글(.hwp) 파일을 선택해 주세요.');
      return;
    }
    setResultMsg('');
    const parsed = [];
    for (const file of arr) {
      try {
        const buffer = await file.arrayBuffer();
        const info = await inspectHwp(buffer);
        parsed.push({
          file,
          buffer,
          info,
          error: null,
          // 경고가 있는 파일은 자동으로 상세 확인창을 펼쳐 보여줌
          expanded: (info.warnings?.length || 0) > 0,
          overrides: {
            applicant: info.applicant || '',
            location: info.location || '',
            recipient: info.recipient || '김제시장 귀하',
            origEndYear: info.origEndYear || '',
            origEndMonth: info.origEndMonth || '',
          },
          excludedIds: [],
        });
      } catch (err) {
        parsed.push({
          file,
          buffer: null,
          info: null,
          error: err.message || '파일을 읽지 못했습니다.',
          expanded: false,
          overrides: {},
          excludedIds: [],
        });
      }
    }
    setFiles((prev) => {
      const map = new Map(prev.map((item) => [item.file.name, item]));
      for (const item of parsed) map.set(item.file.name, item);
      return Array.from(map.values());
    });
    if (inputRef.current) inputRef.current.value = '';
    const firstOk = parsed.find((p) => p.info?.origEndYear);
    if (firstOk && files.length === 0) {
      const y = parseInt(firstOk.info.origEndYear, 10);
      if (Number.isFinite(y)) setEndYear(String(y + 3));
      if (firstOk.info.origEndMonth) setEndMonth(firstOk.info.origEndMonth);
    }
  }

  function removeFile(name) {
    setFiles((prev) => prev.filter((item) => item.file.name !== name));
  }

  function toggleExpand(name) {
    setFiles((prev) => prev.map((item) => (item.file.name === name ? { ...item, expanded: !item.expanded } : item)));
  }

  function updateOverride(name, key, val) {
    setFiles((prev) =>
      prev.map((item) =>
        item.file.name === name ? { ...item, overrides: { ...item.overrides, [key]: val } } : item,
      ),
    );
  }

  function toggleCandidate(name, cid) {
    setFiles((prev) =>
      prev.map((item) => {
        if (item.file.name !== name) return item;
        const set = new Set(item.excludedIds);
        if (set.has(cid)) set.delete(cid);
        else set.add(cid);
        return { ...item, excludedIds: Array.from(set) };
      }),
    );
  }

  async function onConvert() {
    const valid = files.filter((f) => f.buffer && !f.error);
    if (valid.length === 0) {
      setResultMsg('먼저 변환할 한글(.hwp) 파일을 올려 주세요.');
      return;
    }
    if (!/^\d{4}$/.test(endYear.trim()) || !/^\d{1,2}$/.test(endMonth.trim())) {
      setResultMsg('변경 준공 연도(4자리)와 월(1~12)을 정확히 입력해 주세요.');
      return;
    }
    if (!/^\d{4}$/.test(docYear.trim()) || !/^\d{1,2}$/.test(docMonth.trim())) {
      setResultMsg('신청일자 연도(4자리)와 월(1~12)을 정확히 입력해 주세요.');
      return;
    }

    setBusy(true);
    setResultMsg('');
    try {
      let useDir = null;
      if (saveDir) {
        const ok = await ensureWritePermission(saveDir);
        if (ok) useDir = saveDir;
        else setResultMsg('폴더 쓰기 권한이 허용되지 않아 기본 다운로드로 저장합니다.');
      }

      const summaries = [];
      for (let i = 0; i < valid.length; i++) {
        const item = valid[i];
        const ov = item.overrides || {};
        const { bytes, blob, summary } = await extendHwp(item.buffer, {
          endYear: endYear.trim(),
          endMonth: endMonth.trim().padStart(2, '0'),
          endDay: endDay.trim(),
          docYear: docYear.trim(),
          docMonth: docMonth.trim().padStart(2, '0'),
          docDay: docDay.trim(),
          includeReason,
          reasonText: reasonText.trim() || '한전 계통 연계 지연',
          applicantOverride: ov.applicant,
          locationOverride: ov.location,
          recipientOverride: ov.recipient,
          origEndYearOverride: ov.origEndYear,
          origEndMonthOverride: ov.origEndMonth,
          excludedIds: item.excludedIds,
        });
        const outName = makeOutputName(item.file.name);

        if (useDir) {
          const fh = await useDir.getFileHandle(outName, { create: true });
          const writable = await fh.createWritable();
          await writable.write(bytes);
          await writable.close();
        } else {
          downloadBlob(outName, blob);
          if (i + 1 < valid.length) {
            await new Promise((r) => setTimeout(r, 250));
          }
        }

        const parts = [];
        if (summary.titlesUpdated) parts.push(`제목(변경) ${summary.titlesUpdated}건`);
        if (summary.frontPeriodsUpdated) parts.push(`사업기간 ${summary.frontPeriodsUpdated}건`);
        if (summary.reasonPageAdded) parts.push('사유서 추가');
        if (summary.planPeriodsUpdated) parts.push(`계획서 기간 ${summary.planPeriodsUpdated}건`);
        if (summary.datesUpdated) parts.push(`작성일 ${summary.datesUpdated}건`);
        summaries.push(`${outName}: ${parts.join(', ') || '변경 항목 없음'}`);
      }

      const where = useDir ? `['${useDir.name}' 폴더에 자동 저장 완료]` : '[기본 다운로드 폴더에 저장 완료]';
      setResultMsg(`${where}\n${summaries.join('\n')}`);
      onToast?.(
        useDir
          ? `'${useDir.name}' 폴더에 ${valid.length}건을 바로 저장했어요.`
          : `${valid.length}건의 기간연장 변경 서류를 다운로드했어요.`,
      );
    } catch (err) {
      setResultMsg(`변환 오류: ${err.message || err}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="detail hwp-panel">
      <div className="detail-head">
        <div>
          <div className="detail-title">개발행위 기간연장 변경 서류</div>
          <div className="detail-sub">한글(.hwp) 파일 올리기 → 미리보기 확인 → 자동 저장 (PC 내 처리)</div>
        </div>
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>
          {closeIcon}
        </button>
      </div>

      <div className="detail-block">
        <div className="label-bar">1. 원본 한글 파일 선택</div>
        <div
          className={`hwp-drop${dragOver ? ' on' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleFiles(e.dataTransfer.files);
          }}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".hwp"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => handleFiles(e.target.files)}
          />
          <div className="hwp-drop-title">
            {files.length > 0 ? `${files.length}개 파일 대기 중 (추가로 끌어다 놓거나 클릭)` : '한글(.hwp) 파일을 끌어다 놓거나 클릭하세요'}
          </div>
          <div className="hwp-drop-sub">여러 건을 한 번에 올리거나 하나씩 추가해 일괄 변환할 수 있어요.</div>
        </div>

        {files.length > 0 && (
          <div className="hwp-file-list">
            <div className="hwp-list-bar">
              <span>총 {files.length}개 파일</span>
              <button type="button" className="hwp-clear-btn" onClick={() => { setFiles([]); setResultMsg(''); }}>
                전체 비우기
              </button>
            </div>
            {files.map((f) => {
              const totalCand = f.info?.candidates?.length || 0;
              const activeCand = totalCand - (f.excludedIds?.length || 0);
              return (
                <div key={f.file.name} className={`hwp-file-item${f.error ? ' err' : ''}`}>
                  <div className="hwp-file-head">
                    <div className="hwp-file-name">{f.file.name}</div>
                    <button type="button" className="hwp-remove-btn" aria-label="파일 제거" onClick={() => removeFile(f.file.name)}>
                      {closeIcon}
                    </button>
                  </div>
                  {f.error ? (
                    <div className="hwp-file-err">{f.error}</div>
                  ) : (
                    <>
                      <dl className="land-table hwp-meta">
                        <div className="land-row">
                          <dt>신청인</dt>
                          <dd>
                            {f.overrides.applicant || '-'}
                            {f.info.siteCount > 1 ? ` 외 ${f.info.siteCount - 1}인 (신청서 ${f.info.siteCount}부)` : ''}
                          </dd>
                        </div>
                        <div className="land-row"><dt>위치</dt><dd>{f.overrides.location || '-'}</dd></div>
                        <div className="land-row">
                          <dt>당초 준공</dt>
                          <dd>{f.overrides.origEndYear ? `${f.overrides.origEndYear}년 ${f.overrides.origEndMonth}월` : '자동 감지 없음'}</dd>
                        </div>
                        <div className="land-row">
                          <dt>감지 항목</dt>
                          <dd>
                            {activeCand}/{totalCand}건 선택됨 (구역 {f.info.sectionCount}개)
                          </dd>
                        </div>
                      </dl>

                      {f.info.warnings?.length > 0 && (
                        <div className="hwp-warn-box">
                          {f.info.warnings.map((w, wi) => (
                            <div key={wi}>⚠ {w}</div>
                          ))}
                        </div>
                      )}

                      <button type="button" className="hwp-toggle-btn" onClick={() => toggleExpand(f.file.name)}>
                        {f.expanded ? '▲ 상세 확인 · 수정 접기' : '▼ 상세 확인 · 수정 (신청인·위치·변경항목 체크)'}
                      </button>

                      {f.expanded && (
                        <div className="hwp-detail-box">
                          <div className="hwp-mini-grid">
                            <label>
                              <span>신청인</span>
                              <input
                                type="text"
                                value={f.overrides.applicant}
                                onChange={(e) => updateOverride(f.file.name, 'applicant', e.target.value)}
                              />
                            </label>
                            <label>
                              <span>수신처</span>
                              <input
                                type="text"
                                value={f.overrides.recipient}
                                onChange={(e) => updateOverride(f.file.name, 'recipient', e.target.value)}
                              />
                            </label>
                            <label className="hwp-mini-full">
                              <span>위치(지번)</span>
                              <input
                                type="text"
                                value={f.overrides.location}
                                onChange={(e) => updateOverride(f.file.name, 'location', e.target.value)}
                              />
                            </label>
                            <label>
                              <span>당초 준공 연</span>
                              <input
                                type="text"
                                maxLength={4}
                                value={f.overrides.origEndYear}
                                onChange={(e) => updateOverride(f.file.name, 'origEndYear', e.target.value)}
                              />
                            </label>
                            <label>
                              <span>당초 준공 월</span>
                              <input
                                type="text"
                                maxLength={2}
                                value={f.overrides.origEndMonth}
                                onChange={(e) => updateOverride(f.file.name, 'origEndMonth', e.target.value)}
                              />
                            </label>
                          </div>

                          <div className="hwp-cand-title">변경될 항목 ({activeCand}/{totalCand}건)</div>
                          <div className="hwp-cand-list">
                            {f.info.candidates.map((c) => {
                              const checked = !f.excludedIds.includes(c.id);
                              return (
                                <label key={c.id} className="hwp-cand-item">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleCandidate(f.file.name, c.id)}
                                  />
                                  <span className="hwp-cand-tag">{c.label}</span>
                                  <span className="hwp-cand-text">{c.text}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="detail-block">
        <div className="label-bar">2. 저장 폴더 미리 지정 (선택)</div>
        {canPickDir ? (
          <>
            <div className="hwp-dir-row">
              <div className="hwp-dir-name">
                {saveDir ? `선택된 폴더: ${saveDir.name}` : '미지정 (브라우저 기본 다운로드 폴더)'}
              </div>
              <div className="hwp-dir-btns">
                <button type="button" className="hwp-dir-btn" onClick={onPickSaveDir}>
                  {saveDir ? '폴더 변경' : '저장 폴더 선택'}
                </button>
                {saveDir && (
                  <button type="button" className="hwp-clear-btn" onClick={onClearSaveDir}>
                    해제
                  </button>
                )}
              </div>
            </div>
            <div className="hwp-dir-hint">
              한 번만 지정해 두면 매번 저장 창이 뜨지 않고 이 폴더에 바로 저장됩니다. (권한 확인 창이 뜨면 &apos;허용&apos;을 눌러주세요)
            </div>
          </>
        ) : (
          <div className="hwp-dir-hint">
            현재 브라우저에서는 폴더 직접 지정이 지원되지 않아 기본 다운로드 폴더로 저장됩니다. (크롬·엣지 권장)
          </div>
        )}
      </div>

      <div className="detail-block">
        <div className="label-bar">3. 변경 날짜 및 사유 입력</div>

        <div className="hwp-field">
          <label className="hwp-label">변경 후 준공예정일</label>
          <div className="hwp-date-row">
            <input type="text" inputMode="numeric" maxLength={4} value={endYear} onChange={(e) => setEndYear(e.target.value)} aria-label="변경 준공 연도" />
            <span>년</span>
            <input type="text" inputMode="numeric" maxLength={2} value={endMonth} onChange={(e) => setEndMonth(e.target.value)} aria-label="변경 준공 월" />
            <span>월</span>
            <input type="text" inputMode="numeric" maxLength={2} placeholder="공란" value={endDay} onChange={(e) => setEndDay(e.target.value)} aria-label="변경 준공 일" />
            <span>일</span>
          </div>
        </div>

        <div className="hwp-field">
          <label className="hwp-label">신청일자 (문서 하단 작성일)</label>
          <div className="hwp-date-row">
            <input type="text" inputMode="numeric" maxLength={4} value={docYear} onChange={(e) => setDocYear(e.target.value)} aria-label="신청 연도" />
            <span>년</span>
            <input type="text" inputMode="numeric" maxLength={2} value={docMonth} onChange={(e) => setDocMonth(e.target.value)} aria-label="신청 월" />
            <span>월</span>
            <input type="text" inputMode="numeric" maxLength={2} placeholder="공란" value={docDay} onChange={(e) => setDocDay(e.target.value)} aria-label="신청 일" />
            <span>일</span>
          </div>
        </div>

        <div className="hwp-field">
          <label className="hwp-check">
            <input type="checkbox" checked={includeReason} onChange={(e) => setIncludeReason(e.target.checked)} />
            <span>변경 허가신청 사유서 페이지 추가</span>
          </label>
          {includeReason && (
            <input
              type="text"
              className="hwp-text-input"
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder="예: 한전 계통 연계 지연"
              aria-label="변경 사유"
            />
          )}
        </div>

        <button
          type="button"
          className="btn-primary btn-block"
          disabled={busy || files.every((f) => !f.buffer)}
          onClick={onConvert}
        >
          {busy
            ? '변환 중…'
            : saveDir
              ? `'${saveDir.name}' 폴더에 바로 저장하기`
              : '변경 서류 생성 · 다운로드'}
        </button>

        {resultMsg && <pre className="hwp-result">{resultMsg}</pre>}
      </div>
    </div>
  );
}
