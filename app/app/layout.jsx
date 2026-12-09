import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import './globals.css';

export const metadata = {
  title: '3D 지형·지적도 다운로드 | 지도 도구',
  description: '주소를 검색하면 대지 주변 지형과 지적도를 확인하고 내려받을 수 있는 지도 도구입니다.',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html lang="ko">
      <head>
        {/* map service keys, editable after the build (see public/map-keys.js) */}
        <script src="/map-keys.js" />
      </head>
      <body>{children}</body>
    </html>
  );
}
