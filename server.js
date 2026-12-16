/* SJ테크 ERP - 외부 호스팅용 서버
 * 저장소: Google Sheets "작업일보" (SHEET_ID). 원본 "26작업일보"는 절대 사용하지 않음.
 * 로그인: Google OAuth. 허용 도메인(ALLOWED_EMAIL_DOMAIN, 기본 gmail.com)에 속한 Google 계정으로 로그인.
 * 회사 메일(@sjthn.com)은 Hiworks 메일이라 Google 계정이 아니므로 Google OAuth 로그인이 되지 않아, Gmail 계정으로 로그인한다.
 * 동작하지 않는 경우: GOOGLE_CLIENT_ID/SECRET, SHEET_ID가 없으면 /api/* 는 503 + configured:false를 반환하고,
 * 프론트에 그 사실을 그대로 표시한다. 가짜 저장(성공인 척 표시)은 하지 않는다.
 */
require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const db = require('./db');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const SHEET_ID = process.env.SHEET_ID || '1gK7jhNtdEf-o-uX4rYlfSEMD5cBu9zd3K37hQMrIM-o';
const ORIGINAL_SHEET_ID = '1UvXNO14z3Cq4NwoIsqwq6O0-jVks2Fk6StRp8dhaqcU'; // 원본 - 절대 사용 금지
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const ALLOWED_DOMAIN = (process.env.ALLOWED_EMAIL_DOMAIN || 'gmail.com').toLowerCase();
const ALLOWED_DOMAINS = ALLOWED_DOMAIN.split(',').map(d => d.trim()).filter(Boolean);
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, ''); // 예: https://erp.sjthn.com
const PORT = process.env.PORT || 3000;

if (SHEET_ID === ORIGINAL_SHEET_ID) throw new Error('원본 26작업일보 시트는 저장소로 사용할 수 없습니다.');

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'seed.json'), 'utf8'));

// ---- 세션 (무상태 암호화 쿠키) ----
// Vercel 서버리스는 요청마다 다른 인스턴스가 응답할 수 있어 메모리 세션은 로그인이 풀린다.
// 그래서 세션 내용을 SESSION_SECRET으로 암호화해 쿠키에 담는다. 어느 인스턴스든 같은 쿠키를 읽을 수 있다.
const SESSION_KEY = crypto.createHash('sha256').update(SESSION_SECRET).digest();
function encryptSession(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SESSION_KEY, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map(b => b.toString('base64url')).join('.');
}
function decryptSession(v) {
  try {
    const [iv, tag, enc] = String(v).split('.').map(x => Buffer.from(x, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', SESSION_KEY, iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8'));
  } catch { return null; }
}
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function getSession(req) {
  const c = parseCookies(req); if (!c.erp_sid) return null;
  const s = decryptSession(c.erp_sid);
  if (!s || !s.email || !s.accessToken) return null;
  return s; // access token이 만료돼도 refreshToken으로 googleapis가 자동 갱신한다
}
function requireAuth(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ ok: false, error: 'Google 계정으로 로그인해야 사용할 수 있습니다.' });
  req.session = s; next();
}
function oauthClient() {
  const redirect = `${BASE_URL || `http://localhost:${PORT}`}/auth/google/callback`;
  return new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, redirect);
}
const configured = () => Boolean(CLIENT_ID && CLIENT_SECRET && SHEET_ID);

// ---- 인증 ----
app.get('/auth/google', async (req, res) => {
  if (!configured()) return res.status(503).send('Google 로그인이 아직 설정되지 않았습니다. 관리자가 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / BASE_URL을 설정해야 합니다.');
  const state = crypto.randomBytes(16).toString('hex');
  // DB 전환(이관 완료) 후에는 시트 권한을 요청하지 않는다. 동기화는 서비스 계정이 한다.
  // 이관 전/DB 없음 폴백에서는 기존처럼 시트 권한으로 로그인한 계정이 시트를 읽고 쓴다.
  const dbMode = await db.dbReady().catch(() => false);
  const url = oauthClient().generateAuthUrl({
    access_type: dbMode ? 'online' : 'offline', prompt: dbMode ? 'select_account' : 'consent select_account', state,
    scope: dbMode ? ['openid', 'email', 'profile'] : ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/spreadsheets'],
    // hd는 Google Workspace 도메인일 때만 힌트로 쓴다. gmail.com에는 hd를 넣지 않는다.
    ...(ALLOWED_DOMAINS.length === 1 && ALLOWED_DOMAINS[0] !== 'gmail.com' ? { hd: ALLOWED_DOMAINS[0] } : {}),
  });
  res.redirect(url);
});
app.get('/auth/google/callback', async (req, res) => {
  try {
    const { code } = req.query; if (!code) return res.status(400).send('인증 코드가 없습니다.');
    const client = oauthClient();
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: CLIENT_ID });
    const p = ticket.getPayload();
    const email = (p.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    // 허용된 도메인의 Google 계정만 허용 (기본 gmail.com).
    const allowedEmails = (process.env.ALLOWED_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    if (!p.email_verified || !ALLOWED_DOMAINS.includes(domain) || (allowedEmails.length && !allowedEmails.includes(email))) {
      return res.status(403).send(`허용되지 않은 계정입니다 (${email}). 승인된 Google 계정으로 로그인해야 합니다.`);
    }
    db.recordLogin(email, p.name || email);
    const cookie = encryptSession({ email, name: p.name || email, accessToken: tokens.access_token, refreshToken: tokens.refresh_token || null, expiresAt: tokens.expiry_date || null });
    res.setHeader('Set-Cookie', `erp_sid=${cookie}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 86400}${BASE_URL ? '; Secure' : ''}`);
    res.redirect('/');
  } catch (e) { console.error(e); res.status(500).send('로그인 처리 중 오류가 발생했습니다: ' + e.message); }
});
app.get('/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'erp_sid=; HttpOnly; Path=/; Max-Age=0');
  res.redirect('/');
});
app.get('/api/me', async (req, res) => {
  const s = getSession(req);
  let sync = { configured: !!db.DATABASE_URL, dbMode: false, needsMigration: !!db.DATABASE_URL, lastSyncAt: null, conflicts: [] };
  if (s && db.DATABASE_URL) { try { sync = await db.syncStatus(); } catch (e) { sync.error = e.message; } }
  res.json({ ok: true, configured: configured(), loggedIn: !!s, email: s ? s.email : null, name: s ? s.name : null, allowedDomain: ALLOWED_DOMAIN, sync });
});
app.get('/api/config', (req, res) => res.json({ ok: true, configured: configured(), allowedDomain: ALLOWED_DOMAIN, sheetId: SHEET_ID, baseUrl: BASE_URL || null }));


