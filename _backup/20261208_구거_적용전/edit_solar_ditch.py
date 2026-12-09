# SolarPanel.jsx 에 '필지 주변 구거·수로' 칸을 넣는 일회용 편집 스크립트
import re
import sys

p = sys.argv[1]
s = open(p, encoding='utf-8').read()


def rep(old, new):
    global s
    assert s.count(old) == 1, (old[:70], s.count(old))
    s = s.replace(old, new)


m = re.search(r"import \{([^}]*)\} from './geo';", s)
names = [n.strip() for n in m.group(1).split(',') if n.strip()]
if 'landOwnerKinds' not in names:
    names.append('landOwnerKinds')
s = s.replace(m.group(0), "import { " + ", ".join(names) + " } from './geo';")

rep("""function placeOf(addr) {""", """// 구거 소유 구분 → 어떤 수로일지 단서 (브이월드는 소유자 이름을 가려서 구분만 본다)
function ditchHint(kinds) {
  if (!kinds) return '소유 구분을 불러오지 못했어요';
  const k = kinds.join(', ');
  if (!k) return '소유 정보 없음';
  if (/법인/.test(k)) return `${k} → 한국농어촌공사 소유일 가능성 높음 (공사 관리 용·배수로, 관할 지사 확인)`;
  if (/국유/.test(k)) return `${k} → 농식품부(농업기반시설) 또는 일반 구거 (토지대장 소유자로 확인 필요)`;
  if (/(시|군|구|도)유/.test(k)) return `${k} → 시·군 관리 수로일 가능성 (배수로·소규모 용수로)`;
  if (/개인/.test(k)) return `${k} → 사유 구거`;
  return k;
}

function placeOf(addr) {""")

rep("""  const [agri, setAgri] = useState(null); // 주변 농업기반시설: { loading } | { data } | { error } (2026-12-08)""",
    """  const [agri, setAgri] = useState(null); // 주변 농업기반시설: { loading } | { data } | { error } (2026-12-08)
  const [ditchOwners, setDitchOwners] = useState(null); // 구거 PNU → 소유 구분 목록 (null=조회 중)""")

rep("""    setAgri(null);
    let r;""", """    setAgri(null);
    setDitchOwners(null);
    let r;""")

rep("""      } else {
        setAgri({ error: '주소에서 읍·면·동을 찾지 못해 농업기반시설을 조회하지 못했어요.' });
      }""", """      } else {
        setAgri({ error: '주소에서 읍·면·동을 찾지 못해 농업기반시설을 조회하지 못했어요.' });
      }
      // 50m 안 구거마다 소유 구분 (최대 15곳, 3곳씩 동시에)
      const ditches = r.ditches.slice(0, 15);
      const owners = {};
      let next = 0;
      const worker = async () => {
        while (next < ditches.length) {
          const d = ditches[next];
          next += 1;
          owners[d.pnu] = await landOwnerKinds(d.pnu, apiKey).catch(() => null);
        }
      };
      Promise.all(Array.from({ length: 3 }, worker)).then(() => setDitchOwners({ ...owners }));""")

a = s.index("""          <div className="detail-block">
            <h3 className="detail-label">주변 농업기반시설 (농어촌공사 RAWRIS""")
b = s.index("</div>", s.index("수로 하나하나의 용수·배수 구분은 공개 자료가 없어 관리 지사 확인이 필요해요.</p>", a)) + len("</div>")
new_block = """          <div className="detail-block">
            <h3 className="detail-label">필지 주변 구거·수로 (부지 경계에서 {result.ditchLimit}m 안)</h3>
            {result.ditchesFailed && <p className="detail-desc">주변 필지를 불러오지 못해 구거를 찾지 못했어요.</p>}
            {!result.ditchesFailed && (result.ditches.length ? (
              <Rows
                rows={result.ditches.slice(0, 15).map((d) => [
                  `${d.jibun} · ${d.distance === 0 ? '맞닿음' : m(d.distance)}`,
                  ditchOwners ? ditchHint(ditchOwners[d.pnu]) : '소유 구분 확인 중…',
                ])}
              />
            ) : <p className="detail-desc">{result.ditchLimit}m 안에 지목이 구거인 땅이 없어요.</p>)}
            {(() => {
              const list = agri?.data?.facilities || [];
              const sameRi = list.filter((f) => f.sameRi);
              const counts = {};
              for (const f of list) if (f.managerType === '공사' && f.manager) counts[f.manager] = (counts[f.manager] || 0) + 1;
              const office = Object.keys(counts).sort((x, y) => counts[y] - counts[x])[0];
              return (
                <>
                  {agri?.loading && <p className="detail-desc" role="status">관할 농어촌공사 지사를 찾는 중…</p>}
                  {agri?.error && <p className="detail-desc">{agri.error}</p>}
                  {agri?.data && (
                    <p className="detail-desc">
                      {office ? `관할 농어촌공사: ${office}` : `${agri.data.place.emd}에는 농어촌공사 관리 수리시설이 없어요(시·군 관리 지역일 수 있음)`}
                      {sameRi.length ? ` · 같은 리 수리시설: ${sameRi.map((f) => `${f.name} ${f.kind}(${f.managerType})`).join(', ')}` : ''}
                    </p>
                  )}
                  {list.length > 0 && (
                    <details>
                      <summary className="detail-desc">{agri.data.place.emd} 전체 농업기반시설 {list.length}곳 보기 (농어촌공사 RAWRIS)</summary>
                      <Rows
                        rows={list.slice(0, 30).map((f) => [
                          `${f.kind}${f.sameRi ? ' · 같은 리' : ''}`,
                          `${f.name}${f.role ? `(${f.role})` : ''} · ${f.managerType === '공사' ? `농어촌공사 ${f.manager}` : `${f.managerType || '관리'} ${f.manager}`}${f.phone ? ` ☎ ${f.phone}` : ''} · ${f.address.replace(`${agri.data.place.sido} ${agri.data.place.sigungu} `, '')}`,
                        ])}
                      />
                    </details>
                  )}
                </>
              );
            })()}
            <p className="detail-desc">구거는 수로가 놓인 땅(지목 '구')이에요. 소유 이름은 공개 자료에서 가려져 있어 소유 구분으로 짐작한 것이니, 정확한 용수로·배수로 여부와 관리 주체는 관할 지사(또는 시·군)에 그 구거 지번으로 확인하세요. 지도에는 파란색으로 표시돼요.</p>
          </div>"""
s = s[:a] + new_block + s[b:]

rep("""<span style={{ color: SETBACK_COLORS.buildingLimit }}>┅ 주택 반경</span>""",
    """<span style={{ color: SETBACK_COLORS.buildingLimit }}>┅ 주택 반경</span> · <span style={{ color: SETBACK_COLORS.ditch }}>■ 구거({result.ditchLimit}m 안)</span>""")

open(p, 'w', encoding='utf-8').write(s)
print('ok')
