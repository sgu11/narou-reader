import type { V2ReaderFont } from '@v2/types/api';

const fontAssets = {
  maruburi: [
    '/fonts/maruburi/MaruBuri-Regular.4cf1341c.woff2',
    '/fonts/maruburi/MaruBuri-Bold.2fddd698.woff2',
  ],
  pretendard: ['/fonts/pretendard-jp/PretendardJPVariable.bc47e34e.woff2'],
  nanum: [
    '/fonts/nanum-barun/NanumBarunGothicWeb.975c3f49.woff2',
    '/fonts/nanum-barun/NanumBarunGothicWebBold.ce837dd5.woff2',
  ],
} as const;

export async function cacheOfflineReaderFonts(font: V2ReaderFont) {
  if (!navigator.serviceWorker?.controller) return;
  const paths = new Set([fontAssets.maruburi[0], ...fontAssets.pretendard, ...fontAssets[font]]);
  await Promise.allSettled([...paths].map((path) => fetch(path)));
}
