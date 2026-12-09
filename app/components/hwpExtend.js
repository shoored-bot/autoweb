// 브라우저 내 순수 JavaScript HWP 5.0(OLE2) 개발행위 기간연장 변경 편집 엔진
// 외부 서버 전송 없이 클라이언트 메모리에서 직접 파싱·편집·자가검증·재조립합니다.

import { deflateRaw, inflateRaw } from 'pako';
import { REASON_TEMPLATE } from './hwpReasonTemplate.js';

const EXT_OR_INLINE = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);

/* ---------- Base64 & Raw Deflate helpers ---------- */
function fromBase64(b64) {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function rawInflate(bytes) {
  return inflateRaw(bytes);
}

async function rawDeflate(bytes) {
  return deflateRaw(bytes);
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/* ---------- UTF-16LE helpers ---------- */
function decodeUtf16Le(bytes, start = 0, len = bytes.length - start) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset + start, len);
  const chars = [];
  for (let i = 0; i + 1 < len; i += 2) {
    chars.push(String.fromCharCode(dv.getUint16(i, true)));
  }
  return chars.join('');
}

function encodeUtf16Le(str) {
  const out = new Uint8Array(str.length * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) {
    dv.setUint16(i * 2, str.charCodeAt(i), true);
  }
  return out;
}

function encodeParaText(text) {
  return encodeUtf16Le(`${text}\r`);
}

function decodeParaText(raw) {
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const n = Math.floor(raw.byteLength / 2);
  const out = [];
  let i = 0;
  while (i < n) {
    const c = dv.getUint16(i * 2, true);
    if (EXT_OR_INLINE.has(c)) {
      if (c === 11) out.push('[OBJ]');
      else if (c === 9) out.push('\t');
      i += 8;
      continue;
    }
    if (c === 10) out.push('\n');
    else if (c === 24 || c === 30 || c === 31) out.push(' ');
    else if (c !== 13 && c !== 0) out.push(String.fromCharCode(c));
    i += 1;
  }
  return out.join('');
}

function replaceTextPreservingControls(rawPayload, newVisibleText) {
  const dv = new DataView(rawPayload.buffer, rawPayload.byteOffset, rawPayload.byteLength);
  const n = Math.floor(rawPayload.byteLength / 2);
  const keptControls = [];
  let i = 0;
  // 문단 내 어느 위치에 있든 모든 개체/제어 코드([OBJ] 등 8-WCHAR)를 빠짐없이 보존
  while (i < n) {
    const c = dv.getUint16(i * 2, true);
    if (EXT_OR_INLINE.has(c)) {
      keptControls.push(rawPayload.subarray(i * 2, (i + 8) * 2));
      i += 8;
    } else {
      i += 1;
    }
  }
  const textBytes = encodeParaText(newVisibleText);
  const payload = concatBytes([...keptControls, textBytes]);
  return { payload, nchars: payload.length / 2 };
}

function stripEtcPeople(name) {
  return String(name || '')
    .replace(/\s*외\s*\d*\s*인.*$/g, '')
    .replace(/\(.*?\)/g, '')
    .trim();
}

/* ---------- Flexible Korean Pattern Helpers ---------- */
const noSpace = (s) => String(s || '').replace(/\s+/g, '');

// 제목 패턴: "개발행위 허가신청서", "개발행위허가신청서", "개발행위(변경) 허가신청서" 등
const TITLE_RE = /^개발행위\s*(\(\s*변경\s*\))?\s*허가\s*신청서$/;

// 사업기간 라벨 패턴
const PERIOD_LABEL_SET = new Set(['사업기간', '개발행위기간', '허가기간', '공사기간']);
const PLAN_PERIOD_LABEL_SET = new Set(['준공예정시기', '공사예정기간', '사업시행기간', '사업기간', '공사기간']);

// 날짜/연월 패턴 (한글 '2026년 12월 일' 및 점/하이픈 '2026. 12. 31.' / '2026-12-31')
const KR_YM_RE = /(20\d{2})(\s*년\s*)(\d{1,2})(\s*월(?:\s*\d{0,2}\s*일)?)/;
const DOT_YM_RE = /(20\d{2})(\s*[.\-/]\s*)(\d{1,2})(\s*[.\-/]?\s*\d{0,2}\s*\.?)/;

const STANDALONE_KR_DATE_RE = /^(?:작성일\s*[:：]?\s*)?(20\d{2})\s*년\s*(\d{0,2})\s*월\s*(\d{0,2})\s*일$/;
const STANDALONE_DOT_DATE_RE = /^(?:작성일\s*[:：]?\s*)?(20\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{0,2})\s*\.?$/;

function extractYearMonth(text) {
  const m1 = text.match(/(20\d{2})\s*년\s*(\d{1,2})\s*월/);
  if (m1) return { year: m1[1], month: m1[2].padStart(2, '0') };
  const m2 = text.match(/(20\d{2})\s*[.\-/]\s*(\d{1,2})(?:\s*[.\-/]|$)/);
  if (m2) return { year: m2[1], month: m2[2].padStart(2, '0') };
  return null;
}

function isStandaloneDate(trimmed) {
  return STANDALONE_KR_DATE_RE.test(trimmed) || STANDALONE_DOT_DATE_RE.test(trimmed);
}

function replaceDateInPeriodText(text, endYear, endMonth, endDay) {
  const mm = String(endMonth).padStart(2, '0');
  const dd = String(endDay || '').trim();
  // 한글 연월일 형식 우선 치환 (문장 내 마지막 연월일 = 준공일 기준)
  if (/(20\d{2})\s*년\s*\d{1,2}\s*월/.test(text)) {
    const matches = [...text.matchAll(/(20\d{2})(\s*년\s*)(\d{1,2})(\s*월\s*)(\d{0,2})(\s*일)?/g)];
    if (matches.length > 0) {
      const last = matches[matches.length - 1];
      const start = last.index;
      const end = start + last[0].length;
      const [, , ySep, , mSep, , dUnit] = last;
      const replacement = `${endYear}${ySep}${mm}${mSep}${dd}${dUnit || ''}`;
      return text.slice(0, start) + replacement + text.slice(end);
    }
  }
  // 점/하이픈 형식 (예: 2023.05.01 ~ 2026.12.31) → 마지막 날짜 치환
  const dotMatches = [...text.matchAll(/(20\d{2})(\s*[.\-/]\s*)(\d{1,2})(?:(\s*[.\-/]\s*)(\d{0,2})(\.?))?/g)];
  if (dotMatches.length > 0) {
    const last = dotMatches[dotMatches.length - 1];
    const start = last.index;
    const end = start + last[0].length;
    const [, , sep1, , sep2, origD, trailDot] = last;
    const replacement = sep2
      ? `${endYear}${sep1}${mm}${sep2}${dd || origD || ''}${trailDot || ''}`
      : `${endYear}${sep1}${mm}${trailDot || ''}`;
    return text.slice(0, start) + replacement + text.slice(end);
  }
  return text;
}

function formatDateText(year, month, day, templateStyle = 'normal') {
  const y = String(year || '').trim();
  const m = String(month || '').trim().padStart(2, '0');
  const d = String(day || '').trim();
  if (templateStyle === 'dot') return `${y}. ${m}. ${d ? `${d}.` : '  .'}`;
  if (templateStyle === 'front') return `${y}년     ${m}월   ${d ? `${d}일` : '    일'}`;
  if (templateStyle === 'period') return `${y}년  ${m}월  ${d ? `${d}일` : '   일'}`;
  if (templateStyle === 'planPeriod') return `${y}년  ${m}월  ${d ? `${d}일` : '  일'}`;
  return `${y}년   ${m}월  ${d ? `${d}일` : '   일'}`;
}

function inferRecipientFromLocation(loc) {
  const s = String(loc || '').trim();
  const m = s.match(/([가-힣]{2,6})(시|군|구)(?:\s|$)/);
  if (!m) return '김제시장 귀하';
  const [, name, kind] = m;
  if (kind === '시') return `${name}시장 귀하`;
  if (kind === '군') return `${name}군수 귀하`;
  return `${name}구청장 귀하`;
}