// ---- DB 우선 API + 시트 동기화 ----
// DATABASE_URL이 있고 이관이 끝나면 아래 API는 DB에서 처리한다. 아니면 기존 시트 핸들러로 넘어간다.
app.get('/api/sync/status', requireAuth, async (req, res) => {
  try { res.json({ ok: true, ...(await db.syncStatus()) }); }
  catch (e) { res.status(502).json({ ok: false, error: e.message }); }
});
app.post('/api/sync', requireAuth, async (req, res) => {
  const direction = ['pull', 'push', 'both'].includes(req.body.direction) ? req.body.direction : 'both';
  try { const r = await db.runSync(direction); res.json({ ok: true, ...r, status: await db.syncStatus() }); }
  catch (e) { res.status(e.conflicts ? 409 : 502).json({ ok: false, error: e.message, conflicts: e.conflicts || 0 }); }
});
// 30분 자동 동기화 호출용 (QStash/Vercel Cron). CRON_SECRET이 맞아야 한다.
async function cronSync(req, res) {
  const secret = process.env.CRON_SECRET || '';
  const given = req.headers['x-cron-secret'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.query.secret || '';
  if (!secret || given !== secret) return res.status(401).json({ ok: false, error: 'CRON_SECRET이 올바르지 않습니다.' });
  try { const r = await db.runSync('both'); res.json({ ok: true, ...r }); }
  catch (e) { res.status(e.conflicts ? 409 : 502).json({ ok: false, error: e.message, conflicts: e.conflicts || 0 }); }
}
app.get('/api/sync/run', cronSync);
app.post('/api/sync/run', cronSync);
app.post('/api/sync/conflicts/:id/resolve', requireAuth, async (req, res) => {
  if (!['db', 'sheet'].includes(req.body.choice)) return res.status(400).json({ ok: false, error: 'choice는 db 또는 sheet입니다.' });
  try { await db.resolveConflict(Number(req.params.id), req.body.choice); res.json({ ok: true, status: await db.syncStatus() }); }
  catch (e) { res.status(502).json({ ok: false, error: e.message }); }
});
app.use('/api', async (req, res, next) => {
  if (req.path.startsWith('/sync') || req.path === '/me' || req.path === '/config' || req.path === '/health') return next();
  try {
    if (await db.dbReady()) {
      const s = getSession(req);
      if (!s) return res.status(401).json({ ok: false, error: 'Google 계정으로 로그인해야 사용할 수 있습니다.' });
      req.session = s;
      return db.handleDbApi(req, res);
    }
  } catch (e) { console.error(e); return res.status(502).json({ ok: false, error: '데이터베이스에 연결하지 못했습니다: ' + e.message }); }
  next();
});

// ---- Sheets ----
function rawSheetsClient(sess) {
  const client = oauthClient(); client.setCredentials({ access_token: sess.accessToken, refresh_token: sess.refreshToken });
  return google.sheets({ version: 'v4', auth: client });
}
// 쓰기 전에 탭 그리드(열·행 수)를 확인하고 부족하면 자동으로 늘린다.
// 예: 5호기 탭이 16열(P)까지만 있는데 작업지시번호를 R열(18)에 쓰면
// "Range ('5호기'!R4) exceeds grid limits" 오류가 난다. 2호기 P열·3호기 W열·출고 H열 등
// 모든 values.update/append 쓰기가 이 검사를 거친다.
const gridCache = new Map(); // tab -> { cols, rows } 이미 충분하다고 확인한 크기
// 속도: 스프레드시트 메타데이터(탭 목록·sheetId·그리드 크기)를 캐시한다.
// 저장할 때마다 spreadsheets.get을 반복하던 왕복을 없앤다. 탭 구조는 거의 바뀌지 않는다.
const META_TTL = 10 * 60 * 1000;
const sheetMetaCache = new Map(); // email -> { t, sheets, promise }
const ensuredTabs = new Map(); // tab -> 확인 시각 (탭 존재·헤더 확인을 매번 반복하지 않음)
function tabEnsured(tab) { const t = ensuredTabs.get(tab); return !!t && Date.now() - t < META_TTL; }
async function getSheetsMeta(sess, force = false) {
  const key = sess.email || '';
  const hit = sheetMetaCache.get(key);
  if (!force && hit && hit.sheets && Date.now() - hit.t < META_TTL) return hit.sheets;
  if (!force && hit && hit.promise) return hit.promise;
  const promise = (async () => {
    const meta = await rawSheetsClient(sess).spreadsheets.get({ spreadsheetId: SHEET_ID, fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))' });
    const sheets = meta.data.sheets || [];
    sheets.forEach(sh => { const g = sh.properties.gridProperties || {}; gridCache.set(sh.properties.title, { cols: g.columnCount || 0, rows: g.rowCount || 0 }); });
    sheetMetaCache.set(key, { t: Date.now(), sheets });
    return sheets;
  })();
  sheetMetaCache.set(key, { t: hit ? hit.t : 0, sheets: hit ? hit.sheets : null, promise });
  try { return await promise; } catch (e) { sheetMetaCache.delete(key); throw e; }
}
function colIndex(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function parseRangeGrid(range, values) {
  const bang = String(range || '').lastIndexOf('!');
  if (bang < 0) return null;
  const tab = String(range).slice(0, bang).replace(/^'|'$/g, '').replace(/''/g, "'");
  const parts = String(range).slice(bang + 1).replace(/\$/g, '').split(':');
  let startCol = 0, startRow = 0, maxCol = 0, maxRow = 0;
  parts.forEach((p, i) => {
    const m = p.match(/^([A-Za-z]+)?(\d+)?$/); if (!m) return;
    const c = m[1] ? colIndex(m[1].toUpperCase()) : 0;
    const r = m[2] ? Number(m[2]) : 0;
    if (i === 0) { startCol = c; startRow = r; }
    if (c > maxCol) maxCol = c;
    if (r > maxRow) maxRow = r;
  });
  if (Array.isArray(values) && values.length) {
    const width = Math.max(...values.map(v => (Array.isArray(v) ? v.length : 1)));
    if (startCol) maxCol = Math.max(maxCol, startCol + width - 1);
    if (startRow) maxRow = Math.max(maxRow, startRow + values.length - 1);
  }
  return tab && maxCol ? { tab, maxCol, maxRow } : null;
}
async function ensureGrid(sess, range, values, expandRows = true) {
  const need = parseRangeGrid(range, values);
  if (!need) return;
  const needRows = expandRows ? need.maxRow : 0;
  const cached = gridCache.get(need.tab);
  if (cached && cached.cols >= need.maxCol && cached.rows >= needRows) return;
  const sheets = rawSheetsClient(sess);
  const sh = (await getSheetsMeta(sess)).find(x => x.properties.title === need.tab);
  if (!sh) return; // 탭이 없으면 원래 쓰기에서 오류가 나도록 둔다 (ensureTab이 따로 처리)
  const grid = sh.properties.gridProperties || {};
  const cols = grid.columnCount || 0, rows = grid.rowCount || 0;
  const requests = [];
  if (cols < need.maxCol) requests.push({ appendDimension: { sheetId: sh.properties.sheetId, dimension: 'COLUMNS', length: need.maxCol - cols } });
  if (rows < needRows) requests.push({ appendDimension: { sheetId: sh.properties.sheetId, dimension: 'ROWS', length: needRows - rows } });
  if (requests.length) await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
  gridCache.set(need.tab, { cols: Math.max(cols, need.maxCol), rows: Math.max(rows, needRows) });
}
function sheetsClient(sess) {
  const sheets = rawSheetsClient(sess);
  const origUpdate = sheets.spreadsheets.values.update.bind(sheets.spreadsheets.values);
  const origAppend = sheets.spreadsheets.values.append.bind(sheets.spreadsheets.values);
  sheets.spreadsheets.values.update = async params => {
    await ensureGrid(sess, params.range, params.requestBody && params.requestBody.values);
    return origUpdate(params);
  };
  sheets.spreadsheets.values.append = async params => {
    // append는 행을 스스로 늘리므로 열만 확인한다
    await ensureGrid(sess, params.range, params.requestBody && params.requestBody.values, false);
    return origAppend(params);
  };
  const origBatch = sheets.spreadsheets.values.batchUpdate.bind(sheets.spreadsheets.values);
  sheets.spreadsheets.values.batchUpdate = async params => {
    for (const d of (params.requestBody && params.requestBody.data) || []) await ensureGrid(sess, d.range, d.values);
    return origBatch(params);
  };
  return sheets;
}
// 속도: 새 행 삽입(insertDimension)과 값 쓰기(updateCells)를 한 번의 batchUpdate로 처리한다.
// 기존에는 메타 조회 + 행 삽입 + 값 쓰기(+작업지시번호 쓰기)로 3~4번 왕복했다.
function cellData(v) {
  if (v === '' || v == null) return {};
  if (typeof v === 'number') return { userEnteredValue: { numberValue: v } };
  const str = String(v);
  const dm = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dm) { // USER_ENTERED와 같게 날짜로 저장
    const serial = Date.UTC(+dm[1], +dm[2] - 1, +dm[3]) / 86400000 + 25569;
    return { userEnteredValue: { numberValue: serial }, userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } };
  }
  if (/^-?\d+(\.\d+)?$/.test(str)) return { userEnteredValue: { numberValue: Number(str) } };
  return { userEnteredValue: { stringValue: str } };
}
async function insertRowWithValues(sess, tab, row, values) {
  const sh = (await getSheetsMeta(sess)).find(x => x.properties.title === tab);
  if (!sh) throw new Error(tab + ' 탭을 찾지 못했습니다.');
  const sheetId = sh.properties.sheetId;
  const grid = sh.properties.gridProperties || {};
  const cols = grid.columnCount || 0;
  const requests = [];
  if (cols < values.length) requests.push({ appendDimension: { sheetId, dimension: 'COLUMNS', length: values.length - cols } });
  requests.push({ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row }, inheritFromBefore: false } });
  requests.push({ updateCells: { range: { sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 0, endColumnIndex: values.length },
    rows: [{ values: values.map(cellData) }], fields: 'userEnteredValue,userEnteredFormat.numberFormat' } });
  await rawSheetsClient(sess).spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
  const gc = gridCache.get(tab) || { cols, rows: grid.rowCount || 0 };
  gridCache.set(tab, { cols: Math.max(gc.cols, values.length), rows: gc.rows + 1 });
}
// 속도: 시트 읽기 캐시 (짧은 TTL).
// 예전에는 쓰기 요청이 오면 캐시를 먼저 전부 비워서, 저장 핸들러 안의 조회(번호 부여·작업지시 찾기)와
// 저장 직후 목록 재조회가 전부 시트 왕복이 됐다. 이제는 쓰기가 성공한 뒤 관련 탭 캐시만 지운다.
const readCache = new Map();
const READ_TTL = 20000;
function invalidateReadCache(tabs) {
  for (const key of [...readCache.keys()]) {
    const range = key.split('|').slice(2).join('|');
    if (tabs.some(t => range.startsWith(t + '!'))) readCache.delete(key);
  }
}
app.use((req, res, next) => {
  if (req.method === 'GET') return next();
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    const p = req.path || '';
    let tabs = null; // null이면 전부
    const prod = p.match(/^\/api\/(?:production|workdata)\/(\d)/) || (p === '/api/production' || p === '/api/workdata' ? [null, req.body && req.body.machine] : null);
    if (prod && MACHINES[prod[1]]) { const m = MACHINES[prod[1]]; tabs = [m.tab, m.workTab, 'BOM차감', '작업지시', '재고', '성적서']; }
    else if (p.startsWith('/api/workorders')) tabs = ['작업지시'];
    else if (p.startsWith('/api/movements')) tabs = ['입고', '출고', '작업지시', '재고', '성적서'];
    else if (p.startsWith('/api/inspection')) tabs = ['설비점검'];
    else if (p.startsWith('/api/lists')) tabs = ['입력목록'];
    else if (p.startsWith('/api/raji')) tabs = ['성적서'];
    else if (p.startsWith('/api/inventory')) tabs = ['재고'];
    if (tabs) invalidateReadCache(tabs); else readCache.clear();
  });
  next();
});
async function readRange(sess, range, opts = {}) {
  const key = SHEET_ID + '|' + (sess.email || '') + '|' + range;
  if (!opts.fresh) {
    const hit = readCache.get(key);
    if (hit && Date.now() - hit.t < READ_TTL) return hit.v;
  }
  const r = await sheetsClient(sess).spreadsheets.values.get({ spreadsheetId: SHEET_ID, range });
  const v = r.data.values || [];
  readCache.set(key, { t: Date.now(), v });
  return v;
}
function col(n) { let s = ''; while (n > 0) { n -= 1; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); } return s; }

