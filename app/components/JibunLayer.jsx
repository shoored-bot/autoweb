'use client';
// 직접 그리는 지도(브이월드 2D·바로e맵) 위에 지번 글자를 쓰는 층 (배경 없이 글자만)

export default function JibunLayer({ labels, toScreen, size }) {
  if (!labels?.length || !size.w) return null;
  return labels.map((label, i) => {
    const [x, y] = toScreen(label.at);
    if (x < -40 || y < -20 || x > size.w + 40 || y > size.h + 20) return null;
    return <div key={i} className="jibun-label" style={{ left: x, top: y }}>{label.text}</div>;
  });
}