function stripSido(loc) {
  return String(loc || '')
    .trim()
    .replace(/^(전북특별자치도|전라북도|전북|전라남도|전남|충청북도|충북|충청남도|충남|경상북도|경북|경상남도|경남|경기도|경기|강원특별자치도|강원도|강원|제주특별자치도|제주)\s+/, '');
}

/* ---------- OLE2 (CFBF) Reader & Writer ---------- */
class SimpleOLE {
  constructor(arrayBuffer) {
    this.data = new Uint8Array(arrayBuffer);
    this.dv = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
    const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    for (let i = 0; i < 8; i++) {
      if (this.data[i] !== magic[i]) {
        throw new Error('올바른 HWP 5.0 파일이 아닙니다. (.hwpx가 아닌 .hwp 파일을 선택해 주세요.)');
      }
    }
    this.secShift = this.dv.getUint16(30, true);
    this.miniShift = this.dv.getUint16(32, true);
    this.secSize = 1 << this.secShift;
    this.miniSize = 1 << this.miniShift;
    this.dirFirstSec = this.dv.getUint32(48, true);
    this.miniCutoff = this.dv.getUint32(56, true);
    this.minifatFirstSec = this.dv.getUint32(60, true);
    this.numMinifatSecs = this.dv.getUint32(64, true);
    this.difatFirstSec = this.dv.getUint32(68, true);
    this.numDifatSecs = this.dv.getUint32(72, true);

    const difat = [];
    for (let i = 0; i < 109; i++) difat.push(this.dv.getUint32(76 + i * 4, true));
    let sec = this.difatFirstSec;
    for (let d = 0; d < this.numDifatSecs && sec < 0xfffffffa; d++) {
      const off = (sec + 1) * this.secSize;
      const count = this.secSize / 4;
      for (let i = 0; i < count - 1; i++) difat.push(this.dv.getUint32(off + i * 4, true));
      sec = this.dv.getUint32(off + (count - 1) * 4, true);
    }

    this.fat = [];
    for (const s of difat) {
      if (s >= 0xfffffffa) continue;
      const off = (s + 1) * this.secSize;
      const count = this.secSize / 4;
      for (let i = 0; i < count; i++) this.fat.push(this.dv.getUint32(off + i * 4, true));
    }

    this.dirRaw = this.readChain(this.dirFirstSec);
    this.entries = [];
    const dirDv = new DataView(this.dirRaw.buffer, this.dirRaw.byteOffset, this.dirRaw.byteLength);
    for (let i = 0; i + 128 <= this.dirRaw.length; i += 128) {
      const nameLen = dirDv.getUint16(i + 64, true);
      const objType = this.dirRaw[i + 66];
      const left = dirDv.getInt32(i + 68, true);
      const right = dirDv.getInt32(i + 72, true);
      const child = dirDv.getInt32(i + 76, true);
      const start = dirDv.getUint32(i + 116, true);
      const size = dirDv.getUint32(i + 120, true);
      const name = nameLen >= 2 ? decodeUtf16Le(this.dirRaw, i, nameLen - 2) : '';
      this.entries.push({ id: i / 128, name, type: objType, left, right, child, start, size });
    }

    const root = this.entries[0];
    this.miniStream = root.size > 0 ? this.readChain(root.start).subarray(0, root.size) : new Uint8Array(0);
    this.minifat = [];
    if (this.minifatFirstSec < 0xfffffffa && this.numMinifatSecs > 0) {
      const mfBytes = this.readChain(this.minifatFirstSec);
      const mfDv = new DataView(mfBytes.buffer, mfBytes.byteOffset, mfBytes.byteLength);
      for (let i = 0; i + 4 <= mfBytes.length; i += 4) this.minifat.push(mfDv.getUint32(i, true));
    }

    this.streams = {};
    this._walk(root.child, '');
  }

  _walk(idx, prefix) {
    if (idx < 0 || idx >= this.entries.length) return;
    const e = this.entries[idx];
    this._walk(e.left, prefix);
    const full = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.type === 2) this.streams[full] = e;
    else if (e.type === 1) this._walk(e.child, full);
    this._walk(e.right, prefix);
  }

  readChain(startSec) {
    const chunks = [];
    let sec = startSec;
    const seen = new Set();
    while (sec < 0xfffffffa && !seen.has(sec)) {
      seen.add(sec);
      const off = (sec + 1) * this.secSize;
      chunks.push(this.data.subarray(off, off + this.secSize));
      if (sec >= this.fat.length) break;
      sec = this.fat[sec];
    }
    return concatBytes(chunks);
  }

  readMiniChain(startSec) {
    const chunks = [];
    let sec = startSec;
    const seen = new Set();
    while (sec < 0xfffffffa && !seen.has(sec)) {
      seen.add(sec);
      const off = sec * this.miniSize;
      chunks.push(this.miniStream.subarray(off, off + this.miniSize));
      if (sec >= this.minifat.length) break;
      sec = this.minifat[sec];
    }
    return concatBytes(chunks);
  }

  openStream(name) {
    const e = this.streams[name];
    if (!e) return null;
    if (e.size < this.miniCutoff) return this.readMiniChain(e.start).subarray(0, e.size);
    return this.readChain(e.start).subarray(0, e.size);
  }
}