const MACHINES = {
  '2': { tab: '2호기', firstRow: 5, ncols: 15, woCol: 16, qtyCol: 11, noteCol: 12, workTab: '2호기 데이터', workFirstRow: 3, workCols: 8, workFields: ['알루미늄', '유리섬유', '리와인더'] },
  '5': { tab: '5호기', firstRow: 4, ncols: 17, woCol: 18, qtyCol: 11, noteCol: 13, workTab: '5호기데이터', workFirstRow: 3, workCols: 11, workFields: ['알루미늄', '유리섬유', '리와인더', '프레스', '히터온도', '보조온도'] },
  '3': { tab: '3호기', firstRow: 4, ncols: 22, woCol: 23, qtyCol: 15, noteCol: 16, workTab: '3호기데이터', workFirstRow: 3, workCols: 10, workFields: ['알루미늄', '리와인더', '리와인더스피드', '온도1', '온도2'] },
};
function parseLists(values) {
  const names = ['거래처', '품목', '제품규격', '알루미늄거래처', '유리섬유거래처', '필름거래처', '필름2거래처', '알루미늄규격', '유리섬유규격', '필름규격', '필름2규격', '설비'];
  const out = {}; names.forEach((n, i) => out[n] = []);
  (values || []).slice(1).forEach(r => r.forEach((v, i) => { if (v && String(v).trim() && names[i]) out[names[i]].push(String(v).trim()); }));
  if (String((values && values[0] && values[0][11]) || '').trim() !== '설비') out['설비'] = ['2호기','3호기','5호기'];
  return out;
}
app.get('/api/lists', requireAuth, async (req, res) => {
  try { const v = await readRange(req.session, '입력목록!A1:L100'); res.json({ ok: true, source: 'sheet', lists: parseLists(v) }); }
  catch (e) { console.error(e); res.json({ ok: true, source: 'seed', warning: '시트 입력목록을 읽지 못해 내장 목록을 사용합니다: ' + e.message, lists: seed.lists }); }
});

function prodHeaders(m) {
  return m.tab === '3호기' ? ['날짜','거래처','품목','규격','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름1거래처','필름1Lot','필름2거래처','필름2Lot','알루미늄2거래처','알루미늄2Lot','생산량','비고','알루미늄규격','유리섬유규격','필름1규격','필름2규격','알루미늄2규격']
    : m.tab === '5호기' ? ['날짜','거래처','품목','규격','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름거래처','필름Lot','생산량','생산Lot','비고','알루미늄규격','유리섬유규격','필름규격']
    : ['날짜','거래처','품목','규격','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름거래처','필름Lot','생산량','비고','알루미늄규격','유리섬유규격','필름규격'];
}
// 기준정보(입력목록) 추가·삭제 - ERP 기준정보 화면에서 시트 입력목록 탭을 직접 수정
const LIST_COLS = { '거래처':1,'품목':2,'제품규격':3,'알루미늄거래처':4,'유리섬유거래처':5,'필름거래처':6,'필름2거래처':7,'알루미늄규격':8,'유리섬유규격':9,'필름규격':10,'필름2규격':11,'설비':12 };
app.post('/api/lists', requireAuth, async (req, res) => {
  const colIdx = LIST_COLS[req.body.category], value = String(req.body.value || '').trim();
  if (!colIdx || !value) return res.status(400).json({ ok: false, error: '구분과 항목을 입력하세요.' });
  try {
    const letter = col(colIdx);
    const v = await readRange(req.session, `입력목록!${letter}2:${letter}200`, { fresh: true });
    const existing = v.map(r => String(r[0] || '').trim()).filter(Boolean);
    if (req.body.category === '설비' && !existing.length && ['2호기','3호기','5호기'].includes(value)) return res.status(400).json({ ok: false, error: '이미 있는 항목입니다.' });
    if (existing.includes(value)) return res.status(400).json({ ok: false, error: '이미 있는 항목입니다.' });
    if (req.body.category === '설비' && !existing.length) {
      await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `입력목록!${letter}1:${letter}5`, valueInputOption: 'USER_ENTERED', requestBody: { values: [['설비'],['2호기'],['3호기'],['5호기'],[value]] } });
      return res.json({ ok: true, row: 5 });
    }
    let row = v.findIndex(r => !String(r[0] || '').trim());
    row = row === -1 ? v.length + 2 : row + 2;
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `입력목록!${letter}${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[value]] } });
    res.json({ ok: true, row });
  } catch (e) { res.status(502).json({ ok: false, error: '기준정보를 추가하지 못했습니다: ' + e.message }); }
});
app.delete('/api/lists', requireAuth, async (req, res) => {
  const colIdx = LIST_COLS[req.body.category], value = String(req.body.value || '').trim();
  if (!colIdx || !value) return res.status(400).json({ ok: false, error: '구분과 항목을 입력하세요.' });
  try {
    const letter = col(colIdx);
    const v = await readRange(req.session, `입력목록!${letter}2:${letter}200`, { fresh: true });
    if (req.body.category === '설비' && !v.some(r => String(r[0] || '').trim()) && ['2호기','3호기','5호기'].includes(value)) {
      const rest = ['2호기','3호기','5호기'].filter(x => x !== value);
      await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `입력목록!${letter}1:${letter}3`, valueInputOption: 'USER_ENTERED', requestBody: { values: [['설비'],[rest[0] || ''],[rest[1] || '']] } });
      return res.json({ ok: true });
    }
    const idx = v.findIndex(r => String(r[0] || '').trim() === value);
    if (idx === -1) return res.status(404).json({ ok: false, error: '항목을 찾지 못했습니다.' });
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `입력목록!${letter}${idx + 2}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [['']] } });
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ ok: false, error: '기준정보를 삭제하지 못했습니다: ' + e.message }); }
});
function rowsToObjects(values, headers) { return values.map((r, i) => { const o = { _row: i }; headers.forEach((h, j) => o[h] = r[j] || ''); return o; }); }

