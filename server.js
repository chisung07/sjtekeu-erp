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
app.get('/auth/google', (req, res) => {
  if (!configured()) return res.status(503).send('Google 로그인이 아직 설정되지 않았습니다. 관리자가 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / BASE_URL을 설정해야 합니다.');
  const state = crypto.randomBytes(16).toString('hex');
  const url = oauthClient().generateAuthUrl({
    access_type: 'offline', prompt: 'consent select_account', state, // consent를 넣어야 매번 refresh token을 받아 1시간 뒤에도 로그인이 유지됨
    scope: ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/spreadsheets'],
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
    if (!p.email_verified || !ALLOWED_DOMAINS.includes(domain)) {
      return res.status(403).send(`허용되지 않은 계정입니다 (${email}). Google 계정(@${ALLOWED_DOMAINS.join(', @')})으로 로그인해야 합니다.`);
    }
    const cookie = encryptSession({ email, name: p.name || email, accessToken: tokens.access_token, refreshToken: tokens.refresh_token || null, expiresAt: tokens.expiry_date || null });
    res.setHeader('Set-Cookie', `erp_sid=${cookie}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 86400}${BASE_URL ? '; Secure' : ''}`);
    res.redirect('/');
  } catch (e) { console.error(e); res.status(500).send('로그인 처리 중 오류가 발생했습니다: ' + e.message); }
});
app.get('/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'erp_sid=; HttpOnly; Path=/; Max-Age=0');
  res.redirect('/');
});
app.get('/api/me', (req, res) => {
  const s = getSession(req);
  res.json({ ok: true, configured: configured(), loggedIn: !!s, email: s ? s.email : null, name: s ? s.name : null, allowedDomain: ALLOWED_DOMAIN });
});
app.get('/api/config', (req, res) => res.json({ ok: true, configured: configured(), allowedDomain: ALLOWED_DOMAIN, sheetId: SHEET_ID, baseUrl: BASE_URL || null }));

// ---- Sheets ----
function sheetsClient(sess) {
  const client = oauthClient(); client.setCredentials({ access_token: sess.accessToken, refresh_token: sess.refreshToken });
  return google.sheets({ version: 'v4', auth: client });
}
async function readRange(sess, range) {
  const r = await sheetsClient(sess).spreadsheets.values.get({ spreadsheetId: SHEET_ID, range });
  return r.data.values || [];
}
function col(n) { let s = ''; while (n > 0) { n -= 1; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); } return s; }