function rebuildOle(ole, modifiedStreams) {
  const secSize = ole.secSize;
  const miniSize = ole.miniSize;
  const miniCutoff = ole.miniCutoff;

  const dirRaw = new Uint8Array(ole.dirRaw);
  const dirDv = new DataView(dirRaw.buffer);
  const numEntries = dirRaw.length / 128;

  const streamData = new Map();
  for (const [path, e] of Object.entries(ole.streams)) {
    streamData.set(e.id, modifiedStreams[path] ?? ole.openStream(path));
  }

  const miniChunks = [];
  const minifat = [];
  const regularSectors = [];
  const fat = [];

  function allocRegular(bytes) {
    if (bytes.length === 0) return 0xfffffffe;
    const nSec = Math.ceil(bytes.length / secSize);
    const start = regularSectors.length;
    for (let i = 0; i < nSec; i++) {
      const sec = new Uint8Array(secSize);
      const slice = bytes.subarray(i * secSize, (i + 1) * secSize);
      sec.set(slice, 0);
      regularSectors.push(sec);
      fat.push(i + 1 < nSec ? start + i + 1 : 0xfffffffe);
    }
    return start;
  }

  function allocMini(bytes) {
    if (bytes.length === 0) return 0xfffffffe;
    const nMsec = Math.ceil(bytes.length / miniSize);
    const start = minifat.length;
    for (let i = 0; i < nMsec; i++) {
      const msec = new Uint8Array(miniSize);
      const slice = bytes.subarray(i * miniSize, (i + 1) * miniSize);
      msec.set(slice, 0);
      miniChunks.push(msec);
      minifat.push(i + 1 < nMsec ? start + i + 1 : 0xfffffffe);
    }
    return start;
  }

  for (let eid = 1; eid < numEntries; eid++) {
    if (!streamData.has(eid)) continue;
    const bytes = streamData.get(eid);
    const startSec = bytes.length < miniCutoff ? allocMini(bytes) : allocRegular(bytes);
    dirDv.setUint32(eid * 128 + 116, startSec, true);
    dirDv.setUint32(eid * 128 + 120, bytes.length, true);
  }

  const miniBuf = concatBytes(miniChunks);
  const rootMiniStart = miniBuf.length > 0 ? allocRegular(miniBuf) : 0xfffffffe;
  dirDv.setUint32(116, rootMiniStart, true);
  dirDv.setUint32(120, miniBuf.length, true);

  let minifatStart = 0xfffffffe;
  let numMinifatSecs = 0;
  if (minifat.length > 0) {
    const perSec = secSize / 4;
    while (minifat.length % perSec !== 0) minifat.push(0xffffffff);
    const mfBytes = new Uint8Array(minifat.length * 4);
    const mfDv = new DataView(mfBytes.buffer);
    for (let i = 0; i < minifat.length; i++) mfDv.setUint32(i * 4, minifat[i], true);
    minifatStart = allocRegular(mfBytes);
    numMinifatSecs = mfBytes.length / secSize;
  }

  const dirStart = allocRegular(dirRaw);

  const perSec = secSize / 4;
  const difatPerSec = perSec - 1;
  let nFatSecs = 1;
  let nDifatSecs = 0;
  while (true) {
    const neededFat = Math.ceil((regularSectors.length + nFatSecs + nDifatSecs) / perSec);
    const neededDifat = neededFat > 109 ? Math.ceil((neededFat - 109) / difatPerSec) : 0;
    if (neededFat === nFatSecs && neededDifat === nDifatSecs) break;
    nFatSecs = neededFat;
    nDifatSecs = neededDifat;
  }

  // Allocate DIFAT chain sectors first (marked DIFSECT = 0xFFFFFFFC in FAT)
  const difatSecIndices = [];
  for (let i = 0; i < nDifatSecs; i++) {
    difatSecIndices.push(fat.length);
    fat.push(0xfffffffc);
  }

  // Allocate FAT sectors (marked FATSECT = 0xFFFFFFFD in FAT)
  const fatSecIndices = [];
  for (let i = 0; i < nFatSecs; i++) {
    fatSecIndices.push(fat.length);
    fat.push(0xfffffffd);
  }
  while (fat.length % perSec !== 0) fat.push(0xffffffff);

  // Build DIFAT sector payloads and append to regularSectors in exact difatSecIndices order
  for (let d = 0; d < nDifatSecs; d++) {
    const secBytes = new Uint8Array(secSize);
    const dv = new DataView(secBytes.buffer);
    const baseIdx = 109 + d * difatPerSec;
    for (let j = 0; j < difatPerSec; j++) {
      const idx = baseIdx + j;
      dv.setUint32(j * 4, idx < fatSecIndices.length ? fatSecIndices[idx] : 0xffffffff, true);
    }
    const nextDifat = d + 1 < nDifatSecs ? difatSecIndices[d + 1] : 0xfffffffe;
    dv.setUint32(difatPerSec * 4, nextDifat, true);
    regularSectors.push(secBytes);
  }

  // Build FAT sector payloads and append to regularSectors in exact fatSecIndices order
  const fatBytes = new Uint8Array(fat.length * 4);
  const fatDv = new DataView(fatBytes.buffer);
  for (let i = 0; i < fat.length; i++) fatDv.setUint32(i * 4, fat[i], true);
  for (let i = 0; i < nFatSecs; i++) {
    regularSectors.push(fatBytes.subarray(i * secSize, (i + 1) * secSize));
  }

  const hdr = new Uint8Array(ole.data.subarray(0, 512));
  const hdrDv = new DataView(hdr.buffer);
  hdrDv.setUint32(44, nFatSecs, true);
  hdrDv.setUint32(48, dirStart, true);
  hdrDv.setUint32(60, minifatStart, true);
  hdrDv.setUint32(64, numMinifatSecs, true);
  hdrDv.setUint32(68, nDifatSecs > 0 ? difatSecIndices[0] : 0xfffffffe, true);
  hdrDv.setUint32(72, nDifatSecs, true);
  for (let i = 0; i < 109; i++) {
    hdrDv.setUint32(76 + i * 4, i < fatSecIndices.length ? fatSecIndices[i] : 0xffffffff, true);
  }

  return concatBytes([hdr, ...regularSectors]);
}

/* ---------- HWP5 Record Parser, Serializer & Self-Validator ---------- */
function parseRecords(raw) {
  const recs = [];
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let pos = 0;
  while (pos + 4 <= raw.byteLength) {
    const hdr = dv.getUint32(pos, true);
    pos += 4;
    const tagId = hdr & 0x3ff;
    const level = (hdr >>> 10) & 0x3ff;
    let size = (hdr >>> 20) & 0xfff;
    if (size === 0xfff) {
      size = dv.getUint32(pos, true);
      pos += 4;
    }
    const payload = new Uint8Array(raw.subarray(pos, pos + size));
    pos += size;
    recs.push({ tagId, level, payload });
  }
  return recs;
}

function serializeRecords(recs) {
  const chunks = [];
  for (const { tagId, level, payload } of recs) {
    const size = payload.length;
    if (size < 0xfff) {
      const h = new Uint8Array(4);
      new DataView(h.buffer).setUint32(0, (tagId & 0x3ff) | ((level & 0x3ff) << 10) | ((size & 0xfff) << 20), true);
      chunks.push(h, payload);
    } else {
      const h = new Uint8Array(8);
      const dv = new DataView(h.buffer);
      dv.setUint32(0, (tagId & 0x3ff) | ((level & 0x3ff) << 10) | (0xfff << 20), true);
      dv.setUint32(4, size, true);
      chunks.push(h, payload);
    }
  }
  return concatBytes(chunks);
}

function updateParaHeader(payload, opts = {}) {
  const b = new Uint8Array(payload);
  const dv = new DataView(b.buffer);
  const cur = dv.getUint32(0, true);
  const last = opts.lastInList !== undefined ? opts.lastInList : Boolean(cur & 0x80000000);
  const nchars = opts.nchars !== undefined ? opts.nchars : cur & 0x7fffffff;
  dv.setUint32(0, (nchars & 0x7fffffff) | (last ? 0x80000000 : 0), true);
  if (opts.paraShape !== undefined) dv.setUint16(8, opts.paraShape, true);
  if (opts.cshapes !== undefined) dv.setUint16(12, opts.cshapes, true);
  if (opts.lsegs !== undefined) dv.setUint16(16, opts.lsegs, true);
  return b;
}

function makeCharShapeRuns(runs) {
  const out = new Uint8Array(runs.length * 8);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < runs.length; i++) {
    dv.setUint32(i * 8, runs[i][0], true);
    dv.setUint32(i * 8 + 4, runs[i][1], true);
  }
  return out;
}

function getFontGroups(docInfoRecs) {
  const idmapRec = docInfoRecs.find((r) => r.tagId === 17);
  const idDv = new DataView(idmapRec.payload.buffer, idmapRec.payload.byteOffset, idmapRec.payload.byteLength);
  const counts = [];
  for (let i = 0; i < 7; i++) counts.push(idDv.getInt32(4 + i * 4, true));
  const faces = docInfoRecs.filter((r) => r.tagId === 19);
  const groups = [];
  let idx = 0;
  for (const c of counts) {
    const g = [];
    for (let k = 0; k < c; k++) {
      const p = faces[idx++].payload;
      const nlen = new DataView(p.buffer, p.byteOffset, p.byteLength).getUint16(1, true);
      g.push(decodeUtf16Le(p, 3, nlen * 2));
    }
    groups.push(g);
  }
  return groups;
}

function remapCharShapeFonts(csBytes, sGroups, tGroups, targetCsLen) {
  const b = new Uint8Array(targetCsLen);
  b.set(csBytes.subarray(0, Math.min(csBytes.length, targetCsLen)), 0);
  const dv = new DataView(b.buffer);
  for (let lang = 0; lang < 7; lang++) {
    const sid = dv.getUint16(lang * 2, true);
    const sname = (sGroups[lang] && sGroups[lang][sid]) || '';
    const tlist = tGroups[lang] || [];
    let tid = tlist.indexOf(sname);
    if (tid < 0 && sname.includes('함초롬바탕')) tid = tlist.indexOf('한컴바탕');
    if (tid < 0 && sname.includes('바탕')) tid = tlist.indexOf('바탕');
    if (tid < 0) tid = 0;
    dv.setUint16(lang * 2, tid, true);
  }
  return b;
}

function listSectionNames(ole) {
  return Object.keys(ole.streams)
    .filter((k) => /^BodyText\/Section\d+$/.test(k))
    .sort((a, b) => parseInt(a.replace(/\D/g, ''), 10) - parseInt(b.replace(/\D/g, ''), 10));
}