app.get('/api/production', requireAuth, async (req, res) => {
  const m = MACHINES[req.query.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  try {
    const limit = Math.min(2000, Math.max(10, Number(req.query.limit) || 2000));
    const v = await readRange(req.session, `${m.tab}!A${m.firstRow}:${col(m.woCol)}${m.firstRow + limit}`);
    const headers = prodHeaders(m);
    const rows = v.map((r, i) => ({ r, i })).filter(x => x.r[0]).map(({ r, i }) => { const o = { _sheetRow: m.firstRow + i, '작업지시번호': r[m.woCol - 1] || '' }; headers.forEach((h, j) => o[h] = r[j] || ''); return o; });
    res.json({ ok: true, machine: req.query.machine, rows }); // 시트는 이미 최신순으로 뒤집혀 있음
  } catch (e) { res.status(502).json({ ok: false, error: '시트를 읽지 못했습니다: ' + e.message }); }
});
// 새 기록은 맨 위(첫 데이터 행 위)에 삽입 - appendRow가 아님
app.post('/api/production', requireAuth, async (req, res) => {
  const m = MACHINES[req.body.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  const b = req.body;
  if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return res.status(400).json({ ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
  const headers = prodHeaders(m);
  const values = headers.map(h => ['생산량','생산Lot','비고'].includes(h) ? '' : (b[h] || '')); // 생산량·비고는 목록에서 즉석 입력, 생산Lot은 쓰지 않음
  try {
    const full = Array.from({ length: m.woCol }, (_, i) => values[i] ?? '');
    full[m.woCol - 1] = b['작업지시번호'] || '';
    await insertRowWithValues(req.session, m.tab, m.firstRow, full);
    await insertRowWithValues(req.session, m.workTab, m.workFirstRow, [b['날짜'], b['거래처'], b['품목'], b['규격'], ...m.workFields.map(() => ''), '', b['작업지시번호'] || '']);
    res.json({ ok: true, row: m.firstRow, note: '시트 맨 위에 행이 추가됐습니다. 생산량은 목록에서 따로 입력하세요.' });
  } catch (e) { res.status(502).json({ ok: false, error: '시트에 저장하지 못했습니다: ' + e.message }); }
});
// ---- BOM 자재 차감 ----
// 원자재는 1,000M 단위로 들어오므로 생산량이 1,001M든 1,030M든 자재 사용량은 1,000M로 기록한다.
// 차감량은 floor(생산량/1000)*1000 이고, 생산량 기록 자체는 실제값 그대로 둔다.
// 차감 내역은 'BOM차감' 탭에 기록하고,
// 재고 화면에서 시트 재고 - BOM차감 합계 = 실재고로 표시한다. (재고 탭 수식은 건드리지 않음)
const BOM_TAB = 'BOM차감';
const BOM_HEADERS = ['날짜','설비','작업일보행','자재구분','규격','차감량','비고'];
const bomQty = qty => Math.floor((Number(qty) || 0) / 1000) * 1000;
function bomMaterials(m, rowObj) {
  // rowObj: 헤더->값. 자재구분/규격 목록 반환
  const out = [];
  const add = (cat, spec) => { if (spec && String(spec).trim()) out.push({ cat, spec: String(spec).trim() }); };
  add('알루미늄', rowObj['알루미늄규격']);
  add('유리섬유', rowObj['유리섬유규격']);
  if (m.tab === '3호기') { add('필름', rowObj['필름1규격']); add('필름', rowObj['필름2규격']); add('알루미늄', rowObj['알루미늄2규격']); }
  else add('필름', rowObj['필름규격']);
  return out;
}
async function ensureBomTab(sess) {
  if (tabEnsured(BOM_TAB)) return;
  const sheets = sheetsClient(sess);
  if (!(await getSheetsMeta(sess)).find(x => x.properties.title === BOM_TAB)) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: BOM_TAB } } }] } });
    sheetMetaCache.delete(sess.email || '');
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${BOM_TAB}!A1:G1`, valueInputOption: 'USER_ENTERED', requestBody: { values: [BOM_HEADERS] } });
  }
  ensuredTabs.set(BOM_TAB, Date.now());
}
async function bomLog(sess, machineName, sheetRow, materials, delta, note) {
  if (!delta || !materials.length) return [];
  await ensureBomTab(sess);
  const today = new Date().toISOString().slice(0, 10);
  const values = materials.map(x => [today, machineName, sheetRow, x.cat, x.spec, delta, note || '1,000M 단위 내림 자동차감']);
  await sheetsClient(sess).spreadsheets.values.append({ spreadsheetId: SHEET_ID, range: `${BOM_TAB}!A:G`, valueInputOption: 'USER_ENTERED', requestBody: { values } });
  return values.map(v => ({ category: v[3], spec: v[4], qty: delta }));
}
async function readProdRow(sess, m, row) {
  const cur = (await sheetsClient(sess).spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${m.tab}!A${row}:${col(m.woCol)}${row}` })).data.values?.[0] || [];
  const obj = {}; prodHeaders(m).forEach((h, i) => obj[h] = cur[i] || ''); obj['작업지시번호'] = cur[m.woCol - 1] || '';
  return { cur, obj };
}
// 생산량만 따로 입력·저장
app.patch('/api/production/:machine/:row/qty', requireAuth, async (req, res) => {
  const m = MACHINES[req.params.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  const qty = req.body.qty === '' || req.body.qty == null ? '' : Number(req.body.qty);
  if (qty !== '' && (!Number.isFinite(qty) || qty < 0)) return res.status(400).json({ ok: false, error: '생산량은 0 이상의 숫자여야 합니다.' });
  try {
    const row = Number(req.params.row);
    const { obj } = await readProdRow(req.session, m, row);
    const oldQty = Number(String(obj['생산량'] || '').replace(/,/g, '')) || 0;
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.tab}!${col(m.qtyCol)}${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[qty]] } });
    const delta = (qty === '' ? 0 : qty) - oldQty;
    const bomDelta = bomQty(qty === '' ? 0 : qty) - bomQty(oldQty);
    const deducted = await bomLog(req.session, m.tab, row, bomMaterials(m, obj), bomDelta);
    const wo = obj['작업지시번호'] ? await adjustWorkOrderQty(req.session, obj['작업지시번호'], delta).catch(() => null) : null;
    res.json({ ok: true, bom: deducted, workOrder: wo });
  } catch (e) { res.status(502).json({ ok: false, error: '생산량을 저장하지 못했습니다: ' + e.message }); }
});
// 비고만 즉석 입력·저장 (생산량과 같은 방식)
app.patch('/api/production/:machine/:row/note', requireAuth, async (req, res) => {
  const m = MACHINES[req.params.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  try {
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.tab}!${col(m.noteCol)}${req.params.row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[String(req.body.note || '')]] } });
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ ok: false, error: '비고를 저장하지 못했습니다: ' + e.message }); }
});
// 이미 작성된 작업일보 수정 (생산량·비고는 목록 즉석 입력값을 유지, 생산Lot은 비움)
app.put('/api/production/:machine/:row', requireAuth, async (req, res) => {
  const m = MACHINES[req.params.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  const b = req.body, row = Number(req.params.row);
  if (!Number.isInteger(row) || row < m.firstRow) return res.status(400).json({ ok: false, error: '수정할 행이 올바르지 않습니다.' });
  if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return res.status(400).json({ ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
  try {
    const sheets = sheetsClient(req.session);
    const cur = (await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${m.tab}!A${row}:${col(m.woCol)}${row}` })).data.values?.[0] || [];
    const headers = prodHeaders(m);
    const values = headers.map((h, i) => h === '생산Lot' ? '' : (['생산량','비고'].includes(h) ? (cur[i] || '') : (b[h] ?? cur[i] ?? '')));
    const woNum = b['작업지시번호'] ?? cur[m.woCol - 1] ?? '';
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { valueInputOption: 'USER_ENTERED', data: [
      { range: `${m.tab}!A${row}:${col(m.ncols)}${row}`, values: [values] },
      { range: `${m.tab}!${col(m.woCol)}${row}`, values: [[woNum]] },
    ] } });
    // 자재 규격이 바뀌었고 생산량이 있으면 BOM 차감을 옛 규격에서 되돌리고 새 규격에 적용
    const actualQty = Number(String(cur[m.qtyCol - 1] || '').replace(/,/g, '')) || 0;
    const oldWo = cur[m.woCol - 1] || '';
    const workOrders = [];
    if (oldWo !== woNum && actualQty) {
      if (oldWo) { const o = await adjustWorkOrderQty(req.session, oldWo, -actualQty).catch(() => null); if (o) workOrders.push(o); }
      if (woNum) { const o = await adjustWorkOrderQty(req.session, woNum, actualQty).catch(() => null); if (o) workOrders.push(o); }
    }
    const qtyNow = bomQty(actualQty);
    if (qtyNow) {
      const oldObj = {}; headers.forEach((h, i) => oldObj[h] = cur[i] || '');
      const newObj = {}; headers.forEach((h, i) => newObj[h] = values[i] || '');
      const oldM = bomMaterials(m, oldObj), newM = bomMaterials(m, newObj);
      if (JSON.stringify(oldM) !== JSON.stringify(newM)) {
        await bomLog(req.session, m.tab, row, oldM, -qtyNow, '수정으로 차감 되돌림');
        await bomLog(req.session, m.tab, row, newM, qtyNow, '수정으로 재차감');
      }
    }
    res.json({ ok: true, row, workOrders });
  } catch (e) { res.status(502).json({ ok: false, error: '수정하지 못했습니다: ' + e.message }); }
});
app.get('/api/workdata', requireAuth, async (req, res) => {
  const m = MACHINES[req.query.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  try {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
    const prodRows = (await readRange(req.session, `${m.tab}!A${m.firstRow}:${col(m.woCol)}${m.firstRow + 2000}`)).filter(r => String(r[0] || '').slice(0, 10) === today);
    const workRows = (await readRange(req.session, `${m.workTab}!A${m.workFirstRow}:${col(m.workCols + 1)}${m.workFirstRow + 2000}`))
      .map((r, i) => ({ r, row: m.workFirstRow + i })).filter(x => String(x.r[0] || '').slice(0, 10) === today);
    const queues = new Map(), key = r => r.slice(0, 4).join('|');
    workRows.forEach(x => { const k = key(x.r); if (!queues.has(k)) queues.set(k, []); queues.get(k).push(x); });
    for (const r of prodRows) {
      const matched = (queues.get(key(r)) || []).shift();
      const wo = r[m.woCol - 1] || '';
      if (matched) {
        if (!matched.r[m.workCols] && wo) await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.workTab}!${col(m.workCols + 1)}${matched.row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[wo]] } });
      } else await insertRowWithValues(req.session, m.workTab, m.workFirstRow, [r[0], r[1] || '', r[2] || '', r[3] || '', ...m.workFields.map(() => ''), '', wo]);
    }
    const v = await readRange(req.session, `${m.workTab}!A${m.workFirstRow}:${col(m.workCols + 1)}${m.workFirstRow + 2000}`);
    const headers = ['날짜', '거래처', '품목', '규격', ...m.workFields, '비고', '작업지시번호'];
    const rows = rowsToObjects(v.filter(r => r[0]), headers).map(o => ({ ...o, _sheetRow: m.workFirstRow + o._row }));
    res.json({ ok: true, machine: req.query.machine, fields: m.workFields, rows });
  } catch (e) { res.status(502).json({ ok: false, error: '작업데이터를 읽지 못했습니다: ' + e.message }); }
});
app.post('/api/workdata', requireAuth, async (req, res) => {
  const m = MACHINES[req.body.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  const b = req.body;
  if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return res.status(400).json({ ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
  const headers = ['날짜', '거래처', '품목', '규격', ...m.workFields, '비고', '작업지시번호'];
  const values = headers.map(h => b[h] || '');
  try {
    await insertRowWithValues(req.session, m.workTab, m.workFirstRow, values);
    res.json({ ok: true, row: m.workFirstRow });
  } catch (e) { res.status(502).json({ ok: false, error: '작업데이터를 저장하지 못했습니다: ' + e.message }); }
});
// 작업데이터 비고 즉석 입력 (비고는 마지막 열)
app.patch('/api/workdata/:machine/:row/note', requireAuth, async (req, res) => {
  const m = MACHINES[req.params.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  try {
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.workTab}!${col(m.workCols)}${req.params.row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[String(req.body.note || '')]] } });
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ ok: false, error: '비고를 저장하지 못했습니다: ' + e.message }); }
});
// 이미 작성된 작업데이터 수정 (비고는 즉석 입력값 유지)
app.put('/api/workdata/:machine/:row', requireAuth, async (req, res) => {
  const m = MACHINES[req.params.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  const b = req.body, row = Number(req.params.row);
  if (!Number.isInteger(row) || row < m.workFirstRow) return res.status(400).json({ ok: false, error: '수정할 행이 올바르지 않습니다.' });
  if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return res.status(400).json({ ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
  try {
    const sheets = sheetsClient(req.session);
    const cur = (await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${m.workTab}!A${row}:${col(m.workCols + 1)}${row}` })).data.values?.[0] || [];
    const headers = ['날짜','거래처','품목','규격', ...m.workFields, '비고', '작업지시번호'];
    const values = headers.map((h, i) => ['비고','작업지시번호'].includes(h) ? (cur[i] || '') : (b[h] ?? cur[i] ?? ''));
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.workTab}!A${row}:${col(m.workCols + 1)}${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [values] } });
    res.json({ ok: true, row });
  } catch (e) { res.status(502).json({ ok: false, error: '수정하지 못했습니다: ' + e.message }); }
});
app.get('/api/movements', requireAuth, async (req, res) => {
  const tab = req.query.type === 'out' ? '출고' : '입고';
  try {
    const v = await readRange(req.session, `${tab}!A3:H2000`); // 1행 제목, 2행 헤더, 3행부터 데이터. H열 작업지시번호
    const rows = v.map((r, i) => ({ 날짜: r[0] || '', 거래처: r[1] || '', 품목: r[2] || '', 규격: r[3] || '', 수량: r[4] || '', 비고: r[5] || '', 작업상태: r[6] || '', 작업지시번호: r[7] || '', _sheetRow: i + 3 }))
      .filter(r => r['날짜'] && r['날짜'] !== '날짜')
      .sort((a, b) => String(b['날짜']).localeCompare(String(a['날짜'])) || b._sheetRow - a._sheetRow); // 최신순
    res.json({ ok: true, type: req.query.type || 'in', rows });
  }
  catch (e) { res.status(502).json({ ok: false, error: '입출고를 읽지 못했습니다: ' + e.message }); }
});
app.post('/api/movements', requireAuth, async (req, res) => {
  const tab = req.body.type === 'out' ? '출고' : '입고';
  const b = req.body; if (!b['날짜'] || !b['품목'] || !b['규격'] || b['수량'] == null) return res.status(400).json({ ok: false, error: '날짜·품목·규격·수량은 필수입니다.' });
  try {
    await insertRowWithValues(req.session, tab, 3, [b['날짜'], b['거래처'] || '', b['품목'], b['규격'], b['수량'], b['비고'] || '', b['작업상태'] || '', b['작업지시번호'] || '']);
    if (tab === '출고' && b['작업지시번호']) await completeWorkOrderShipment(req.session, b['작업지시번호'], b['날짜']).catch(() => null);
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ ok: false, error: '입출고를 저장하지 못했습니다: ' + e.message }); }
});
// 입고·출고 수정
app.put('/api/movements/:type/:row', requireAuth, async (req, res) => {
  const tab = req.params.type === 'out' ? '출고' : '입고';
  const b = req.body, row = Number(req.params.row);
  if (!Number.isInteger(row) || row < 2) return res.status(400).json({ ok: false, error: '수정할 행이 올바르지 않습니다.' });
  if (!b['날짜'] || !b['품목'] || !b['규격'] || b['수량'] == null || b['수량'] === '') return res.status(400).json({ ok: false, error: '날짜·품목·규격·수량은 필수입니다.' });
  try {
    const cur = (await sheetsClient(req.session).spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${tab}!A${row}:H${row}` })).data.values?.[0] || [];
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${tab}!A${row}:H${row}`, valueInputOption: 'USER_ENTERED',
      requestBody: { values: [[b['날짜'], b['거래처'] || '', b['품목'], b['규격'], b['수량'], b['비고'] ?? cur[5] ?? '', cur[6] || '', b['작업지시번호'] ?? cur[7] ?? '']] } });
    if (tab === '출고' && (b['작업지시번호'] ?? cur[7])) await completeWorkOrderShipment(req.session, b['작업지시번호'] ?? cur[7], b['날짜']).catch(() => null);
    res.json({ ok: true, row });
  } catch (e) { res.status(502).json({ ok: false, error: '입출고를 수정하지 못했습니다: ' + e.message }); }
});
app.get('/api/inventory', requireAuth, async (req, res) => {
  try {
    const v = await readRange(req.session, '재고!A1:V75');
    const items = [];
    // 재고 탭은 알루미늄(C-H), 유리섬유(J-O), 필름(Q-V) 3개 블록. 각 블록: 구분, 규격, 입고량, 출고량, 자재재고, 조정값, 재고
    const blocks = [[1, '알루미늄'], [8, '유리섬유'], [15, '필름']];
    for (let i = 1; i < v.length; i++) for (const [c, cat] of blocks) {
      const spec = (v[i][c + 1] || '').trim(); if (!spec) continue;
      const sheetStock = Number(String(v[i][c + 6] || '0').replace(/,/g, '')) || 0;
      items.push({ category: cat, spec, inQty: v[i][c + 2] || '', outQty: v[i][c + 3] || '', baseQty: v[i][c + 4] || '', adjustQty: v[i][c + 5] || '', sheetStock, bomQty: 0, stock: sheetStock, negative: sheetStock < 0, _sheetRow: i + 1 });
    }
    // BOM차감 합계를 빼서 실재고 계산 (탭이 없으면 차감 없음)
    try {
      const bv = await readRange(req.session, `${BOM_TAB}!A2:G5000`);
      const sums = {};
      bv.forEach(r => { const k = (r[3] || '') + '|' + (r[4] || ''); sums[k] = (sums[k] || 0) + (Number(String(r[5] || '').replace(/,/g, '')) || 0); });
      items.forEach(x => { x.bomQty = sums[x.category + '|' + x.spec] || 0; x.stock = x.sheetStock - x.bomQty; x.negative = x.stock < 0; x.low = x.stock < 3000; });
    } catch { /* BOM차감 탭 없음 */ }
    items.forEach(x => { if (x.low === undefined) x.low = x.stock < 3000; });
    res.json({ ok: true, items, negativeCount: items.filter(x => x.negative).length, lowCount: items.filter(x => x.low).length });
  } catch (e) { res.status(502).json({ ok: false, error: '재고를 읽지 못했습니다: ' + e.message }); }
});
// ---- 설비점검 (작업일보 시트 '설비점검' 탭, 없으면 자동 생성) ----
const INSP_TAB = '설비점검';
const INSP_HEADERS = ['날짜','설비','점검항목','상태','비고'];
async function ensureInspTab(sess) {
  const found = (await getSheetsMeta(sess)).find(x => x.properties.title === INSP_TAB);
  if (found) { ensuredTabs.set(INSP_TAB, Date.now()); return found.properties.sheetId; }
  const sheets = sheetsClient(sess);
  const r = await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: INSP_TAB } } }] } });
  sheetMetaCache.delete(sess.email || '');
  await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${INSP_TAB}!A1:E1`, valueInputOption: 'USER_ENTERED', requestBody: { values: [INSP_HEADERS] } });
  ensuredTabs.set(INSP_TAB, Date.now());
  return r.data.replies?.[0]?.addSheet?.properties?.sheetId;
}
app.get('/api/inspection', requireAuth, async (req, res) => {
  try {
    await ensureInspTab(req.session);
    const v = await readRange(req.session, `${INSP_TAB}!A2:E1000`);
    const rows = v.map((r, i) => ({ 날짜: r[0] || '', 설비: r[1] || '', 점검항목: r[2] || '', 상태: r[3] || '', 비고: r[4] || '', _sheetRow: i + 2 })).filter(r => r['날짜']);
    res.json({ ok: true, rows });
  } catch (e) { res.status(502).json({ ok: false, error: '설비점검을 읽지 못했습니다: ' + e.message }); }
});
app.post('/api/inspection', requireAuth, async (req, res) => {
  const b = req.body;
  if (!b['날짜'] || !b['설비'] || !b['점검항목']) return res.status(400).json({ ok: false, error: '날짜·설비·점검항목은 필수입니다.' });
  try {
    await ensureInspTab(req.session);
    await insertRowWithValues(req.session, INSP_TAB, 2, INSP_HEADERS.map(h => b[h] || ''));
    res.json({ ok: true, row: 2 });
  } catch (e) { res.status(502).json({ ok: false, error: '설비점검을 저장하지 못했습니다: ' + e.message }); }
});
app.put('/api/inspection/:row', requireAuth, async (req, res) => {
  const b = req.body, row = Number(req.params.row);
  if (!Number.isInteger(row) || row < 2) return res.status(400).json({ ok: false, error: '수정할 행이 올바르지 않습니다.' });
  if (!b['날짜'] || !b['설비'] || !b['점검항목']) return res.status(400).json({ ok: false, error: '날짜·설비·점검항목은 필수입니다.' });
  try {
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${INSP_TAB}!A${row}:E${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [INSP_HEADERS.map(h => b[h] || '')] } });
    res.json({ ok: true, row });
  } catch (e) { res.status(502).json({ ok: false, error: '설비점검을 수정하지 못했습니다: ' + e.message }); }
});
// 재고 조정값 수정 (재고 탭 조정값 열: 알루미늄 G, 유리섬유 N, 필름 U)
app.patch('/api/inventory/adjust', requireAuth, async (req, res) => {
  const cols = { '알루미늄': 'G', '유리섬유': 'N', '필름': 'U' };
  const letter = cols[req.body.category], row = Number(req.body.row);
  const adjust = req.body.adjust === '' || req.body.adjust == null ? '' : Number(req.body.adjust);
  if (!letter || !Number.isInteger(row) || row < 2) return res.status(400).json({ ok: false, error: '조정할 재고 행이 올바르지 않습니다.' });
  if (adjust !== '' && !Number.isFinite(adjust)) return res.status(400).json({ ok: false, error: '조정값은 숫자여야 합니다.' });
  try {
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `재고!${letter}${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[adjust]] } });
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ ok: false, error: '조정값을 저장하지 못했습니다: ' + e.message }); }
});
// ---- 삭제 ----
async function deleteSheetRow(sess, tab, row) {
  const sheets = sheetsClient(sess);
  const sh = (await getSheetsMeta(sess)).find(x => x.properties.title === tab);
  if (!sh) throw new Error(tab + ' 탭을 찾지 못했습니다.');
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ deleteDimension: { range: { sheetId: sh.properties.sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row } } }] } });
}
app.delete('/api/production/:machine/:row', requireAuth, async (req, res) => {
  const m = MACHINES[req.params.machine], row = Number(req.params.row);
  if (!m || !Number.isInteger(row) || row < m.firstRow) return res.status(400).json({ ok: false, error: '삭제할 행이 올바르지 않습니다.' });
  try {
    const { obj } = await readProdRow(req.session, m, row);
    const qty = Number(String(obj['생산량'] || '').replace(/,/g, '')) || 0;
    await deleteSheetRow(req.session, m.tab, row);
    if (bomQty(qty)) await bomLog(req.session, m.tab, row, bomMaterials(m, obj), -bomQty(qty), '작업일보 삭제 - 차감 되돌림');
    if (qty && obj['작업지시번호']) await adjustWorkOrderQty(req.session, obj['작업지시번호'], -qty).catch(() => null);
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ ok: false, error: '삭제하지 못했습니다: ' + e.message }); }
});
app.delete('/api/workdata/:machine/:row', requireAuth, async (req, res) => {
  const m = MACHINES[req.params.machine], row = Number(req.params.row);
  if (!m || !Number.isInteger(row) || row < m.workFirstRow) return res.status(400).json({ ok: false, error: '삭제할 행이 올바르지 않습니다.' });
  try { await deleteSheetRow(req.session, m.workTab, row); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ ok: false, error: '삭제하지 못했습니다: ' + e.message }); }
});
app.delete('/api/movements/:type/:row', requireAuth, async (req, res) => {
  const tab = req.params.type === 'out' ? '출고' : '입고', row = Number(req.params.row);
  if (!Number.isInteger(row) || row < 3) return res.status(400).json({ ok: false, error: '삭제할 행이 올바르지 않습니다.' });
  try { await deleteSheetRow(req.session, tab, row); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ ok: false, error: '삭제하지 못했습니다: ' + e.message }); }
});
app.delete('/api/inspection/:row', requireAuth, async (req, res) => {
  const row = Number(req.params.row);
  if (!Number.isInteger(row) || row < 2) return res.status(400).json({ ok: false, error: '삭제할 행이 올바르지 않습니다.' });
  try { await deleteSheetRow(req.session, '설비점검', row); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ ok: false, error: '삭제하지 못했습니다: ' + e.message }); }
});

