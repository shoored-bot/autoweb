'use client';
// 주소 끝에 ?debug=1 을 붙이면 화면 끊김(초당 그림 수, 오래 걸린 작업, 누른 뒤 반응 시간)을 보여주는 진단 표시

import { useEffect, useState } from 'react';

export default function PerfBadge() {
  const [on, setOn] = useState(false);
  const [stat, setStat] = useState({ fps: 0, longCount: 0, longMax: 0, tapMax: 0, tapLast: 0 });

  useEffect(() => {
    setOn(new URLSearchParams(window.location.search).has('debug'));
  }, []);

  useEffect(() => {
    if (!on) return undefined;
    let frames = 0;
    let raf = 0;
    const tick = () => {
      frames += 1;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const totals = { longCount: 0, longMax: 0, tapMax: 0, tapLast: 0 };
    const observers = [];
    const watch = (type, onEntry, extra = {}) => {
      try {
        const po = new PerformanceObserver((list) => list.getEntries().forEach(onEntry));
        po.observe({ type, buffered: true, ...extra });
        observers.push(po);
      } catch {
        // 이 브라우저가 지원하지 않는 측정은 건너뛴다 (예: 아이폰 사파리의 longtask)
      }
    };
    watch('longtask', (e) => {
      totals.longCount += 1;
      totals.longMax = Math.max(totals.longMax, e.duration);
    });
    watch('event', (e) => {
      if (!['pointerdown', 'pointerup', 'click', 'touchstart', 'touchend'].includes(e.name)) return;
      totals.tapLast = e.duration;
      totals.tapMax = Math.max(totals.tapMax, e.duration);
    }, { durationThreshold: 16 });
    const timer = setInterval(() => {
      setStat({ fps: frames, longCount: totals.longCount, longMax: Math.round(totals.longMax), tapMax: Math.round(totals.tapMax), tapLast: Math.round(totals.tapLast) });
      frames = 0;
    }, 1000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
      observers.forEach((po) => po.disconnect());
    };
  }, [on]);

  if (!on) return null;
  return (
    <div style={{ position: 'fixed', left: 8, top: 8, zIndex: 9999, padding: '4px 8px', borderRadius: 4, background: 'rgba(0,0,0,0.75)', color: '#fff', font: '12px/1.4 monospace', pointerEvents: 'none' }}>
      FPS {stat.fps} · 긴작업 {stat.longCount}회(최대 {stat.longMax}ms)
      <br />
      누른 뒤 반응: 최근 {stat.tapLast}ms · 최대 {stat.tapMax}ms
    </div>
  );
}