/* ---------- 저장 전 HWP5 구조 자가 검증 (파일 깨짐 원천 차단) ---------- */
function validateHwpState(diRecs, sections) {
  const idmapRec = diRecs.find((r) => r.tagId === 17);
  if (!idmapRec) throw new Error('DocInfo ID_MAPPINGS 누락');
  const idDv = new DataView(idmapRec.payload.buffer, idmapRec.payload.byteOffset, idmapRec.payload.byteLength);
  const bfCnt = idDv.getInt32(8 * 4, true);
  const csCnt = idDv.getInt32(9 * 4, true);
  const psCnt = idDv.getInt32(13 * 4, true);
  const actualBf = diRecs.filter((r) => r.tagId === 20).length;
  const actualCs = diRecs.filter((r) => r.tagId === 21).length;
  const actualPs = diRecs.filter((r) => r.tagId === 25).length;
  if (bfCnt !== actualBf || csCnt !== actualCs || psCnt !== actualPs) {
    throw new Error(`DocInfo 서식 개수 불일치 (BF:${bfCnt}/${actualBf}, CS:${csCnt}/${actualCs}, PS:${psCnt}/${actualPs})`);
  }

  for (const { name, recs } of sections) {
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      if (r.tagId === 77) {
        const tdv = new DataView(r.payload.buffer, r.payload.byteOffset, r.payload.byteLength);
        const rows = tdv.getUint16(4, true);
        let expectedCells = 0;
        for (let rr = 0; rr < rows && 18 + rr * 2 + 2 <= r.payload.length; rr++) {
          expectedCells += tdv.getUint16(18 + rr * 2, true);
        }
        let actualCells = 0;
        for (let j = i + 1; j < recs.length && recs[j].level >= r.level; j++) {
          if (recs[j].level === r.level && recs[j].tagId === 72) actualCells += 1;
        }
        if (expectedCells !== actualCells) {
          throw new Error(`${name} #${i}: 표 셀 개수 불일치 (기대:${expectedCells}, 실제:${actualCells})`);
        }
        continue;
      }
      if (r.tagId !== 66) continue;
      const dv = new DataView(r.payload.buffer, r.payload.byteOffset, r.payload.byteLength);
      const nchars = dv.getUint32(0, true) & 0x7fffffff;
      const cmask = dv.getUint32(4, true);
      const psId = dv.getUint16(8, true);
      const cshapes = dv.getUint16(12, true);
      if (psId >= psCnt) throw new Error(`${name} #${i}: 문단모양 ID 범위 초과 (${psId} >= ${psCnt})`);

      // 바로 뒤 자식 레코드 검증
      for (let j = i + 1; j < recs.length && recs[j].level > r.level; j++) {
        if (recs[j].level !== r.level + 1) continue;
        if (recs[j].tagId === 67) {
          if (recs[j].payload.length !== nchars * 2) {
            throw new Error(`${name} #${j}: 문단 글자 수 불일치 (${recs[j].payload.length / 2} != ${nchars})`);
          }
          // cmask에 개체(0x800) 비트가 켜져 있으면 PARA_TEXT에 반드시 0x000B([OBJ]) 제어가 존재해야 함
          if (cmask & 0x800) {
            const tdv = new DataView(recs[j].payload.buffer, recs[j].payload.byteOffset, recs[j].payload.byteLength);
            let hasObj = false;
            for (let p = 0; p < nchars; ) {
              const ch = tdv.getUint16(p * 2, true);
              if (ch === 11) {
                hasObj = true;
                break;
              }
              p += EXT_OR_INLINE.has(ch) ? 8 : 1;
            }
            if (!hasObj) throw new Error(`${name} #${j}: 개체 앵커([OBJ]) 유실 감지`);
          }
        }
        if (recs[j].tagId === 68) {
          if (recs[j].payload.length !== cshapes * 8) {
            throw new Error(`${name} #${j}: 글자모양 런 개수 불일치`);
          }
          const csDv = new DataView(recs[j].payload.buffer, recs[j].payload.byteOffset, recs[j].payload.byteLength);
          for (let k = 0; k < recs[j].payload.length; k += 8) {
            const pos = csDv.getUint32(k, true);
            const cid = csDv.getUint32(k + 4, true);
            if (pos >= nchars) throw new Error(`${name} #${j}: 글자모양 위치 범위 초과 (${pos} >= ${nchars})`);
            if (cid >= csCnt) throw new Error(`${name} #${j}: 글자모양 ID 범위 초과 (${cid} >= ${csCnt})`);
          }
        }
      }
    }
  }
}