// ---- 자재 레시피 (품목+제품규격 기준 자동 채우기) ----
const RECIPE_TAB = '레시피';
const RECIPE_SEED = [["612#ALGCPE(1차)", "40*850", "40*850", "612#847", "20*845"], ["612#ALGCPE", "40*850", "1차 반제품", "", "40*840"], ["612#ALGCPE(1차)", "40*1020", "40*1020", "612#1015", "20*1015"], ["612#ALGCPE", "40*1020", "1차 반제품", "", "40*1010"], ["612#ALGCPE", "40*885", "40*885", "612#882", "20*880"], ["612#ALGCPE(1차)", "40*885", "1차 반제품", "", "40*875"], ["ALPE", "100*500", "100*500", "", "40*495"], ["ALPE", "100*700", "100*700", "", "40*695"], ["ALPE", "200*700", "200*700", "", "40*695"], ["612#ALGCPE(1차)", "10*1220", "6*1220", "612#1215", "20*1215"], ["612#ALGCPE", "10*1220", "1차 반제품", "", "30*1210"], ["611#ALGC", "10*1005", "6*1005", "611#1003", "20*1000"], ["618-10", "10*1005", "6*1020", "618#1005", "20*1000"], ["ALPE", "35*1250", "35*1250", "", "38*1240"], ["312#ALGC", "10*1020", "6*1020", "612#1015", "20*1015"], ["312#ALGC", "10*1090", "6*1090", "611#1085", "20*1085"], ["611#ALGC", "10*1020", "6*1020", "611#1015", "20*1015"], ["312#ALGC(삼성전자)", "10*1020", "6*1020", "612#1015", "30*1015"], ["612#ALGC", "10*1220", "6*1220", "612#1215", "20*1215"], ["612#ALGC", "10*1225", "6*1225", "612#1215", "20*1215"], ["612#ALGC", "10*1245", "6*1245", "612#1240", "20*1240"], ["612#ALGC", "40*1020", "40*1020", "612#1015", "20*1015"], ["ALPE+장섬유", "100*750", "100*750", "장섬유750", "35*745"], ["309#ALGC", "10*1020", "6*1020", "309#1015", "20*1015"], ["612#ALGC", "10*1020", "6*1020", "612#1015", "20*1015"], ["612#ALGC", "10*1030", "6*1020", "612#1025", "20*1025"]];
async function ensureRecipeTab(sess) {
  if (tabEnsured(RECIPE_TAB)) return;
  const sheets = sheetsClient(sess);
  if (!(await getSheetsMeta(sess)).find(x => x.properties.title === RECIPE_TAB)) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: RECIPE_TAB } } }] } });
    sheetMetaCache.delete(sess.email || '');
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${RECIPE_TAB}!A1:E${RECIPE_SEED.length + 1}`, valueInputOption: 'USER_ENTERED',
      requestBody: { values: [['품목','제품규격','알루미늄규격','유리섬유규격','필름규격'], ...RECIPE_SEED] } });
  }
  ensuredTabs.set(RECIPE_TAB, Date.now());
}
app.get('/api/recipes', requireAuth, async (req, res) => {
  try {
    await ensureRecipeTab(req.session);
    const v = await readRange(req.session, `${RECIPE_TAB}!A2:E500`);
    const rows = v.map((r, i) => ({ 품목: r[0] || '', 제품규격: r[1] || '', 알루미늄규격: r[2] || '', 유리섬유규격: r[3] || '', 필름규격: r[4] || '', _sheetRow: i + 2 })).filter(r => r['품목']);
    res.json({ ok: true, rows });
  } catch (e) { res.status(502).json({ ok: false, error: '레시피를 읽지 못했습니다: ' + e.message }); }
});

// ---- 공통 헬퍼 (작업지시·라지성적서·입출고구분) ----
const numVal = v => Number(String(v ?? '').replace(/,/g, '')) || 0;
function todayKST() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()); }
async function sheetIdOf(sess, tab) {
  const sh = (await getSheetsMeta(sess)).find(x => x.properties.title === tab);
  return sh ? sh.properties.sheetId : null;
}
async function ensureTab(sess, tab, headers) {
  let id = await sheetIdOf(sess, tab);
  if (id == null) {
    const sheets = sheetsClient(sess);
    const r = await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] } });
    sheetMetaCache.delete(sess.email || '');
    if (headers) await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${tab}!A1:${col(headers.length)}1`, valueInputOption: 'USER_ENTERED', requestBody: { values: [headers] } });
    id = r.data.replies?.[0]?.addSheet?.properties?.sheetId ?? await sheetIdOf(sess, tab);
  }
  return id;
}
async function writeRow(sess, tab, row, values) {
  await sheetsClient(sess).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${tab}!A${row}:${col(values.length)}${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [values] } });
}

