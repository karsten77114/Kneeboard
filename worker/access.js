// 通行碼：保護會動用已儲存 LIDO／ELB 帳密或讀取公告的端點。
// - secret APP_PASSCODE 未設定時維持原行為，不會把使用者鎖在外面（/debug/* 除外，一律需要通行碼）。
// - 採「預設保護」：新端點若要公開必須列入 PUBLIC。
// - 前端以 X-App-Key 標頭傳送，不放網址，避免留在紀錄裡。
const encoder = new TextEncoder();

// 公開資料，或自帶帳密驗證；Logbook 共用 /pegasys、/api/track、/api/airport、/api/gate
const PUBLIC = [
  /^\/pegasys\/(?:auth|roster)$/, /^\/api\/track(?:\/fr24)?$/, /^\/api\/airport$/, /^\/api\/gate$/,
  /^\/api\/weather\/metar$/, /^\/atis$/, /^\/turbli$/,
];

async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map(async v => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(v)))));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const reply = (body, status, headers) => Response.json(body, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });

// 回傳 Response 表示到此為止；null 表示放行
export async function checkAccess(request, env, headers) {
  const { pathname } = new URL(request.url);
  const passcode = String(env.APP_PASSCODE || '').trim();
  const given = (request.headers.get('X-App-Key') || '').trim();
  const ok = !!passcode && !!given && await same(given, passcode);

  if (pathname === '/api/access') return reply({ required: !!passcode, ok: !passcode || ok }, 200, headers);
  if (ok || PUBLIC.some(re => re.test(pathname))) return null;

  // 公告的上傳／匯入／修改各自驗證 token；讀取則接受匯入流程的 token
  if (pathname.startsWith('/api/notices')) {
    if (request.method !== 'GET' || pathname !== '/api/notices') return null;
    const bearer = (request.headers.get('Authorization') || '').replace(/^Bearer\s*/i, '').trim();
    for (const token of [env.UPLOAD_TOKEN, env.NOTICE_IMPORT_TOKEN]) {
      if (token && bearer && await same(bearer, token)) return null;
    }
  }
  if (!passcode && !pathname.startsWith('/debug/')) return null;
  return reply({ error: 'passcode_required', message: '需要通行碼' }, 401, headers);
}