/* ---------- 공통 스캐너 (inspectHwp & extendHwp 공용) ---------- */
function scanSections(sections) {
  let applicant = '';
  let location = '';
  let recipient = '';
  let origEndYear = '';
  let origEndMonth = '';
  let origDocYear = '';
  let origDocMonth = '';
  let hasReasonPage = false;
  let isAlreadyChange = false;
  let siteCount = 0;

  let reasonTargetSecIdx = -1;
  let reasonInsertIdx = -1;
  let lastFrontSecIdx = -1;
  let lastFrontFooterIdx = -1;
  let lastRecipientSecIdx = -1;
  let lastRecipientIdx = -1;
  let lastPeriodSecIdx = -1;
  let lastPeriodIdx = -1;

  const candidates = []; // UI 미리보기·체크용 후보 목록
  const perSecEdits = sections.map(({ name, recs }) => ({
    name,
    recs,
    frontTitleIndices: [],
    frontPeriodCellIndices: [],
    planPeriodIndices: [],
    standaloneDateIndices: [],
  }));

  let globalDateOrder = 0;

  for (let s = 0; s < sections.length; s++) {
    const { name: secName, recs } = sections[s];
    const ed = perSecEdits[s];
    // 텍스트 레코드 인덱스 목록 (앞뒤 문맥 파악용)
    const paraTexts = [];
    for (let i = 0; i < recs.length; i++) {
      if (recs[i].tagId === 67) paraTexts.push({ idx: i, raw: decodeParaText(recs[i].payload) });
    }

    // 앞쪽 사업기간 셀에 속하는 텍스트 인덱스는 계획서 기간과 중복 감지되지 않도록 기록
    const frontPeriodTextIndices = new Set();

    for (let p = 0; p < paraTexts.length; p++) {
      const { idx: i, raw } = paraTexts[p];
      const trimmed = raw.trim();
      const compact = noSpace(trimmed);
      const prevCompact = p > 0 ? noSpace(paraTexts[p - 1].raw.trim()) : '';

      // 1. 제목 (1차 및 2차 연장 모두 카운트)
      if (TITLE_RE.test(trimmed)) {
        siteCount += 1;
        if (trimmed.includes('변경')) {
          isAlreadyChange = true;
        } else {
          const cid = `title:${s}:${i}`;
          ed.frontTitleIndices.push({ idx: i, id: cid });
          candidates.push({ id: cid, kind: 'title', label: '신청서 제목', text: trimmed, secName, checked: true });
        }
      }

      if (compact.includes('변경허가신청사유서') || compact.includes('변경사유서')) {
        hasReasonPage = true;
      }

      // 2. 신청인 / 위치 / 수신처 추출
      if (!applicant && (compact.startsWith('성명(') || compact === '성명' || compact === '대표자성명')) {
        const next = paraTexts[p + 1]?.raw.trim() || '';
        if (next && !noSpace(next).includes('생년월일') && !noSpace(next).includes('법인등록')) {
          applicant = next.replace(/\s+/g, '');
        }
      }
      if (!applicant && trimmed.includes('신청인') && trimmed.includes('서명')) {
        const mApp = trimmed.match(/신청인\s+([가-힣a-zA-Z0-9\s]{2,20}?)\s*\(서명/);
        if (mApp) applicant = mApp[1].replace(/\s+/g, '');
      }
      if (!location && (compact === '위치(지번)' || compact === '사업부지위치' || compact === '사업장의위치')) {
        const next = paraTexts[p + 1]?.raw.trim() || '';
        if (next && next.length > 3) location = next;
      }
      if (!recipient && trimmed.includes('귀하') && /(시장|군수|구청장|도지사)/.test(trimmed)) {
        recipient = trimmed.replace(/\s+/g, ' ').trim();
      }
      if (trimmed.includes('귀하') && /(시장|군수|구청장|도지사)/.test(trimmed) && ed.frontTitleIndices.length + (isAlreadyChange ? 1 : 0) > 0) {
        lastRecipientSecIdx = s;
        lastRecipientIdx = i;
      }

      // 3. 앞쪽 사업기간 셀
      if (PERIOD_LABEL_SET.has(compact)) {
        for (let j = i + 1; j < Math.min(i + 10, recs.length); j++) {
          if (recs[j].tagId === 72) {
            const cellParaCnt = new DataView(recs[j].payload.buffer, recs[j].payload.byteOffset, recs[j].payload.byteLength).getUint16(0, true);
            // 셀 안의 모든 PARA_TEXT를 frontPeriodTextIndices에 등록
            let cellPreview = '';
            let seenP = 0;
            for (let k = j + 1; k < Math.min(j + 25, recs.length) && seenP <= cellParaCnt; k++) {
              if (recs[k].tagId === 66 && recs[k].level === recs[j].level) seenP += 1;
              if (recs[k].tagId === 67 && seenP <= cellParaCnt) {
                frontPeriodTextIndices.add(k);
                const t = decodeParaText(recs[k].payload).trim();
                if (!cellPreview) cellPreview = t;
                if (!origEndYear) {
                  const ym = extractYearMonth(t);
                  if (ym) {
                    origEndYear = ym.year;
                    origEndMonth = ym.month;
                  }
                }
              }
            }
            const cid = `frontPeriod:${s}:${j}`;
            ed.frontPeriodCellIndices.push({ cellIdx: j, id: cid });
            lastPeriodSecIdx = s;
            lastPeriodIdx = j;
            candidates.push({ id: cid, kind: 'frontPeriod', label: '신청서 사업기간', text: cellPreview || trimmed, secName, checked: true });
            break;
          }
        }
      }

      // 4. 앞쪽 하단 용지 표기 & (뒤쪽) 위치
      if (trimmed.includes('210mm×297mm') && (ed.frontTitleIndices.length > 0 || isAlreadyChange)) {
        lastFrontSecIdx = s;
        lastFrontFooterIdx = i;
      }
      if (reasonTargetSecIdx < 0 && compact === '(뒤쪽)') {
        for (let j = i - 1; j >= 0; j--) {
          if (recs[j].tagId === 66 && recs[j].level === 0) {
            if (j === 0 && s > 0) {
              reasonTargetSecIdx = s - 1;
              reasonInsertIdx = sections[s - 1].recs.length;
            } else if (j >= 3 && recs[j - 3].tagId === 66 && recs[j - 3].level === 0 && (recs[j - 3].payload[11] & 4)) {
              reasonTargetSecIdx = s;
              reasonInsertIdx = j - 3;
            } else {
              reasonTargetSecIdx = s;
              reasonInsertIdx = j;
            }
            break;
          }
        }
      }

      // 5. 계획서 사업기간 / 기존 사유서 변경기간 (앞쪽 사업기간 셀과 중복 제외, '당초' 및 단독 '착수시기' 제외)
      if (!frontPeriodTextIndices.has(i) && !trimmed.startsWith('당초')) {
        const isStartOnly = compact.includes('착수시기') && !compact.includes('준공') && !trimmed.includes('~');
        const hasYm = KR_YM_RE.test(trimmed) || DOT_YM_RE.test(trimmed);
        const isPlanPeriod =
          !isStartOnly &&
          hasYm &&
          !isStandaloneDate(trimmed.replace(/\[OBJ\]/g, '').trim()) &&
          (trimmed.includes('예정') ||
            compact.includes('사업기간') ||
            compact.includes('공사기간') ||
            compact.includes('준공') ||
            PLAN_PERIOD_LABEL_SET.has(prevCompact) ||
            (trimmed.includes('~') && (trimmed.includes('허가일') || trimmed.includes('착공') || trimmed.includes('변경'))));

        if (isPlanPeriod) {
          const cid = `planPeriod:${s}:${i}`;
          ed.planPeriodIndices.push({ idx: i, text: raw, id: cid });
          candidates.push({ id: cid, kind: 'planPeriod', label: '계획서·사유서 기간', text: trimmed, secName, checked: true });
        }
      }

      // 6. 단독 작성일자 (문단 앞에 도장 [OBJ]가 붙은 경우와 한글/점/하이픈 모두 지원)
      const visibleTrimmed = trimmed.replace(/\[OBJ\]/g, '').trim();
      if (!frontPeriodTextIndices.has(i) && isStandaloneDate(visibleTrimmed)) {
        if (!origDocYear) {
          const ym = extractYearMonth(visibleTrimmed);
          if (ym) {
            origDocYear = ym.year;
            origDocMonth = ym.month;
          }
        }
        const cid = `date:${s}:${i}`;
        const isDot = STANDALONE_DOT_DATE_RE.test(visibleTrimmed) && !STANDALONE_KR_DATE_RE.test(visibleTrimmed);
        ed.standaloneDateIndices.push({ idx: i, text: raw, visibleTrimmed, order: globalDateOrder++, isDot, id: cid });
        candidates.push({ id: cid, kind: 'date', label: '작성일자', text: visibleTrimmed, secName, checked: true });
      }
    }
  }

  // 다단계 폴백 사유서 삽입 위치 결정: (뒤쪽) -> 210mm×297mm -> 마지막 귀하 표 뒤 -> 마지막 사업기간 표 뒤 -> Section0 끝
  const findNextL0After = (secIdx, recIdx) => {
    const recs = sections[secIdx].recs;
    for (let j = recIdx + 1; j < recs.length; j++) {
      if (recs[j].tagId === 66 && recs[j].level === 0) return j;
    }
    return recs.length;
  };

  if (reasonTargetSecIdx < 0 && lastFrontSecIdx >= 0 && lastFrontFooterIdx >= 0) {
    reasonTargetSecIdx = lastFrontSecIdx;
    reasonInsertIdx = findNextL0After(lastFrontSecIdx, lastFrontFooterIdx);
  } else if (reasonTargetSecIdx < 0 && lastRecipientSecIdx >= 0 && lastRecipientIdx >= 0) {
    reasonTargetSecIdx = lastRecipientSecIdx;
    reasonInsertIdx = findNextL0After(lastRecipientSecIdx, lastRecipientIdx);
  } else if (reasonTargetSecIdx < 0 && lastPeriodSecIdx >= 0 && lastPeriodIdx >= 0) {
    reasonTargetSecIdx = lastPeriodSecIdx;
    reasonInsertIdx = findNextL0After(lastPeriodSecIdx, lastPeriodIdx);
  } else if (reasonTargetSecIdx < 0 && sections.length > 0) {
    reasonTargetSecIdx = 0;
    reasonInsertIdx = sections[0].recs.length;
  }

  // 누락 의심 경고 생성
  const warnings = [];
  if (siteCount === 0) warnings.push('표준 신청서 제목을 찾지 못했습니다. (다른 양식일 수 있음)');
  if (!candidates.some((c) => c.kind === 'frontPeriod')) warnings.push('신청서 사업기간 칸을 찾지 못했습니다.');
  if (!candidates.some((c) => c.kind === 'date')) warnings.push('작성일자가 감지되지 않았습니다.');
  if (!applicant) warnings.push('신청인 성명을 자동 추출하지 못했습니다. 아래에서 직접 입력해 주세요.');
  if (!location) warnings.push('위치(지번)를 자동 추출하지 못했습니다. 아래에서 직접 입력해 주세요.');
  if (hasReasonPage) warnings.push('이미 변경 사유서가 포함된 문서입니다. (사유서 중복 추가 생략, 기존 날짜·기간만 갱신)');

  return {
    info: {
      applicant,
      siteCount: Math.max(siteCount, 1),
      location,
      recipient: recipient || inferRecipientFromLocation(location),
      origEndYear,
      origEndMonth,
      origDocYear,
      origDocMonth,
      hasReasonPage,
      isAlreadyChange,
      sectionCount: sections.length,
      candidates,
      warnings,
    },
    perSecEdits,
    reasonTargetSecIdx,
    reasonInsertIdx,
  };
}

/* ---------- Public API: Inspect HWP ---------- */
export async function inspectHwp(arrayBuffer) {
  const ole = new SimpleOLE(arrayBuffer);
  const fh = ole.openStream('FileHeader');
  if (!fh) throw new Error('FileHeader 스트림이 없습니다.');
  const flags = new DataView(fh.buffer, fh.byteOffset, fh.byteLength).getUint32(36, true);
  const compressed = Boolean(flags & 1);
  const encrypted = Boolean(flags & 2);
  if (encrypted) throw new Error('암호화된 HWP 파일은 편집할 수 없습니다.');

  const sectionNames = listSectionNames(ole);
  if (sectionNames.length === 0) throw new Error('BodyText/Section0 스트림이 없습니다.');

  const sections = [];
  for (const secName of sectionNames) {
    const raw = ole.openStream(secName);
    const bytes = compressed ? await rawInflate(raw) : raw;
    sections.push({ name: secName, recs: parseRecords(bytes) });
  }
  return scanSections(sections).info;
}

/* ---------- Public API: Extend HWP ---------- */
export async function extendHwp(arrayBuffer, options) {
  const {
    endYear,
    endMonth,
    endDay = '',
    docYear,
    docMonth,
    docDay = '',
    includeReason = true,
    reasonText = '한전 계통 연계 지연',
    locationOverride = '',
    applicantOverride = '',
    recipientOverride = '',
    origEndYearOverride = '',
    origEndMonthOverride = '',
    excludedIds = [],
  } = options;

  const excluded = new Set(excludedIds || []);

  const ole = new SimpleOLE(arrayBuffer);
  const fh = ole.openStream('FileHeader');
  const flags = new DataView(fh.buffer, fh.byteOffset, fh.byteLength).getUint32(36, true);
  const compressed = Boolean(flags & 1);
  if (flags & 2) throw new Error('암호화된 HWP 파일은 편집할 수 없습니다.');

  const diRaw = ole.openStream('DocInfo');
  const diBytes = compressed ? await rawInflate(diRaw) : diRaw;
  const diRecs = parseRecords(diBytes);

  const sectionNames = listSectionNames(ole);
  const sections = [];
  for (const secName of sectionNames) {
    const raw = ole.openStream(secName);
    const bytes = compressed ? await rawInflate(raw) : raw;
    sections.push({ name: secName, recs: parseRecords(bytes) });
  }

  const { info, perSecEdits, reasonTargetSecIdx, reasonInsertIdx } = scanSections(sections);

  const applicant = (applicantOverride || info.applicant || '신청인').trim();
  const location = (locationOverride || info.location || '').trim();
  const recipient = (recipientOverride || info.recipient || '김제시장 귀하').trim();
  const origEndYear = (origEndYearOverride || info.origEndYear || '2026').trim();
  const origEndMonth = (origEndMonthOverride || info.origEndMonth || '12').trim().padStart(2, '0');

  const idmapRec = diRecs.find((r) => r.tagId === 17);
  const idDv = new DataView(idmapRec.payload.buffer, idmapRec.payload.byteOffset, idmapRec.payload.byteLength);
  const maxTabDef = idDv.getInt32(10 * 4, true);

  const tFonts = getFontGroups(diRecs);
  const tBf = diRecs.filter((r) => r.tagId === 20).map((r) => r.payload);
  const tCs = diRecs.filter((r) => r.tagId === 21).map((r) => r.payload);
  const tPs = diRecs.filter((r) => r.tagId === 25).map((r) => r.payload);
  const targetCsLen = tCs.length > 0 ? tCs[0].length : 74;
  const targetPsLen = tPs.length > 0 ? tPs[0].length : 54;

  const newBf = [];
  const newCs = [];
  const newPs = [];

  const addBf = (payload) => {
    const id = tBf.length + newBf.length + 1; // 1-based
    newBf.push(payload);
    return id;
  };
  const addCs = (payload) => {
    const id = tCs.length + newCs.length;
    newCs.push(payload);
    return id;
  };
  const addPs = (payload) => {
    const id = tPs.length + newPs.length;
    newPs.push(payload);
    return id;
  };

  const redCsCache = new Map();
  function cloneRedCs(csIdx) {
    if (redCsCache.has(csIdx)) return redCsCache.get(csIdx);
    const base = tCs[csIdx] || tCs[0];
    const b = new Uint8Array(base);
    new DataView(b.buffer).setUint32(52, 0x000000ff, true); // RED in COLORREF
    const newId = addCs(b);
    redCsCache.set(csIdx, newId);
    return newId;
  }

  function replaceSimpleTextIn(recs, paraTextIdx, newTxt, newRuns = null) {
    const hdrIdx = paraTextIdx - 1;
    if (recs[hdrIdx]?.tagId !== 66 || recs[paraTextIdx]?.tagId !== 67) return;
    const { payload, nchars } = replaceTextPreservingControls(recs[paraTextIdx].payload, newTxt);
    recs[paraTextIdx].payload = payload;
    const csIdx = paraTextIdx + 1;
    if (newRuns) {
      if (recs[csIdx]?.tagId === 68) {
        recs[csIdx].payload = makeCharShapeRuns(newRuns);
        recs[hdrIdx].payload = updateParaHeader(recs[hdrIdx].payload, {
          nchars,
          cshapes: newRuns.length,
        });
      }
    } else {
      // 기존 글자모양 런 중 새 길이를 벗어나는 위치가 있으면 첫 글자모양 단일 런으로 안전 정규화
      if (recs[csIdx]?.tagId === 68) {
        const csDv = new DataView(recs[csIdx].payload.buffer, recs[csIdx].payload.byteOffset, recs[csIdx].payload.byteLength);
        let needsNormalize = false;
        for (let k = 0; k < recs[csIdx].payload.length; k += 8) {
          if (csDv.getUint32(k, true) >= nchars) {
            needsNormalize = true;
            break;
          }
        }
        if (needsNormalize) {
          const firstCsId = csDv.getUint32(4, true);
          recs[csIdx].payload = makeCharShapeRuns([[0, firstCsId]]);
          recs[hdrIdx].payload = updateParaHeader(recs[hdrIdx].payload, { nchars, cshapes: 1 });
          return;
        }
      }
      recs[hdrIdx].payload = updateParaHeader(recs[hdrIdx].payload, { nchars });
    }
  }

  const summary = {
    titlesUpdated: 0,
    frontPeriodsUpdated: 0,
    reasonPageAdded: false,
    planPeriodsUpdated: 0,
    datesUpdated: 0,
  };

  // 1. In-place text replacements across ALL sections
  for (const ed of perSecEdits) {
    const { recs } = ed;
    for (const { idx: titleIdx, id } of ed.frontTitleIndices) {
      if (excluded.has(id)) continue;
      const csRec = recs[titleIdx + 1];
      const baseCsId = csRec?.tagId === 68
        ? new DataView(csRec.payload.buffer, csRec.payload.byteOffset, csRec.payload.byteLength).getUint32(4, true)
        : 0;
      const redTitleCs = cloneRedCs(baseCsId);
      replaceSimpleTextIn(recs, titleIdx, '개발행위(변경) 허가신청서', [
        [0, baseCsId],
        [5, redTitleCs],
        [7, baseCsId],
      ]);
      summary.titlesUpdated += 1;
    }

    for (const { idx, text, id } of ed.planPeriodIndices) {
      if (excluded.has(id)) continue;
      const updated = replaceDateInPeriodText(text, endYear, endMonth, endDay);
      if (updated !== text) {
        replaceSimpleTextIn(recs, idx, updated);
        summary.planPeriodsUpdated += 1;
      }
    }

    for (const { idx, text, visibleTrimmed, order, isDot, id } of ed.standaloneDateIndices) {
      if (excluded.has(id)) continue;
      const plain = text.replace(/\[OBJ\]/g, '');
      const leadingSpaces = plain.match(/^\s*/)?.[0] || '';
      const prefix = visibleTrimmed.match(/^(작성일\s*[:：]?\s*)/)?.[1] || '';
      const style = isDot ? 'dot' : order < Math.max(1, info.siteCount) ? 'front' : 'normal';
      const newDate = leadingSpaces + prefix + formatDateText(docYear, docMonth, docDay, style);
      replaceSimpleTextIn(recs, idx, newDate);
      summary.datesUpdated += 1;
    }
  }

  // 2. Structural edit A: Insert 변경 허가신청 사유서
  if (includeReason && !info.hasReasonPage && reasonTargetSecIdx >= 0 && reasonInsertIdx > 0) {
    // 1번 테두리도 원본 파일과 공유하지 않고 사유서 전용 '선 없음' 테두리로 항상 새로 매핑
    const bfMap = { 0: 0 };
    const mapBf = (sBfId) => {
      if (bfMap[sBfId] !== undefined) return bfMap[sBfId];
      const b64 = REASON_TEMPLATE.borderFills[String(sBfId)];
      if (!b64) return 1;
      const newId = addBf(fromBase64(b64));
      bfMap[sBfId] = newId;
      return newId;
    };

    const csMap = {};
    const mapCs = (sCsId) => {
      if (csMap[sCsId] !== undefined) return csMap[sCsId];
      const b64 = REASON_TEMPLATE.charShapes[String(sCsId)];
      if (!b64) return 0;
      const remapped = remapCharShapeFonts(fromBase64(b64), REASON_TEMPLATE.fonts, tFonts, targetCsLen);
      if (targetCsLen >= 70) {
        const dv = new DataView(remapped.buffer);
        const oldBf = dv.getUint16(68, true);
        if (oldBf >= 1) dv.setUint16(68, mapBf(oldBf), true);
      }
      const newId = addCs(remapped);
      csMap[sCsId] = newId;
      return newId;
    };

    const psMap = {};
    const mapPs = (sPsId) => {
      if (psMap[sPsId] !== undefined) return psMap[sPsId];
      const b64 = REASON_TEMPLATE.paraShapes[String(sPsId)];
      if (!b64) return 0;
      const rawPs = fromBase64(b64);
      const psBytes = new Uint8Array(targetPsLen);
      psBytes.set(rawPs.subarray(0, Math.min(rawPs.length, targetPsLen)), 0);
      const dv = new DataView(psBytes.buffer);
      // Normalize tabDefId & headingId so they never exceed target DocInfo bounds
      if (dv.getUint16(28, true) >= maxTabDef) dv.setUint16(28, 0, true);
      dv.setUint16(30, 0, true);
      const oldBf = dv.getUint16(32, true);
      if (oldBf >= 1) dv.setUint16(32, mapBf(oldBf), true);
      const newId = addPs(psBytes);
      psMap[sPsId] = newId;
      return newId;
    };

    const reasonRecs = REASON_TEMPLATE.records.map(([tagId, level, b64]) => ({
      tagId,
      level,
      payload: fromBase64(b64),
    }));

    for (const rec of reasonRecs) {
      if (rec.tagId === 66) {
        const oldPs = new DataView(rec.payload.buffer, rec.payload.byteOffset, rec.payload.byteLength).getUint16(8, true);
        rec.payload = updateParaHeader(rec.payload, { paraShape: mapPs(oldPs) });
      } else if (rec.tagId === 68) {
        const dv = new DataView(rec.payload.buffer, rec.payload.byteOffset, rec.payload.byteLength);
        const runs = [];
        for (let j = 0; j < rec.payload.length; j += 8) {
          runs.push([dv.getUint32(j, true), mapCs(dv.getUint32(j + 4, true))]);
        }
        rec.payload = makeCharShapeRuns(runs);
      } else if (rec.tagId === 77) {
        const b = new Uint8Array(rec.payload);
        const dv = new DataView(b.buffer);
        const rows = dv.getUint16(4, true);
        const bfOff = 18 + rows * 2;
        if (bfOff + 2 <= b.length) {
          const oldBf = dv.getUint16(bfOff, true);
          if (oldBf >= 1) dv.setUint16(bfOff, mapBf(oldBf), true);
        }
        rec.payload = b;
      } else if (rec.tagId === 72 && rec.payload.length === 47) {
        const b = new Uint8Array(rec.payload);
        const dv = new DataView(b.buffer);
        const oldBf = dv.getUint16(32, true);
        if (oldBf >= 1) dv.setUint16(32, mapBf(oldBf), true);
        rec.payload = b;
      }
    }

    const { idx } = REASON_TEMPLATE;
    const bodyCs = csMap[REASON_TEMPLATE.bodyCharShape];

    const shortLoc = stripSido(location) || '사업부지';
    const bodyTxt = `${shortLoc}에 태양광발전시설 설치 사업을 위한 부지조성으로 허가를 득하였으나, 금번 ${reasonText}으로 사업기간 변경 허가를 신청하오니, 허가하여 주시기 바랍니다.`;
    reasonRecs[idx.bodyText - 1].payload = updateParaHeader(reasonRecs[idx.bodyText - 1].payload, {
      nchars: bodyTxt.length + 1,
      cshapes: 1,
      lsegs: 1,
    });
    reasonRecs[idx.bodyText].payload = encodeParaText(bodyTxt);
    reasonRecs[idx.bodyText + 1].payload = makeCharShapeRuns([[0, bodyCs]]);
    reasonRecs[idx.bodyText + 2].payload = reasonRecs[idx.bodyText + 2].payload.subarray(0, 36);

    const origPeriodTxt = `당초 착공    허가일로부터~ ,     준공    ${origEndYear}년  ${origEndMonth}월     일`;
    reasonRecs[idx.origPeriod - 1].payload = updateParaHeader(reasonRecs[idx.origPeriod - 1].payload, { nchars: origPeriodTxt.length + 1 });
    reasonRecs[idx.origPeriod].payload = encodeParaText(origPeriodTxt);

    const newPeriodTxt = `변경 착공    허가일로부터~ ,     준공    ${formatDateText(endYear, endMonth, endDay, 'period')}`;
    reasonRecs[idx.newPeriod - 1].payload = updateParaHeader(reasonRecs[idx.newPeriod - 1].payload, { nchars: newPeriodTxt.length + 1 });
    reasonRecs[idx.newPeriod].payload = encodeParaText(newPeriodTxt);

    const rDate = formatDateText(docYear, docMonth, docDay, 'normal');
    reasonRecs[idx.date - 1].payload = updateParaHeader(reasonRecs[idx.date - 1].payload, { nchars: rDate.length + 1 });
    reasonRecs[idx.date].payload = encodeParaText(rDate);

    // 도장 안에는 '외 00인' 없이 대표자 이름만 표기
    const cleanName = stripEtcPeople(applicant) || applicant;
    reasonRecs[idx.stampName - 1].payload = updateParaHeader(reasonRecs[idx.stampName - 1].payload, { nchars: cleanName.length + 1 });
    reasonRecs[idx.stampName].payload = encodeParaText(cleanName);

    // 신청인 줄은 '외 N인' 표기 유지 (이미 '외 N인'이 포함되어 있으면 중복 추가 방지)
    const hasEtc = /외\s*\d+\s*인/.test(applicant);
    const applicantLabel = hasEtc ? applicant : info.siteCount > 1 ? `${cleanName} 외 ${info.siteCount - 1}인` : cleanName;
    const appLine = `신 청 인 :  ${applicantLabel}  (인) `;
    reasonRecs[idx.applicant - 1].payload = updateParaHeader(reasonRecs[idx.applicant - 1].payload, {
      nchars: appLine.length + 1,
      cshapes: 1,
    });
    reasonRecs[idx.applicant].payload = encodeParaText(appLine);
    reasonRecs[idx.applicant + 1].payload = makeCharShapeRuns([[0, bodyCs]]);

    const recSplit = recipient.lastIndexOf('귀하');
    const [rCs1, rCs2] = REASON_TEMPLATE.recipientCharShapes.map((c) => csMap[c]);
    const recRuns = recSplit > 0 ? [[0, rCs1], [recSplit, rCs2]] : [[0, rCs1]];
    reasonRecs[idx.recipient - 1].payload = updateParaHeader(reasonRecs[idx.recipient - 1].payload, {
      nchars: recipient.length + 1,
      cshapes: recRuns.length,
    });
    reasonRecs[idx.recipient].payload = encodeParaText(recipient);
    reasonRecs[idx.recipient + 1].payload = makeCharShapeRuns(recRuns);

    const targetRecs = sections[reasonTargetSecIdx].recs;
    if (reasonInsertIdx >= targetRecs.length) {
      for (let k = targetRecs.length - 1; k >= 0; k--) {
        if (targetRecs[k].tagId === 66 && targetRecs[k].level === 0) {
          targetRecs[k].payload = updateParaHeader(targetRecs[k].payload, { lastInList: false });
          break;
        }
      }
      for (let k = reasonRecs.length - 1; k >= 0; k--) {
        if (reasonRecs[k].tagId === 66 && reasonRecs[k].level === 0) {
          reasonRecs[k].payload = updateParaHeader(reasonRecs[k].payload, { lastInList: true });
          break;
        }
      }
      targetRecs.push(...reasonRecs);
    } else {
      if (targetRecs[reasonInsertIdx]?.tagId === 66) {
        const nextHdr = new Uint8Array(targetRecs[reasonInsertIdx].payload);
        nextHdr[11] = nextHdr[11] | 0x04;
        targetRecs[reasonInsertIdx].payload = nextHdr;
      }
      targetRecs.splice(reasonInsertIdx, 0, ...reasonRecs);
    }
    summary.reasonPageAdded = true;
  }

  // 3. Structural edit B: ALL front page 사업기간 cells across all sections (reverse order)
  const p2Txt = `변경 착공    허가일로부터~ ,     준공    ${formatDateText(endYear, endMonth, endDay, 'period')}`;
  for (const ed of perSecEdits) {
    const { recs, frontPeriodCellIndices } = ed;
    for (let c = frontPeriodCellIndices.length - 1; c >= 0; c--) {
      const { cellIdx, id } = frontPeriodCellIndices[c];
      if (excluded.has(id)) continue;
      const lhBytes = new Uint8Array(recs[cellIdx].payload);
      const lhDv = new DataView(lhBytes.buffer);
      const curParaCnt = lhDv.getUint16(0, true);

      let cellOrigY = origEndYear;
      let cellOrigM = origEndMonth;
      if (recs[cellIdx + 2]?.tagId === 67) {
        const ym = extractYearMonth(decodeParaText(recs[cellIdx + 2].payload));
        if (ym) {
          cellOrigY = ym.year;
          cellOrigM = ym.month;
        }
      }
      const p1Txt = `당초 착공    허가일로부터~ ,     준공    ${cellOrigY}년  ${cellOrigM}월     일`;

      if (curParaCnt === 1 && recs[cellIdx + 1]?.tagId === 66) {
        const hdrRec = recs[cellIdx + 1];
        const csRec = recs[cellIdx + 3];
        const lsegRec = recs[cellIdx + 4];
        const origCsId = csRec?.tagId === 68
          ? new DataView(csRec.payload.buffer, csRec.payload.byteOffset, csRec.payload.byteLength).getUint32(4, true)
          : 0;
        const redPeriodCs = cloneRedCs(origCsId);

        lhDv.setUint16(0, 2, true);
        recs[cellIdx].payload = lhBytes;

        const para1 = [
          { tagId: 66, level: hdrRec.level, payload: updateParaHeader(hdrRec.payload, { nchars: p1Txt.length + 1, lastInList: false, cshapes: 1, lsegs: 1 }) },
          { tagId: 67, level: hdrRec.level + 1, payload: encodeParaText(p1Txt) },
          { tagId: 68, level: hdrRec.level + 1, payload: makeCharShapeRuns([[0, redPeriodCs]]) },
          { tagId: 69, level: hdrRec.level + 1, payload: new Uint8Array(lsegRec.payload.subarray(0, 36)) },
        ];
        const para2 = [
          { tagId: 66, level: hdrRec.level, payload: updateParaHeader(hdrRec.payload, { nchars: p2Txt.length + 1, lastInList: true, cshapes: 1, lsegs: 1 }) },
          { tagId: 67, level: hdrRec.level + 1, payload: encodeParaText(p2Txt) },
          { tagId: 68, level: hdrRec.level + 1, payload: makeCharShapeRuns([[0, origCsId]]) },
          { tagId: 69, level: hdrRec.level + 1, payload: new Uint8Array(lsegRec.payload.subarray(0, 36)) },
        ];
        recs.splice(cellIdx + 1, 4, ...para1, ...para2);
        summary.frontPeriodsUpdated += 1;
      } else if (curParaCnt >= 2) {
        // 2차 연장: 기존 2번째 줄(변경)을 새 준공일로 갱신
        let seenParas = 0;
        for (let j = cellIdx + 1; j < Math.min(cellIdx + 25, recs.length); j++) {
          if (recs[j].tagId === 66 && recs[j].level === recs[cellIdx].level) seenParas += 1;
          if (seenParas === 2 && recs[j].tagId === 67) {
            replaceSimpleTextIn(recs, j, p2Txt);
            summary.frontPeriodsUpdated += 1;
            break;
          }
        }
      }
    }
  }

  // 4. Append new DocInfo entries & update ID_MAPPINGS
  function insertAfterLastTag(tagId, level, payloads) {
    if (!payloads.length) return;
    let lastIdx = -1;
    for (let i = 0; i < diRecs.length; i++) {
      if (diRecs[i].tagId === tagId) lastIdx = i;
    }
    if (lastIdx >= 0) {
      diRecs.splice(lastIdx + 1, 0, ...payloads.map((payload) => ({ tagId, level, payload })));
    }
  }

  insertAfterLastTag(20, 1, newBf);
  insertAfterLastTag(21, 1, newCs);
  insertAfterLastTag(25, 1, newPs);

  if (idmapRec) {
    const b = new Uint8Array(idmapRec.payload);
    const dv = new DataView(b.buffer);
    dv.setInt32(8 * 4, dv.getInt32(8 * 4, true) + newBf.length, true);
    dv.setInt32(9 * 4, dv.getInt32(9 * 4, true) + newCs.length, true);
    dv.setInt32(13 * 4, dv.getInt32(13 * 4, true) + newPs.length, true);
    idmapRec.payload = b;
  }

  // 5. 저장 직전 자동 무결성 자가 검증 (문제가 있으면 깨진 파일을 저장하지 않고 즉시 알림)
  validateHwpState(diRecs, sections);

  const outDiRaw = serializeRecords(diRecs);
  const modifiedStreams = {
    DocInfo: compressed ? await rawDeflate(outDiRaw) : outDiRaw,
  };
  for (const { name, recs } of sections) {
    const outSecRaw = serializeRecords(recs);
    modifiedStreams[name] = compressed ? await rawDeflate(outSecRaw) : outSecRaw;
  }

  const prvRaw = ole.openStream('PrvText');
  if (prvRaw) {
    let prv = decodeUtf16Le(prvRaw);
    prv = prv.replace(/개발행위\s*허가\s*신청서/g, '개발행위(변경) 허가신청서');
    modifiedStreams.PrvText = encodeUtf16Le(prv);
  }

  const outBytes = rebuildOle(ole, modifiedStreams);
  const blob = typeof Blob !== 'undefined' ? new Blob([outBytes], { type: 'application/x-hwp' }) : null;
  return { bytes: outBytes, blob, info, summary };
}