// ---- 입고·출고구분 연동 ----
// 입고구분/출고구분 탭: A열 구분 목록, B열부터 품목(그룹)별 규격 열(헤더=품목명).
// 탭이 없거나 비어 있으면 기존 기본값으로 폴백한다. 시트에서 수정하면 ERP에 그대로 반영된다.
const CATEGORY_FALLBACK = {
  in: { categories: ['알루미늄', '유리섬유', '필름', '알루미늄2', '필름2', '기타', '기타2'], specs: {} },
  out: { categories: ['612#ALGCPE','612#ALGC','611#ALGC','ALPE','118#1220','118#1020','612#ALGC(무광)','ALPE+장섬유','612-10(H/T)','618-10','430#SRC','양면테이프','기타','140#PVC/ORG','309#ALGC','알루미늄','AAF(HT)Tape','612-10(A/C)수성','612#A/F Tape','126#','DKGF001DGLASS(벽산)','Glass tape','132#H','유리섬유','612#ALGCPE(무광)','SAMPLE','612#A/Ftape(난연)','75*50','ALGCAL','T132','612#A/FTape(난연)','612#ALGC(SJ작업용)','필름','DKH-527','ALGCAL+양면테이프','세라믹포(ceramic texttile)','부직포+양면테이프'], specs: {} },
};
function parseCategoryTab(values) {
  if (!values || !values.length) return null;
  const categories = values.slice(1).map(r => String(r[0] || '').trim()).filter(Boolean);
  const specs = {};
  (values[0] || []).slice(1).forEach((h, j) => {
    const name = String(h || '').trim(); if (!name) return;
    specs[name] = values.slice(1).map(r => String(r[j + 1] || '').trim()).filter(Boolean);
  });
  if (!categories.length && !Object.keys(specs).length) return null;
  // 규격 열 헤더(그룹명)도 품목 선택지에 포함한다 (예: 테이프, 유리섬유 그룹)
  const merged = [...categories];
  Object.keys(specs).forEach(k => { if (!merged.includes(k)) merged.push(k); });
  return { categories: merged, specs };
}
app.get('/api/categories', requireAuth, async (req, res) => {
  const out = {};
  for (const [key, tab] of [['in', '입고구분'], ['out', '출고구분']]) {
    try {
      const v = await readRange(req.session, `${tab}!A1:AZ200`);
      out[key] = parseCategoryTab(v) || CATEGORY_FALLBACK[key];
      out[key].source = parseCategoryTab(v) ? 'sheet' : 'fallback';
    } catch { out[key] = { ...CATEGORY_FALLBACK[key], source: 'fallback' }; }
  }
  res.json({ ok: true, ...out });
});