const MACHINES = {
  '2': { tab: '2호기', firstRow: 5, ncols: 15, qtyCol: 11, noteCol: 12, workTab: '2호기 데이터', workFirstRow: 3, workCols: 8, workFields: ['알루미늄', '유리섬유', '리와인더'] },
  '5': { tab: '5호기', firstRow: 4, ncols: 17, qtyCol: 11, noteCol: 13, workTab: '5호기데이터', workFirstRow: 3, workCols: 11, workFields: ['알루미늄', '유리섬유', '리와인더', '프레스', '히터온도', '보조온도'] },
  '3': { tab: '3호기', firstRow: 4, ncols: 22, qtyCol: 15, noteCol: 16, workTab: '3호기데이터', workFirstRow: 3, workCols: 10, workFields: ['알루미늄', '리와인더', '리와인더스피드', '온도1', '온도2'] },
};
function parseLists(values) {
  const names = ['거래처', '품목', '제품규격', '알루미늄거래처', '유리섬유거래처', '필름거래처', '필름2거래처', '알루미늄규격', '유리섬유규격', '필름규격', '필름2규격'];
  const out = {}; names.forEach((n, i) => out[n] = []);
  (values || []).slice(1).forEach(r => r.forEach((v, i) => { if (v && String(v).trim() && names[i]) out[names[i]].push(String(v).trim()); }));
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
const LIST_COLS = { '거래처':1,'품목':2,'제품규격':3,'알루미늄거래처':4,'유리섬유거래처':5,'필름거래처':6,'필름2거래처':7,'알루미늄규격':8,'유리섬유규격':9,'필름규격':10,'필름2규격':11 };
app.post('/api/lists', requireAuth, async (req, res) => {
  const colIdx = LIST_COLS[req.body.category], value = String(req.body.value || '').trim();
  if (!colIdx || !value) return res.status(400).json({ ok: false, error: '구분과 항목을 입력하세요.' });
  try {
    const letter = col(colIdx);
    const v = await readRange(req.session, `입력목록!${letter}2:${letter}200`);
    if (v.some(r => String(r[0] || '').trim() === value)) return res.status(400).json({ ok: false, error: '이미 있는 항목입니다.' });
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
    const v = await readRange(req.session, `입력목록!${letter}2:${letter}200`);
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
    const v = await readRange(req.session, `${m.tab}!A${m.firstRow}:${col(m.ncols)}${m.firstRow + 2000}`);
    const headers = prodHeaders(m);
    const rows = rowsToObjects(v.filter(r => r[0]), headers).map(o => ({ ...o, _sheetRow: m.firstRow + o._row }));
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
    const sheets = sheetsClient(req.session);
    const sheetId = (await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID })).data.sheets.find(s => s.properties.title === m.tab).properties.sheetId;
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: m.firstRow - 1, endIndex: m.firstRow }, inheritFromBefore: false } }] } });
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.tab}!A${m.firstRow}:${col(m.ncols)}${m.firstRow}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [values] } });
    res.json({ ok: true, row: m.firstRow, note: '시트 맨 위에 행이 추가됐습니다. 생산량은 목록에서 따로 입력하세요.' });
  } catch (e) { res.status(502).json({ ok: false, error: '시트에 저장하지 못했습니다: ' + e.message }); }
});
// ---- BOM 자재 차감 ----
// 생산량(M)만큼 사용한 자재 규격 재고에서 차감한다. 차감 내역은 'BOM차감' 탭에 기록하고,
// 재고 화면에서 시트 재고 - BOM차감 합계 = 실재고로 표시한다. (재고 탭 수식은 건드리지 않음)
const BOM_TAB = 'BOM차감';
const BOM_HEADERS = ['날짜','설비','작업일보행','자재구분','규격','차감량','비고'];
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
  const sheets = sheetsClient(sess);
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  if (!meta.data.sheets.find(x => x.properties.title === BOM_TAB)) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: BOM_TAB } } }] } });
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${BOM_TAB}!A1:G1`, valueInputOption: 'USER_ENTERED', requestBody: { values: [BOM_HEADERS] } });
  }
}
async function bomLog(sess, machineName, sheetRow, materials, delta, note) {
  if (!delta || !materials.length) return [];
  await ensureBomTab(sess);
  const today = new Date().toISOString().slice(0, 10);
  const values = materials.map(x => [today, machineName, sheetRow, x.cat, x.spec, delta, note || '생산량만큼 자동차감']);
  await sheetsClient(sess).spreadsheets.values.append({ spreadsheetId: SHEET_ID, range: `${BOM_TAB}!A:G`, valueInputOption: 'USER_ENTERED', requestBody: { values } });
  return values.map(v => ({ category: v[3], spec: v[4], qty: delta }));
}
async function readProdRow(sess, m, row) {
  const cur = (await sheetsClient(sess).spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${m.tab}!A${row}:${col(m.ncols)}${row}` })).data.values?.[0] || [];
  const obj = {}; prodHeaders(m).forEach((h, i) => obj[h] = cur[i] || '');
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
    const deducted = await bomLog(req.session, m.tab, row, bomMaterials(m, obj), delta);
    res.json({ ok: true, bom: deducted });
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
    const cur = (await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${m.tab}!A${row}:${col(m.ncols)}${row}` })).data.values?.[0] || [];
    const headers = prodHeaders(m);
    const values = headers.map((h, i) => h === '생산Lot' ? '' : (['생산량','비고'].includes(h) ? (cur[i] || '') : (b[h] ?? cur[i] ?? '')));
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.tab}!A${row}:${col(m.ncols)}${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [values] } });
    // 자재 규격이 바뀌었고 생산량이 있으면 BOM 차감을 옛 규격에서 되돌리고 새 규격에 적용
    const qtyNow = Number(String(cur[m.qtyCol - 1] || '').replace(/,/g, '')) || 0;
    if (qtyNow) {
      const oldObj = {}; headers.forEach((h, i) => oldObj[h] = cur[i] || '');
      const newObj = {}; headers.forEach((h, i) => newObj[h] = values[i] || '');
      const oldM = bomMaterials(m, oldObj), newM = bomMaterials(m, newObj);
      if (JSON.stringify(oldM) !== JSON.stringify(newM)) {
        await bomLog(req.session, m.tab, row, oldM, -qtyNow, '수정으로 차감 되돌림');
        await bomLog(req.session, m.tab, row, newM, qtyNow, '수정으로 재차감');
      }
    }
    res.json({ ok: true, row });
  } catch (e) { res.status(502).json({ ok: false, error: '수정하지 못했습니다: ' + e.message }); }
});
app.get('/api/workdata', requireAuth, async (req, res) => {
  const m = MACHINES[req.query.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  try {
    const v = await readRange(req.session, `${m.workTab}!A${m.workFirstRow}:${col(m.workCols)}${m.workFirstRow + 2000}`);
    const headers = ['날짜', '거래처', '품목', '규격', ...m.workFields, '비고'];
    const rows = rowsToObjects(v.filter(r => r[0]), headers).map(o => ({ ...o, _sheetRow: m.workFirstRow + o._row }));
    res.json({ ok: true, machine: req.query.machine, fields: m.workFields, rows });
  } catch (e) { res.status(502).json({ ok: false, error: '작업데이터를 읽지 못했습니다: ' + e.message }); }
});
app.post('/api/workdata', requireAuth, async (req, res) => {
  const m = MACHINES[req.body.machine]; if (!m) return res.status(400).json({ ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
  const b = req.body;
  if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return res.status(400).json({ ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
  const headers = ['날짜', '거래처', '품목', '규격', ...m.workFields, '비고'];
  const values = headers.map(h => b[h] || '');
  try {
    const sheets = sheetsClient(req.session);
    const sheetId = (await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID })).data.sheets.find(s => s.properties.title === m.workTab).properties.sheetId;
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: m.workFirstRow - 1, endIndex: m.workFirstRow }, inheritFromBefore: false } }] } });
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.workTab}!A${m.workFirstRow}:${col(m.workCols)}${m.workFirstRow}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [values] } });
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
    const cur = (await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${m.workTab}!A${row}:${col(m.workCols)}${row}` })).data.values?.[0] || [];
    const headers = ['날짜','거래처','품목','규격', ...m.workFields, '비고'];
    const values = headers.map((h, i) => h === '비고' ? (cur[i] || '') : (b[h] ?? cur[i] ?? ''));
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${m.workTab}!A${row}:${col(m.workCols)}${row}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [values] } });
    res.json({ ok: true, row });
  } catch (e) { res.status(502).json({ ok: false, error: '수정하지 못했습니다: ' + e.message }); }
});
app.get('/api/movements', requireAuth, async (req, res) => {
  const tab = req.query.type === 'out' ? '출고' : '입고';
  try {
    const v = await readRange(req.session, `${tab}!A3:G2000`); // 1행 제목, 2행 헤더, 3행부터 데이터
    const rows = v.map((r, i) => ({ 날짜: r[0] || '', 거래처: r[1] || '', 품목: r[2] || '', 규격: r[3] || '', 수량: r[4] || '', 비고: r[5] || '', 작업상태: r[6] || '', _sheetRow: i + 3 }))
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
    const sheets = sheetsClient(req.session);
    const sheetId = (await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID })).data.sheets.find(s => s.properties.title === tab).properties.sheetId;
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: 2, endIndex: 3 }, inheritFromBefore: false } }] } });
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${tab}!A3:G3`, valueInputOption: 'USER_ENTERED', requestBody: { values: [[b['날짜'], b['거래처'] || '', b['품목'], b['규격'], b['수량'], b['비고'] || '', b['작업상태'] || '']] } });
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
    const cur = (await sheetsClient(req.session).spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${tab}!A${row}:G${row}` })).data.values?.[0] || [];
    await sheetsClient(req.session).spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${tab}!A${row}:G${row}`, valueInputOption: 'USER_ENTERED',
      requestBody: { values: [[b['날짜'], b['거래처'] || '', b['품목'], b['규격'], b['수량'], b['비고'] ?? cur[5] ?? '', cur[6] || '']] } });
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
      items.forEach(x => { x.bomQty = sums[x.category + '|' + x.spec] || 0; x.stock = x.sheetStock - x.bomQty; x.negative = x.stock < 0; });
    } catch { /* BOM차감 탭 없음 */ }
    res.json({ ok: true, items, negativeCount: items.filter(x => x.negative).length });
  } catch (e) { res.status(502).json({ ok: false, error: '재고를 읽지 못했습니다: ' + e.message }); }
});
// ---- 설비점검 (작업일보 시트 '설비점검' 탭, 없으면 자동 생성) ----
const INSP_TAB = '설비점검';
const INSP_HEADERS = ['날짜','설비','점검항목','상태','비고'];
async function ensureInspTab(sess) {
  const sheets = sheetsClient(sess);
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  const found = meta.data.sheets.find(x => x.properties.title === INSP_TAB);
  if (!found) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: INSP_TAB } } }] } });
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${INSP_TAB}!A1:E1`, valueInputOption: 'USER_ENTERED', requestBody: { values: [INSP_HEADERS] } });
    return (await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID })).data.sheets.find(x => x.properties.title === INSP_TAB).properties.sheetId;
  }
  return found.properties.sheetId;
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
    const sheets = sheetsClient(req.session);
    const sheetId = await ensureInspTab(req.session);
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 2 }, inheritFromBefore: false } }] } });
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${INSP_TAB}!A2:E2`, valueInputOption: 'USER_ENTERED', requestBody: { values: [INSP_HEADERS.map(h => b[h] || '')] } });
    res.json({ ok: true, row: 2 });
  } catch (e) { res.status(502).json({ ok: false, error: '설비점검을 저장하지 못했습니다: ' + e.message }); }
});
app.put('/api/inspection/:row', requireAuth, async (req, res) => {
  const b = req.body, row = Number(req.params.row);
  if (!Number.isInteger(row) || row < 2) return res.status(400).json({ ok: false, error: '수정할 행이 올바르지 않습니다.' });
  if (!b['날짜'] || !b['설비'] || !b['점검항목']) return res.status(400).json({ ok: false, error: '날짜·설비·점검항목은 필수입니다.' });
  try {
    await ensureInspTab(req.session);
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
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  const sh = meta.data.sheets.find(x => x.properties.title === tab);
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
    if (qty) await bomLog(req.session, m.tab, row, bomMaterials(m, obj), -qty, '작업일보 삭제 - 차감 되돌림');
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
app.get('/api/health', (req, res) => res.json({ ok: true, configured: configured(), sheetId: SHEET_ID, allowedDomain: ALLOWED_DOMAIN }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
if (require.main === module) app.listen(PORT, () => console.log(`SJ테크 ERP listening on ${PORT} (configured=${configured()}, domain=${ALLOWED_DOMAIN})`));
module.exports = app;