async function updateCategoryTab(sess, type, method, category, spec) {
  const tab = type === 'in' ? '입고구분' : '출고구분';
  await ensureTab(sess, tab, null);
  const values = await readRange(sess, `${tab}!A1:AZ500`, { fresh: true });
  const data = parseCategoryTab(values) || { categories: [...CATEGORY_FALLBACK[type].categories], specs: {} };
  data.categories = [...(data.categories || [])]; data.specs = { ...(data.specs || {}) };
  if (spec) {
    const specs = [...(data.specs[category] || [])];
    if (method === 'POST') {
      if (!data.categories.includes(category)) data.categories.push(category);
      if (specs.includes(spec)) throw new Error('이미 있는 규격입니다.');
      specs.push(spec); data.specs[category] = specs;
    } else {
      if (!specs.includes(spec)) throw new Error('규격을 찾지 못했습니다.');
      data.specs[category] = specs.filter(v => v !== spec);
    }
  } else if (method === 'POST') {
    if (data.categories.includes(category)) throw new Error('이미 있는 구분입니다.');
    data.categories.push(category);
    if (!data.specs[category]) data.specs[category] = [];
  } else {
    if (!data.categories.includes(category) && !data.specs[category]) throw new Error('구분을 찾지 못했습니다.');
    data.categories = data.categories.filter(v => v !== category);
    delete data.specs[category];
  }
  const specNames = Object.keys(data.specs);
  const max = Math.max(data.categories.length, ...specNames.map(n => data.specs[n].length), 0);
  const out = [[type === 'in' ? '입고 구분' : '출고 구분', ...specNames]];
  for (let i = 0; i < max; i++) out.push([data.categories[i] || '', ...specNames.map(n => data.specs[n][i] || '')]);
  const width = Math.max(...out.map(v => v.length));
  await sheetsClient(sess).spreadsheets.values.clear({ spreadsheetId: SHEET_ID, range: `${tab}!A1:AZ500` });
  await sheetsClient(sess).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${tab}!A1:${col(width)}${out.length}`, valueInputOption: 'USER_ENTERED', requestBody: { values: out } });
  return data;
}
for (const method of ['post', 'delete']) {
  app[method]('/api/categories', requireAuth, async (req, res) => {
    const type = req.body.type, category = String(req.body.category || '').trim(), spec = String(req.body.spec || '').trim();
    if (!['in', 'out'].includes(type) || !category) return res.status(400).json({ ok: false, error: '입고·출고 구분과 항목을 입력하세요.' });
    try {
      const data = await updateCategoryTab(req.session, type, method.toUpperCase(), category, spec);
      res.json({ ok: true, [type]: data });
    } catch (e) { res.status(502).json({ ok: false, error: e.message }); }
  });
}

// ---- 작업지시 ----
// 저장: '작업지시' 탭 기존 구조(A 거래처명 B 날짜 C 품명 D 규격 E 수량 F 납기일 G 출고일 H 비고, 3행 헤더, 4행부터 데이터)를
// 그대로 쓰고 I 번호 J 생산수량 K 상태 L 세분화규격을 뒤에 붙인다. 기존 헤더는 건드리지 않는다.
// 세분화규격은 작업 참고사항이라 생산 입력 자동 채움(규격)에는 쓰지 않고 표시만 한다.
const WO_TAB = '작업지시';
const WO_FIRST_ROW = 4;
async function ensureWoTab(sess) {
  if (tabEnsured(WO_TAB)) return;
  await ensureTab(sess, WO_TAB, null);
  const head = (await readRange(sess, `${WO_TAB}!A3:L3`))[0] || [];
  const defaults = ['거래처명','날짜','품명','규격','수량','납기일','출고일','비고','번호','생산수량','상태','세분화규격'];
  if (defaults.some((d, i) => !head[i])) {
    const merged = defaults.map((d, i) => head[i] || d);
    await sheetsClient(sess).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${WO_TAB}!A3:L3`, valueInputOption: 'USER_ENTERED', requestBody: { values: [merged] } });
  }
  ensuredTabs.set(WO_TAB, Date.now());
}
function woStatus(o, machines = []) {
  if (o['상태'] === '보류' || o['상태'] === '출고완료') return o['상태'];
  if (o['출고일']) return '출고완료';
  if (numVal(o['계획수량']) > 0 && numVal(o['생산수량']) >= numVal(o['계획수량'])) return '작업완료';
  if (numVal(o['생산수량']) > 0 || machines.length) return '작업중';
  return '대기';
}
async function readWorkOrders(sess, opts = {}) {
  await ensureWoTab(sess);
  const v = await readRange(sess, `${WO_TAB}!A${WO_FIRST_ROW}:L1000`, opts);
  const machineMap = new Map();
  if (opts.withMachines) {
    await Promise.all(Object.entries(MACHINES).map(async ([machine, m]) => {
      const values = await readRange(sess, `${m.tab}!${col(m.woCol)}${m.firstRow}:${col(m.woCol)}1000`, opts).catch(() => []);
      values.forEach(r => {
        const number = String(r[0] || '').trim();
        if (!number) return;
        if (!machineMap.has(number)) machineMap.set(number, new Set());
        machineMap.get(number).add(machine + '호기');
      });
    }));
  }
  return v.map((r, i) => {
    const o = { 거래처: r[0] || '', 등록일: r[1] || '', 제품: r[2] || '', 규격: r[3] || '', 계획수량: r[4] || '', 납품일자: r[5] || '', 출고일: r[6] || '', 비고: r[7] || '', 번호: r[8] || '', 생산수량: r[9] || '', 상태: r[10] || '', 세분화규격: r[11] || '', _sheetRow: i + WO_FIRST_ROW };
    o['작업호기'] = [...(machineMap.get(o['번호']) || [])].sort();
    o['상태'] = woStatus(o, o['작업호기']);
    return o;
  }).filter(o => o['번호'] || o['거래처']);
}
async function findWorkOrder(sess, number) {
  if (!number) return null;
  // 다른 사용자가 맨 위에 행을 넣었을 수 있어 행 번호는 최신 값으로 찾는다
  const rows = await readWorkOrders(sess, { fresh: true });
  return rows.find(o => o['번호'] === number) || null;
}
// 생산수량 증감 + 상태 자동 전환 (계획 채우면 작업완료, 줄면 작업중으로 복귀. 출고완료·보류는 유지)
async function adjustWorkOrderQty(sess, number, delta) {
  if (!number || !delta) return null;
  const o = await findWorkOrder(sess, number);
  if (!o) return null;
  const qty = Math.max(0, numVal(o['생산수량']) + delta);
  let status = o['상태'];
  if (status !== '출고완료' && status !== '보류')
    status = (numVal(o['계획수량']) > 0 && qty >= numVal(o['계획수량'])) ? '작업완료' : (qty > 0 ? '작업중' : '대기');
  // 생산수량(J)·상태(K)는 붙어 있어 한 번에 쓴다
  await sheetsClient(sess).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${WO_TAB}!J${o._sheetRow}:K${o._sheetRow}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[qty, status]] } });
  return { ...o, 생산수량: qty, 상태: status };
}
async function completeWorkOrderShipment(sess, number, date) {
  if (!number) return null;
  const o = await findWorkOrder(sess, number);
  if (!o) return null;
  await sheetsClient(sess).spreadsheets.values.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { valueInputOption: 'USER_ENTERED', data: [
    { range: `${WO_TAB}!G${o._sheetRow}`, values: [[date || todayKST()]] },
    { range: `${WO_TAB}!K${o._sheetRow}`, values: [['출고완료']] },
  ] } });
  return { ...o, 출고일: date || todayKST(), 상태: '출고완료' };
}
app.get('/api/workorders', requireAuth, async (req, res) => {
  try { res.json({ ok: true, rows: await readWorkOrders(req.session, { withMachines: true }) }); }
  catch (e) { res.status(502).json({ ok: false, error: '작업지시를 읽지 못했습니다: ' + e.message }); }
});
app.post('/api/workorders', requireAuth, async (req, res) => {
  const b = req.body;
  if (!b['거래처'] || !b['제품'] || !b['규격']) return res.status(400).json({ ok: false, error: '거래처·제품·규격은 필수입니다.' });
  try {
    await ensureWoTab(req.session);
    // 번호 부여에는 번호 열(I)만 최신으로 읽으면 된다 (전체 목록 재조회 없음)
    const nums = await readRange(req.session, `${WO_TAB}!I${WO_FIRST_ROW}:I1000`, { fresh: true });
    const ymd = todayKST().replace(/-/g, '').slice(2);
    const prefix = `WO-${ymd}-`;
    const seq = nums.map(r => String(r[0] || '')).filter(n => n.startsWith(prefix)).reduce((mx, n) => Math.max(mx, Number(n.slice(prefix.length)) || 0), 0) + 1;
    const number = prefix + String(seq).padStart(2, '0');
    const status = ['대기', '보류'].includes(b['상태']) ? b['상태'] : '대기';
    await insertRowWithValues(req.session, WO_TAB, WO_FIRST_ROW, [b['거래처'], todayKST(), b['제품'], b['규격'], b['계획수량'] || '', b['납품일자'] || '', '', b['비고'] || '', number, 0, status, b['세분화규격'] || '']);
    res.json({ ok: true, 번호: number, row: WO_FIRST_ROW });
  } catch (e) { res.status(502).json({ ok: false, error: '작업지시를 저장하지 못했습니다: ' + e.message }); }
});
app.put('/api/workorders/:row', requireAuth, async (req, res) => {
  const b = req.body, row = Number(req.params.row);
  if (!Number.isInteger(row) || row < WO_FIRST_ROW) return res.status(400).json({ ok: false, error: '수정할 행이 올바르지 않습니다.' });
  if (!b['거래처'] || !b['제품'] || !b['규격']) return res.status(400).json({ ok: false, error: '거래처·제품·규격은 필수입니다.' });
  try {
    const cur = (await readRange(req.session, `${WO_TAB}!A${row}:L${row}`, { fresh: true }))[0] || [];
    await writeRow(req.session, WO_TAB, row, [b['거래처'], cur[1] || todayKST(), b['제품'], b['규격'], b['계획수량'] ?? cur[4] ?? '', b['납품일자'] ?? cur[5] ?? '', cur[6] || '', b['비고'] ?? cur[7] ?? '', cur[8] || '', cur[9] || 0, cur[10] || '대기', b['세분화규격'] ?? cur[11] ?? '']);
    res.json({ ok: true, row });
  } catch (e) { res.status(502).json({ ok: false, error: '작업지시를 수정하지 못했습니다: ' + e.message }); }
});
app.delete('/api/workorders/:row', requireAuth, async (req, res) => {
  const row = Number(req.params.row);
  if (!Number.isInteger(row) || row < WO_FIRST_ROW) return res.status(400).json({ ok: false, error: '삭제할 행이 올바르지 않습니다.' });
  try { await deleteSheetRow(req.session, WO_TAB, row); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ ok: false, error: '작업지시를 삭제하지 못했습니다: ' + e.message }); }
});

// ---- 라지성적서 ----
// 저장: ERP 전용 '성적서' 탭 (없으면 자동 생성). 한 건씩 기록하고 다시 열어 인쇄할 수 있다.
const RAJI_TAB = '성적서';
const RAJI_HEADERS = ['ID','출고일','규격','작업지시번호','상태','생산량','Lot범위','불량','측정값','체크리스트작성','성적서작성','수정일'];
async function readRajiRecords(sess, opts = {}) {
  await ensureTab(sess, RAJI_TAB, RAJI_HEADERS);
  const v = await readRange(sess, `${RAJI_TAB}!A2:L1000`, opts);
  const parse = s => { try { return JSON.parse(s || 'null'); } catch { return null; } };
  return v.map((r, i) => ({
    id: r[0] || '', 출고일: r[1] || '', 규격: r[2] || '', 작업지시번호: r[3] || '', 상태: r[4] || '', 생산량: r[5] || '',
    lotRanges: parse(r[6]) || [], defects: parse(r[7]) || [], measures: parse(r[8]) || {},
    체크리스트작성: r[9] === 'Y', 성적서작성: r[10] === 'Y', 수정일: r[11] || '', _sheetRow: i + 2,
  })).filter(r => r.id);
}
app.get('/api/raji', requireAuth, async (req, res) => {
  try {
    const records = await readRajiRecords(req.session);
    const today = todayKST();
    // 오늘 생산 중: 라지 2차(ALGCPE, 1차 제외)만
    const todayRows = [];
    for (const m of Object.values(MACHINES)) {
      try {
        const v = await readRange(req.session, `${m.tab}!A${m.firstRow}:${col(m.woCol)}${m.firstRow + 200}`);
        const headers = prodHeaders(m);
        v.forEach((r, i) => {
          const o = {}; headers.forEach((h, j) => o[h] = r[j] || '');
          o['작업지시번호'] = r[m.woCol - 1] || '';
          if (String(o['날짜']).slice(0, 10) === today && o['거래처'] === '라지' && /ALGCPE/.test(o['품목']) && !/1차/.test(o['품목']))
            todayRows.push({ 설비: m.tab, 날짜: o['날짜'], 거래처: o['거래처'], 품목: o['품목'], 규격: o['규격'], 생산량: o['생산량'], 작업지시번호: o['작업지시번호'], _sheetRow: m.firstRow + i });
        });
      } catch { /* 호기 탭 읽기 실패는 건너뜀 */ }
    }
    // 최근 출고 건 후보: 라지 출고 내역
    let shipments = [];
    try {
      const v = await readRange(req.session, '출고!A3:H2000');
      shipments = v.map((r, i) => ({ 날짜: r[0] || '', 거래처: r[1] || '', 품목: r[2] || '', 규격: r[3] || '', 수량: r[4] || '', 비고: r[5] || '', 작업지시번호: r[7] || '', _sheetRow: i + 3 }))
        .filter(r => r['거래처'] === '라지' && r['날짜']);
    } catch { /* 출고 탭 없음 */ }
    let orders = [];
    try { orders = (await readWorkOrders(req.session)).filter(o => o['거래처'] === '라지'); } catch { /* 작업지시 없음 */ }
    res.json({ ok: true, today: todayRows, records, shipments, orders });
  } catch (e) { res.status(502).json({ ok: false, error: '라지성적서를 읽지 못했습니다: ' + e.message }); }
});
app.post('/api/raji', requireAuth, async (req, res) => {
  const b = req.body;
  if (!b['규격']) return res.status(400).json({ ok: false, error: '규격은 필수입니다.' });
  try {
    const records = await readRajiRecords(req.session, { fresh: true });
    const id = b.id || `RJ-${todayKST().replace(/-/g, '')}-${String(records.length + 1).padStart(2, '0')}`;
    const lotRanges = Array.isArray(b.lotRanges) ? b.lotRanges.filter(Boolean) : [];
    const defects = Array.isArray(b.defects) ? b.defects.filter(d => d && (d.lot || d.내용)) : [];
    const measures = b.measures || {};
    const hasMeasure = ['al', 'gc', 'weight'].some(k => (measures[k] || []).some(v => String(v ?? '').trim() !== ''));
    const values = [id, b['출고일'] || todayKST(), b['규격'], b['작업지시번호'] || '', b['상태'] || '생산완료', b['생산량'] || '',
      JSON.stringify(lotRanges), JSON.stringify(defects), JSON.stringify(measures),
      lotRanges.length ? 'Y' : '', hasMeasure ? 'Y' : '', todayKST()];
    const found = records.find(r => r.id === id);
    if (found) await writeRow(req.session, RAJI_TAB, found._sheetRow, values);
    else { await insertRowWithValues(req.session, RAJI_TAB, 2, values); }
    res.json({ ok: true, id });
  } catch (e) { res.status(502).json({ ok: false, error: '성적서를 저장하지 못했습니다: ' + e.message }); }
});

app.get('/api/health', async (req, res) => res.json({ ok: true, configured: configured(), sheetId: SHEET_ID, allowedDomain: ALLOWED_DOMAIN, databaseConfigured: !!db.DATABASE_URL, dbMode: await db.dbReady().catch(() => false) }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
if (require.main === module) app.listen(PORT, () => console.log(`SJ테크 ERP listening on ${PORT} (configured=${configured()}, domain=${ALLOWED_DOMAIN})`));
module.exports = app;
