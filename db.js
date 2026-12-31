/* SJ테크 ERP - Neon Postgres 우선 저장 + Google Sheets 양방향 동기화
 * DATABASE_URL이 있고 이관이 끝나면 화면 API는 DB에서 읽고 쓴다.
 * DATABASE_URL이 없거나 이관 전이면 server.js의 기존 시트 방식이 그대로 동작한다.
 * 시트 동기화는 서비스 계정으로만 한다. 원본 26작업일보는 절대 사용하지 않는다.
 */
const crypto = require('crypto');
const { google } = require('googleapis');

const SHEET_ID = process.env.SHEET_ID || '1gK7jhNtdEf-o-uX4rYlfSEMD5cBu9zd3K37hQMrIM-o';
const ORIGINAL_SHEET_ID = '1UvXNO14z3Cq4NwoIsqwq6O0-jVks2Fk6StRp8dhaqcU';
if (SHEET_ID === ORIGINAL_SHEET_ID) throw new Error('원본 26작업일보 시트는 동기화 대상으로 사용할 수 없습니다.');
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL_NON_POOLING || '';
const ID_COL = 27; // AA열 숨은 ID

let pool = null;
function getPool() {
  if (!DATABASE_URL) return null;
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: DATABASE_URL, max: 3, ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false } });
  }
  return pool;
}
const q = (text, params) => getPool().query(text, params);
const numVal = v => Number(String(v ?? '').replace(/,/g, '')) || 0;
const todayKST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const newId = () => crypto.randomUUID();
function col(n) { let s = ''; while (n > 0) { n -= 1; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); } return s; }
function norm(v) {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).filter(k => k !== '_prodId').sort().map(k => [k, norm(v[k])]));
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'Y' : '';
  return String(v).trim();
}
const sameData = (a, b) => JSON.stringify(norm(a || {})) === JSON.stringify(norm(b || {}));

const RECORD_TABLES = ['workorders', 'production_records', 'workdata_records', 'movements', 'inventory_items', 'inspections', 'master_lists', 'recipes', 'categories', 'raji_records', 'bom_deductions'];
let schemaPromise = null;
async function ensureSchema() {
  if (!DATABASE_URL) return false;
  if (!schemaPromise) {
    schemaPromise = (async () => {
      // 콜드 스타트 때 테이블 확인 쿼리를 한 번에 보내 첫 화면 지연을 줄인다.
      const ddl = RECORD_TABLES.map(t => `CREATE TABLE IF NOT EXISTS ${t} (
          id TEXT PRIMARY KEY, dataset TEXT NOT NULL, machine TEXT, record_type TEXT,
          sheet_tab TEXT, sheet_row INTEGER, data JSONB NOT NULL DEFAULT '{}'::jsonb,
          version INTEGER NOT NULL DEFAULT 1, deleted_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
        CREATE INDEX IF NOT EXISTS ${t}_dataset_row_idx ON ${t} (dataset, sheet_row);`).join('\n')
        + `CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS sync_snapshots (dataset TEXT NOT NULL, record_id TEXT NOT NULL, sheet_tab TEXT, sheet_row INTEGER, data JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (dataset, record_id));
        CREATE TABLE IF NOT EXISTS sync_conflicts (id BIGSERIAL PRIMARY KEY, dataset TEXT NOT NULL, record_id TEXT NOT NULL, db_data JSONB, sheet_data JSONB, snapshot_data JSONB, status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), resolved_at TIMESTAMPTZ);
        CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, name TEXT, last_login_at TIMESTAMPTZ);
        CREATE TABLE IF NOT EXISTS backups (id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), note TEXT, payload JSONB NOT NULL);`;
      await q(ddl);
      return true;
    })().catch(e => { schemaPromise = null; throw e; });
  }
  return schemaPromise;
}
async function getState(key) {
  await ensureSchema();
  const r = await q('SELECT value FROM sync_state WHERE key=$1', [key]);
  return r.rows[0] ? r.rows[0].value : null;
}
async function setState(key, value) {
  await ensureSchema();
  await q(`INSERT INTO sync_state(key,value,updated_at) VALUES($1,$2,now()) ON CONFLICT(key) DO UPDATE SET value=$2, updated_at=now()`, [key, JSON.stringify(value)]);
}
// 새 작업지시 빨간 N: 계정별 읽음 시각만 sync_state에 따로 둔다. 기준 시각 이전 작업지시는 전원 읽은 것으로 본다.
async function woReadBaseline() {
  let s = await getState('woNReadBaseline');
  if (!s || !s.at) { s = { at: Date.now() }; await setState('woNReadBaseline', s); }
  return s.at;
}
async function woSeenAt(email) {
  const s = await getState('woNRead:' + email);
  return (s && s.seenAt) ? s.seenAt : await woReadBaseline();
}
let readyCache = { t: 0, v: false };
async function dbReady(force = false) {
  if (!DATABASE_URL) return false;
  if (!force && Date.now() - readyCache.t < 300000) return readyCache.v;
  try {
    await ensureSchema();
    const s = await getState('migration');
    readyCache = { t: Date.now(), v: !!(s && s.done) };
  } catch (e) { console.error('DB 상태 확인 실패', e); readyCache = { t: Date.now(), v: false }; }
  return readyCache.v;
}
async function syncStatus() {
  if (!DATABASE_URL) return { configured: false, dbMode: false, needsMigration: false, lastSyncAt: null, conflicts: [] };
  await ensureSchema();
  const [mig, last, conf] = await Promise.all([
    getState('migration'), getState('lastSync'),
    q(`SELECT id,dataset,record_id,db_data,sheet_data,created_at FROM sync_conflicts WHERE status='open' ORDER BY id`),
  ]);
  return { configured: true, dbMode: !!(mig && mig.done), needsMigration: !(mig && mig.done),
    lastSyncAt: last && last.at ? last.at : null,
    conflicts: conf.rows.map(r => ({ id: Number(r.id), dataset: r.dataset, recordId: r.record_id, db: r.db_data, sheet: r.sheet_data, createdAt: r.created_at })) };
}

// ---- 데이터셋 정의 (시트 탭 <-> DB) ----
const MACHINES = {
  '2': { tab: '2호기', firstRow: 5, woCol: 16, workTab: '2호기 데이터', workFields: ['알루미늄', '유리섬유', '리와인더'] },
  '5': { tab: '5호기', firstRow: 4, woCol: 18, workTab: '5호기데이터', workFields: ['알루미늄', '유리섬유', '리와인더', '프레스', '히터온도', '보조온도'] },
  '3': { tab: '3호기', firstRow: 4, woCol: 23, workTab: '3호기데이터', workFields: ['알루미늄', '리와인더', '리와인더스피드', '온도1', '온도2'] },
};
function prodFields(machine) {
  const names = machine === '3'
    ? ['작업지시번호','날짜','거래처','품목','규격','공정','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름1거래처','필름1Lot','필름2거래처','필름2Lot','알루미늄2거래처','알루미늄2Lot','생산량','비고','알루미늄규격','유리섬유규격','필름1규격','필름2규격','알루미늄2규격','같이생산작업번호','같이생산규격']
    : machine === '5'
    ? ['작업지시번호','날짜','거래처','품목','규격','공정','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름거래처','필름Lot','생산량','생산Lot','비고','알루미늄규격','유리섬유규격','필름규격','같이생산작업번호','같이생산규격']
    : ['작업지시번호','날짜','거래처','품목','규격','공정','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름거래처','필름Lot','생산량','비고','알루미늄규격','유리섬유규격','필름규격','같이생산작업번호','같이생산규격'];
  return names.map((name, i) => ({ name, col: i + 1 }));
}
const F = names => names.map((name, i) => ({ name, col: i + 1 }));
const DATASETS = {};
for (const m of ['2', '5', '3']) {
  DATASETS['prod' + m] = { table: 'production_records', machine: m, tab: MACHINES[m].tab, firstRow: MACHINES[m].firstRow, fields: prodFields(m), keyField: '날짜' };
  DATASETS['work' + m] = { table: 'workdata_records', machine: m, tab: MACHINES[m].workTab, firstRow: 3, fields: F(['작업지시번호', '날짜', '거래처', '품목', '규격', '공정', ...MACHINES[m].workFields, '비고']), keyField: '날짜' };
}
DATASETS.moveIn = { table: 'movements', type: 'in', tab: '입고', firstRow: 3, fields: F(['날짜','거래처','품목','규격','수량','비고','작업상태','작업지시번호']), keyField: '날짜' };
DATASETS.moveOut = { table: 'movements', type: 'out', tab: '출고', firstRow: 3, fields: F(['날짜','거래처','품목','규격','수량','비고','작업상태','작업지시번호']), keyField: '날짜' };
DATASETS.workorders = { table: 'workorders', tab: '작업지시', firstRow: 4, headerRow: 3, headers: ['거래처명','날짜','품명','규격','수량','납기일','출고일','비고','번호','생산수량','상태','세분화규격'],
  fields: F(['거래처','등록일','제품','규격','계획수량','납품일자','출고일','비고','번호','생산수량','상태','세분화규격']), keyField: '번호' };
DATASETS.inspections = { table: 'inspections', tab: '설비점검', firstRow: 2, headers: ['날짜','설비','점검항목','상태','비고'], fields: F(['날짜','설비','점검항목','상태','비고']), keyField: '날짜' };
DATASETS.recipes = { table: 'recipes', tab: '레시피', firstRow: 2, headers: ['품목','제품규격','알루미늄거래처','알루미늄규격','유리섬유거래처','유리섬유규격','필름거래처','필름규격','같이생산작업번호','같이생산규격'], fields: F(['품목','제품규격','알루미늄거래처','알루미늄규격','유리섬유거래처','유리섬유규격','필름거래처','필름규격','같이생산작업번호','같이생산규격']), keyField: '품목' };
DATASETS.bom = { table: 'bom_deductions', tab: 'BOM차감', firstRow: 2, headers: ['날짜','설비','작업일보행','자재구분','규격','차감량','비고'], fields: F(['날짜','설비','작업일보행','자재구분','규격','차감량','비고']), keyField: '날짜' };
DATASETS.raji = { table: 'raji_records', tab: '성적서', firstRow: 2, headers: ['ID','출고일','규격','작업지시번호','상태','생산량','Lot범위','불량','측정값','체크리스트작성','성적서작성','수정일'],
  fields: F(['id','출고일','규격','작업지시번호','상태','생산량','lotRanges','defects','measures','체크리스트작성','성적서작성','수정일']), keyField: 'id', raji: true };
const LIST_NAMES = ['거래처','품목','제품규격','알루미늄거래처','유리섬유거래처','필름거래처','필름2거래처','알루미늄규격','유리섬유규격','필름규격','필름2규격','설비'];
const CATEGORY_FALLBACK = {"in": {"categories": ["알루미늄", "유리섬유", "필름", "테이프", "기타"], "specs": {"알루미늄": ["6*1020", "40*850", "40*1020", "38*1020", "40*885", "7*1245", "50*1020", "6*1005", "6*1220", "6*1030", "6*1090", "18*1010", "17*1205"], "유리섬유": ["612#1015", "612#847", "612#882", "611#1003", "612#1240", "612#1215", "118#1030", "118#1230", "612#1027", "618#", "611#1085", "309#1015", "118#1220", "612#1197", "612#1045", "611#1015", "132#", "126#", "430SRC", "126#수성라바(백색)"], "필름": ["20*1015(현대)", "20*840", "20*845", "20*1010", "20*1015(신광/KS390)", "20*1000", "20*880", "20*875", "20*1210", "35*745", "20*1085", "20*1025", "20*1195", "30*1205", "30*1010", "40*690", "20*1015(신광/KS390)", "20*1015(신광/M392일반)", "40*860", "20*1240", "20*1205", "40*590"], "테이프": ["양면테이프 40*50", "양면테이프 25*50", "612-10(H/T) 100*50", "612-10(H/T) 75*50", "612-10(H/T) 50*50", "DKF001DGLASS TAPE", "AAF(HT)Tape 100*50", "AAF(HT)Tape 70*50", "612-10(A/C)수성 10*1050", "612#A/F Tape 75*50", "612#A/F Tape 100*50", "612#A/F Tape(난연) 75*50", "DKGF001DGLASS(벽산)", "132# 100*50", "DKH-527"], "기타": ["지관 910", "지관1050", "지관(오성사)", "보루", "포장필름", "장섬유", "612#재단"]}}, "out": {"categories": ["612#ALGCPE", "612#ALGC", "611#ALGC", "ALPE", "612#ALGC(무광)", "ALPE+장섬유", "유리섬유", "618-10", "테이프", "기타", "309#ALGC", "알루미늄", "612#ALGCPE(무광)", "SAMPLE", "ALGCAL"], "specs": {"612#ALGCPE": ["10*1220", "10*1245", "10*1020", "40*850", "40*1020", "40*885", "50*1020"], "612#ALGC": ["10*1020", "10*1245", "10*1220", "10*1030", "10*1090", "10*1005", "10*610", "10*1020(SJ작업용)", "7*1020", "20*1010", "20*1200", "20*850", "20*650", "20*500", "20*350", "20*1020", "50*1020"], "611#ALGC": ["10*1005", "10*1090", "20*1010", "10*1020"], "ALPE": ["100*500", "100*700", "200*700", "200*870", "100*750", "35*1250"], "612#ALGC(무광)": ["10*1020", "10*1245", "10*1040"], "ALPE+장섬유": ["100*750"], "유리섬유": ["118#1220", "118#1020", "430#SRC", "309 A/C", "140#PVC/ORG", "126#(수성라바)", "132#H(열처리)"], "618-10": ["10*1020"], "테이프": ["양면테이프 40*50", "양면테이프 25*50", "612-10(H/T) 100*50", "612-10(H/T) 75*50", "612-10(H/T) 50*50", "DKF001DGLASS TAPE", "AAF(HT)Tape 100*50", "AAF(HT)Tape 70*50", "612-10(A/C)수성 10*1050", "612#A/F Tape 75*50", "612#A/F Tape 100*50", "612#A/F Tape(난연) 75*50", "DKGF001DGLASS(벽산)", "132# 100*50", "DKH-527"], "기타": ["지관 45*2.5*1050", "세라믹포(ceramic texttile)"], "309#ALGC": ["10*1020"], "알루미늄": ["100*750", "6*1020"], "612#ALGCPE(무광)": ["10*1020"], "SAMPLE": [], "ALGCAL": ["10*1020"]}}};

// ---- DB 레코드 헬퍼 ----
async function listRecords(dataset, limit = 5000) {
  const d = DATASETS[dataset];
  const r = await q(`SELECT * FROM ${d.table} WHERE dataset=$1 AND deleted_at IS NULL ORDER BY sheet_row ASC NULLS LAST, created_at ASC LIMIT $2`, [dataset, limit]);
  if (dataset === 'inspections') { const seen=new Set(); return r.rows.filter(row=>{ const k=JSON.stringify(row.data); if(seen.has(k)) return false; seen.add(k); return true; }); }
  return r.rows;
}
async function listRecordsMonth(dataset, month) {
  const d = DATASETS[dataset];
  const r = await q(`SELECT * FROM ${d.table} WHERE dataset=$1 AND deleted_at IS NULL
    AND substring(COALESCE(data->>'날짜',''),1,7)=$2 ORDER BY sheet_row ASC NULLS LAST, created_at ASC LIMIT 2000`, [dataset, month]);
  return r.rows;
}
async function searchRecords(dataset, q) {
  const d = DATASETS[dataset];
  const r = await q_(d, dataset, q);
  return r;
}
async function q_(d, dataset, text) {
  const r = await q(`SELECT * FROM ${d.table} WHERE dataset=$1 AND deleted_at IS NULL
    AND data::text ILIKE $2 ORDER BY sheet_row ASC NULLS LAST, created_at ASC LIMIT 500`, [dataset, '%' + text + '%']);
  return r.rows;
}
const pub = row => { const o = { ...row.data, _id: row.id, _sheetRow: row.sheet_row };
  // ALGC 등 2차가 없는 품목의 옛 행에 잘못 남은 '1차' 거래처 표시는 내보내지 않는다.
  if (o['품목'] && !String(o['품목']).includes('ALGCPE') && String(o['알루미늄거래처'] || '').trim() === '1차') o['알루미늄거래처'] = '';
  return o; };
async function getByRow(dataset, sheetRow) {
  const d = DATASETS[dataset];
  const r = await q(`SELECT * FROM ${d.table} WHERE dataset=$1 AND sheet_row=$2 AND deleted_at IS NULL`, [dataset, Number(sheetRow)]);
  return r.rows[0] || null;
}
async function getById(dataset, id) {
  const d = DATASETS[dataset];
  const r = await q(`SELECT * FROM ${d.table} WHERE dataset=$1 AND id=$2 AND deleted_at IS NULL`, [dataset, id]);
  return r.rows[0] || null;
}
async function getForDelete(dataset, sheetRow, id) {
  if (id) return getById(dataset, id);
  return getByRow(dataset, sheetRow);
}
let lastAutoBackup = 0;
async function autoBackup() {
  if (Date.now() - lastAutoBackup < 60000) return;
  lastAutoBackup = Date.now();
  try {
    const records = [];
    for (const t of RECORD_TABLES) {
      const r = await q(`SELECT * FROM ${t}`);
      r.rows.forEach(row => records.push({ table: t, ...row }));
    }
    await q(`INSERT INTO backups(note, payload) VALUES($1,$2)`, ['자동 백업', JSON.stringify({ records })]);
    await q(`DELETE FROM backups WHERE id NOT IN (SELECT id FROM backups ORDER BY id DESC LIMIT 30)`);
  } catch (e) { console.error('자동 백업 실패', e); }
}
async function insertTop(dataset, data) {
  const d = DATASETS[dataset], id = data._id || newId();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE ${d.table} SET sheet_row=sheet_row+1 WHERE dataset=$1 AND deleted_at IS NULL AND sheet_row>=$2`, [dataset, d.firstRow]);
    const clean = { ...data }; delete clean._id; delete clean._sheetRow;
    const r = await client.query(`INSERT INTO ${d.table}(id,dataset,machine,record_type,sheet_tab,sheet_row,data) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [id, dataset, d.machine || null, d.type || null, d.tab, d.firstRow, JSON.stringify(clean)]);
    await client.query('COMMIT');
    autoBackup();
    return r.rows[0];
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}
function workdataFromProduction(machine, data, prodId) {
  const out = { 날짜: data['날짜'] || '', 거래처: data['거래처'] || '', 품목: data['품목'] || '', 규격: data['규격'] || '' };
  MACHINES[machine].workFields.forEach(f => out[f] = '');
  out['비고'] = '';
  out['작업지시번호'] = data['작업지시번호'] || '';
  out['공정'] = stageOf(data, machine);
  if (prodId) out._prodId = prodId;
  return out;
}
async function ensureTodayWorkdata(machine) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  const key = d => [String(d['날짜'] || '').slice(0, 10), d['거래처'], String(d['품목'] || '').replace(/\(1차\)$/, ''), d['규격']].join('|');
  const prodRows = (await listRecords('prod' + machine)).filter(r => String(r.data['날짜'] || '').slice(0, 10) === today);
  const work = (await listRecords('work' + machine)).filter(r => String(r.data['날짜'] || '').slice(0, 10) === today);
  const queues = new Map();
  const workHasValue = r => MACHINES[machine].workFields.some(f => String(r.data[f] || '').trim()) || String(r.data['비고'] || '').trim();
  work.sort((a, b) => (workHasValue(b) ? 1 : 0) - (workHasValue(a) ? 1 : 0));
  prodRows.sort((a, b) => (Number(String(b.data['생산량'] || '').replace(/,/g, '')) || 0) - (Number(String(a.data['생산량'] || '').replace(/,/g, '')) || 0));
  work.forEach(r => { const k = key(r.data); if (!queues.has(k)) queues.set(k, []); queues.get(k).push(r); });
  for (const prodRow of prodRows) {
    const d = prodRow.data;
    const queue = queues.get(key(d)) || [];
    // 이미 이 작업일보에 연결된 작업데이터를 먼저 짝짓고, 없으면 순서대로 짝짓는다.
    let matchedIndex = queue.findIndex(r => r.data._prodId === prodRow.id);
    if (matchedIndex < 0) matchedIndex = queue.findIndex(r => !r.data._prodId);
    const matched = matchedIndex >= 0 ? queue.splice(matchedIndex, 1)[0] : null;
    if (matched) {
      const patch = { ...matched.data };
      let changed = false;
      if (!patch['작업지시번호'] && d['작업지시번호']) { patch['작업지시번호'] = d['작업지시번호']; changed = true; }
      if (!patch._prodId) { patch._prodId = prodRow.id; changed = true; }
      if (changed) await updateRecord(matched, patch);
    } else await insertTop('work' + machine, workdataFromProduction(machine, d, prodRow.id));
  }
}
async function appendRecord(dataset, data) {
  const d = DATASETS[dataset], id = data._id || newId();
  const mx = await q(`SELECT COALESCE(MAX(sheet_row),$2) AS m FROM ${d.table} WHERE dataset=$1`, [dataset, d.firstRow - 1]);
  const clean = { ...data }; delete clean._id; delete clean._sheetRow;
  const r = await q(`INSERT INTO ${d.table}(id,dataset,machine,record_type,sheet_tab,sheet_row,data) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [id, dataset, d.machine || null, d.type || null, d.tab, Number(mx.rows[0].m) + 1, JSON.stringify(clean)]);
  autoBackup();
  return r.rows[0];
}
async function updateRecord(row, data) {
  const table = DATASETS[row.dataset].table;
  const clean = { ...data }; delete clean._id; delete clean._sheetRow;
  const r = await q(`UPDATE ${table} SET data=$2, version=version+1, updated_at=now() WHERE id=$1 RETURNING *`, [row.id, JSON.stringify(clean)]);
  autoBackup();
  return r.rows[0];
}
async function deleteRecord(row) {
  const d = DATASETS[row.dataset];
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE ${d.table} SET deleted_at=now(), version=version+1, updated_at=now() WHERE id=$1`, [row.id]);
    if (row.sheet_row) await client.query(`UPDATE ${d.table} SET sheet_row=sheet_row-1 WHERE dataset=$1 AND deleted_at IS NULL AND sheet_row>$2`, [row.dataset, row.sheet_row]);
    await client.query('COMMIT');
    autoBackup();
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}
async function getDoc(table, dataset, id) {
  const r = await q(`SELECT * FROM ${table} WHERE id=$1 AND deleted_at IS NULL`, [id]);
  return r.rows[0] || null;
}
async function putDoc(table, dataset, id, data, tab, sheetRow = 2) {
  const r = await q(`INSERT INTO ${table}(id,dataset,sheet_tab,sheet_row,data) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(id) DO UPDATE SET data=$5, deleted_at=NULL, version=${table}.version+1, updated_at=now() RETURNING *`,
    [id, dataset, tab, sheetRow, JSON.stringify(data)]);
  return r.rows[0];
}
// 입고 저장 때 목록에 없는 거래처·품목·규격이면 기준정보에 자동 등록한다.
async function registerInboundMaster(data, ds='moveIn') {
  const added = [];
  const client = String(data['거래처'] || '').trim();
  const item = String(data['품목'] || '').trim();
  const spec = String(data['규격'] || '').trim();
  if (client) {
    const doc = await getDoc('master_lists', 'lists', 'lists');
    const lists = doc ? { ...doc.data.lists } : Object.fromEntries(LIST_NAMES.map(n => [n, []]));
    const arr = lists['거래처'] || [];
    if (!arr.includes(client)) {
      lists['거래처'] = [...arr, client];
      await putDoc('master_lists', 'lists', 'lists', { lists }, '입력목록');
      added.push('거래처');
    }
  }
  if (item) {
    const doc = await getDoc('categories', ds==='moveOut'?'cat_out':'cat_in', ds==='moveOut'?'cat_out':'cat_in');
    const categories = [...new Set([...((ds==='moveOut'?CATEGORY_FALLBACK.out:CATEGORY_FALLBACK.in).categories || []), ...((doc && doc.data.categories) || [])])];
    const specs = { ...(ds==='moveOut'?CATEGORY_FALLBACK.out:CATEGORY_FALLBACK.in).specs, ...((doc && doc.data.specs) || {}) };
    let changed = false;
    if (!categories.includes(item)) { categories.push(item); changed = true; added.push('품목'); }
    const itemSpecs = [...(specs[item] || [])];
    if (spec && !itemSpecs.includes(spec)) { itemSpecs.push(spec); specs[item] = itemSpecs; changed = true; added.push('규격'); }
    if (changed) await putDoc('categories', ds==='moveOut'?'cat_out':'cat_in', ds==='moveOut'?'cat_out':'cat_in', { categories, specs }, ds==='moveOut'?'출고구분':'입고구분');
  }
  return added;
}

// 작업지시 저장 때 목록에 없는 거래처·제품·규격이면 기준정보에 자동 등록한다.
async function registerWorkOrderMaster(data) {
  const added = [];
  const client = String(data['거래처'] || '').trim();
  const item = String(data['제품'] || '').trim();
  const spec = String(data['규격'] || '').trim();
  const doc = await getDoc('master_lists', 'lists', 'lists');
  const lists = doc ? { ...doc.data.lists } : Object.fromEntries(LIST_NAMES.map(n => [n, []]));
  let changed = false;
  for (const [key, value] of [['거래처', client], ['품목', item], ['제품규격', spec]]) {
    if (!value) continue;
    const arr = lists[key] || [];
    if (!arr.includes(value)) { lists[key] = [...arr, value]; changed = true; added.push(key); }
  }
  if (changed) await putDoc('master_lists', 'lists', 'lists', { lists }, '입력목록');
  if (item) {
    const cdoc = await getDoc('categories', 'cat_out', 'cat_out');
    const categories = [...new Set([...(CATEGORY_FALLBACK.out.categories || []), ...((cdoc && cdoc.data.categories) || [])])];
    const specs = { ...CATEGORY_FALLBACK.out.specs, ...((cdoc && cdoc.data.specs) || {}) };
    let cchanged = false;
    if (!categories.includes(item)) { categories.push(item); cchanged = true; added.push('출고품목'); }
    const itemSpecs = [...(specs[item] || [])];
    if (spec && !itemSpecs.includes(spec)) { itemSpecs.push(spec); specs[item] = itemSpecs; cchanged = true; added.push('출고규격'); }
    if (cchanged) await putDoc('categories', 'cat_out', 'cat_out', { categories, specs }, '출고구분');
  }
  return added;
}

// ---- 작업지시/BOM 업무 규칙 (시트 방식과 동일) ----
function woStatus(o, machines = [], shipped = null) {
  if (shipped) return '출고완료';
  if (o['상태'] === '보류') return o['상태'];
  if (o['수동완료'] === 'Y') return '작업완료';
  if (numVal(o['계획수량']) > 0 && numVal(o['생산수량']) >= numVal(o['계획수량'])) return '작업완료';
  if (numVal(o['생산수량']) > 0 || machines.length) return '작업중';
  return '대기';
}
async function workOrderMachines() {
  const r = await q(`SELECT DISTINCT number, machine FROM (
      SELECT data->>'작업지시번호' AS number, machine FROM production_records
      WHERE dataset IN ('prod2','prod5','prod3') AND deleted_at IS NULL AND COALESCE(data->>'작업지시번호','') <> ''
      UNION ALL
      SELECT data->>'같이생산작업번호' AS number, machine FROM production_records
      WHERE dataset IN ('prod2','prod5','prod3') AND deleted_at IS NULL AND COALESCE(data->>'같이생산작업번호','') <> ''
    ) x`);
  const map = new Map();
  for (const row of r.rows) {
    if (!map.has(row.number)) map.set(row.number, new Set());
    if (row.machine) map.get(row.number).add(row.machine + '호기');
  }
  return new Map([...map].map(([number, machines]) => [number, [...machines].sort()]));
}
async function enrichWorkOrders(rows) {
  const machines = await workOrderMachines();
  // 생산수량도 장부에 쌓지 않고 작업일보 행에서 매번 다시 계산한다. 1차는 세지 않는다.
  const pr = await q(`SELECT dataset, data FROM production_records
    WHERE dataset IN ('prod2','prod5','prod3') AND deleted_at IS NULL
      AND (COALESCE(data->>'작업지시번호','') <> '' OR COALESCE(data->>'같이생산작업번호','') <> '')`);
  const produced = {};
  for (const row of pr.rows) {
    if (stageOf(row.data, row.dataset.slice(4)) === '1차') continue;
    for (const number of [row.data['작업지시번호'], row.data['같이생산작업번호']]) {
      if (number) produced[number] = (produced[number] || 0) + numVal(row.data['생산량']);
    }
  }
  const out = await q(`SELECT DISTINCT data->>'작업지시번호' AS number FROM movements WHERE dataset='moveOut' AND deleted_at IS NULL AND COALESCE(data->>'작업지시번호','') <> '' AND COALESCE(data->>'날짜','') <= $1`, [todayKST()]);
  const shipped = new Set(out.rows.map(r => r.number));
  return rows.map(r => {
    const o = pub(r);
    o['생산수량'] = produced[o['번호']] || 0;
    o['작업호기'] = machines.get(o['번호']) || [];
    o['상태'] = woStatus(o, o['작업호기'], shipped.has(o['번호']));
    return o;
  });
}
async function findWorkOrder(number) {
  if (!number) return null;
  const r = await q(`SELECT * FROM workorders WHERE dataset='workorders' AND deleted_at IS NULL AND data->>'번호'=$1`, [number]);
  return r.rows[0] || null;
}
async function adjustWorkOrderQty(number, delta) {
  if (!number || !delta) return null;
  const row = await findWorkOrder(number); if (!row) return null;
  const o = { ...row.data };
  const qty = Math.max(0, numVal(o['생산수량']) + delta);
  let status = woStatus(o);
  if (status !== '출고완료' && status !== '보류' && o['수동완료'] !== 'Y')
    status = (numVal(o['계획수량']) > 0 && qty >= numVal(o['계획수량'])) ? '작업완료' : (qty > 0 ? '작업중' : '대기');
  o['생산수량'] = qty; o['상태'] = status;
  await updateRecord(row, o);
  o['작업호기'] = (await workOrderMachines()).get(number) || [];
  o['상태'] = woStatus(o, o['작업호기']);
  return o;
}
async function completeWorkOrderShipment(number, date) {
  const row = await findWorkOrder(number); if (!row) return null;
  const o = { ...row.data, 출고일: date || todayKST(), 상태: '출고완료' };
  await updateRecord(row, o);
  return o;
}
const bomQty = qty => { const q = Number(qty) || 0; const base = Math.floor(q / 100) * 100; return q - base > 50 ? base + 100 : base; };
function stageOf(o, machine) {
  if (!o || String(machine) === '3') return '';
  const item = String(o['품목'] || '');
  if (item.includes('(1차)') || /1차$/.test(item)) return '1차';
  // 1차·2차로 나눠 작업하는 품목은 ALGCPE 계열뿐이다. ALGC·ALPE 등은 2차가 없어
  // 옛 행에 공정 '2차'나 알루미늄거래처 '1차'가 잘못 남아 있어도 단일 공정으로 본다.
  if (!item.includes('ALGCPE')) return '';
  return '2차';
}
function bomMaterials(machine, o) {
  const out = [], add = (cat, spec) => { if (!spec || !String(spec).trim()) return;
    let s = String(spec).trim();
    // 필름 20*1015는 거래처로 나눠 재고를 본다. 작업일보 표기가 달라도 같은 재고 행에서 차감한다.
    // 라지 생산분은 무조건 신광핫멜트 필름이다. 그 외에는 (신광) 표기는 신광핫멜트,
    // 괄호 없는 표기와 (현대)는 현대산업이다.
    if (cat === '필름' && s.startsWith('20*1015')) s = (String(o['거래처'] || '').includes('라지') || s.includes('신광')) ? '20*1015(신광핫멜트)' : '20*1015(현대산업)';
    out.push({ cat, spec: s }); };
  const stage = stageOf(o, machine);
  if (stage !== '2차') { add('알루미늄', o['알루미늄규격']);
    // 장섬유는 유리섬유 규격 칸에 적지만 재고 구분은 장섬유, 규격은 30g*폭이다.
    const gf = String(o['유리섬유규격'] || '').trim(), lf = gf.match(/^(?:장섬유\s?|30g\*)(\d+)$/);
    if (lf) add('장섬유', '30g*' + lf[1]); else add('유리섬유', gf); }
  {
    if (machine === '3') { add('필름', o['필름1규격']); add('필름', o['필름2규격']); if (stage !== '2차') add('알루미늄', o['알루미늄2규격']); }
    else add('필름', o['필름규격']);
  }
  return out;
}
// BOM은 별도 차감 장부에 쌓지 않는다. 지금 남아 있는 작업일보 행에서 매번 다시 계산한다.
// 그래서 생산량·규격을 고치거나 행을 지우면 재고도 그 자리에서 맞고, 같은 행을 몇 번 저장해도 중복 차감되지 않는다.
// 옛 bom_deductions 기록은 지우지 않되 더 이상 읽지도 쓰지도 않는다.
// BOM 차감 기준일: 이 날짜 전 작업은 이미 재고에 반영된 것으로 보고 차감하지 않는다.
const BOM_START_DATE = '2026-12-17';
async function bomSumsFromProduction() {
  const r = await q(`SELECT dataset, data FROM production_records
    WHERE dataset IN ('prod2','prod5','prod3') AND deleted_at IS NULL`);
  const sums = {};
  for (const row of r.rows) {
    if (String(row.data['날짜'] || '').slice(0, 10) < BOM_START_DATE) continue;
    const qty = bomQty(numVal(row.data['생산량']));
    if (!qty) continue;
    for (const x of bomMaterials(row.dataset.slice(4), row.data)) {
      // 장섬유는 2026-12-30 생산분부터 차감한다.
      if (x.cat === '장섬유' && String(row.data['날짜'] || '').slice(0, 10) < '2026-12-30') continue;
      // 필름 20*1015 거래처 구분은 2026-12-31 연말 재고 반영 뒤 생산분부터 차감한다.
      if (x.cat === '필름' && (x.spec === '20*1015(신광핫멜트)' || x.spec === '20*1015(현대산업)') && String(row.data['날짜'] || '').slice(0, 10) < '2026-12-31') continue;
      const k = x.cat + '|' + x.spec;
      sums[k] = (sums[k] || 0) + qty;
    }
  }
  return sums;
}
async function inventoryItems() {
  // 재고 기준값은 0으로 두고 입고에서 BOM 사용량을 빼서 표시한다. 출고는 제품이라 자재 재고에서 빼지 않는다.
  const [r, adjustments, bom, notes, catDoc] = await Promise.all([
    q(`SELECT dataset, data FROM movements WHERE dataset IN ('moveIn','moveOut') AND deleted_at IS NULL`),
    getState('inventoryAdjustments').catch(() => null),
    bomSumsFromProduction(),
    getState('inventoryNotes').catch(() => null),
    getDoc('categories', 'cat_in', 'cat_in').catch(() => null)]);
  // 자재 재고에는 입고구분(자재)만 보여준다. 출고 기록의 제품 품목 행은 넣지 않는다.
  const materialCats = new Set([...(CATEGORY_FALLBACK.in.categories || []), ...((catDoc && catDoc.data.categories) || []), '유리섬유(코팅)', '장섬유']);
  const map = new Map();
  for (const row of r.rows) {
    const category = String(row.data['품목'] || '').trim();
    const spec = String(row.data['규격'] || '').trim();
    if (!category || !spec || !materialCats.has(category)) continue;
    const key = category + '|' + spec;
    if (!map.has(key)) map.set(key, { category, spec, inQty: 0, outQty: 0, baseQty: 0, adjustQty: 0, bomQty: 0 });
    if(row.dataset==='moveIn') map.get(key).inQty += numVal(row.data['수량']); else if(String(row.data['비고']||'').includes('[자재판매]')) map.get(key).outQty += numVal(row.data['수량']);
  }
  for (const key of Object.keys(adjustments || {})) {
    if (!map.has(key)) { const [category, spec] = key.split('|'); if (materialCats.has(category)) map.set(key, { category, spec, inQty: 0, outQty: 0, baseQty: 0, adjustQty: 0, bomQty: 0 }); }
  }
  return [...map.values()]
    .map(x => { const adjustQty = numVal((adjustments || {})[x.category + '|' + x.spec]); const bomQty = numVal(bom[x.category + '|' + x.spec]); const stock = x.inQty - bomQty - x.outQty + adjustQty; return { ...x, adjustQty, bomQty, stock, note: String((notes || {})[x.category + '|' + x.spec] || ''), negative: stock < 0, low: ['알루미늄','유리섬유','필름'].includes(x.category) && stock < 3000 }; })
    .sort((a, b) => a.category.localeCompare(b.category) || a.spec.localeCompare(b.spec));
}

// ---- DB API (server.js가 DB 모드일 때만 호출) ----
async function handleDbApi(req, res) {
  const p = req.path.startsWith('/api/') ? req.path : '/api' + req.path, method = req.method, b = req.body || {};
  const send = (code, obj) => res.status(code).json(obj);
  let m;
  try {
    await ensureSchema();
    if (p === '/api/backup' && method === 'GET') {
      const r = await q(`SELECT id, created_at, note, jsonb_array_length(payload->'records') AS records FROM backups ORDER BY id DESC LIMIT 30`);
      return send(200, { ok: true, backups: r.rows.map(x => ({ id: Number(x.id), createdAt: x.created_at, note: x.note, records: x.records })) });
    }
    if (p === '/api/backup' && method === 'POST') {
      const records = [];
      for (const t of RECORD_TABLES) {
        const r = await q(`SELECT * FROM ${t}`);
        r.rows.forEach(row => records.push({ table: t, ...row }));
      }
      const ins = await q(`INSERT INTO backups(note, payload) VALUES($1,$2) RETURNING id, created_at`, [b.note || '수동 백업', JSON.stringify({ records })]);
      await q(`DELETE FROM backups WHERE id NOT IN (SELECT id FROM backups ORDER BY id DESC LIMIT 30)`);
      return send(200, { ok: true, id: Number(ins.rows[0].id), createdAt: ins.rows[0].created_at, records: records.length });
    }
    if ((m = p.match(/^\/api\/backup\/(\d+)\/restore$/)) && method === 'POST') {
      const r = await q(`SELECT payload FROM backups WHERE id=$1`, [m[1]]);
      if (!r.rows[0]) return send(404, { ok: false, error: '백업을 찾지 못했습니다.' });
      let restored = 0;
      for (const rec of r.rows[0].payload.records || []) {
        if (!RECORD_TABLES.includes(rec.table) || rec.deleted_at) continue;
        const cur = await q(`SELECT deleted_at FROM ${rec.table} WHERE id=$1`, [rec.id]);
        if (!cur.rows[0]) {
          await q(`INSERT INTO ${rec.table}(id,dataset,machine,record_type,sheet_tab,sheet_row,data,version,deleted_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL)`,
            [rec.id, rec.dataset, rec.machine, rec.record_type, rec.sheet_tab, rec.sheet_row, JSON.stringify(rec.data), rec.version || 1]);
          restored++;
        } else if (cur.rows[0].deleted_at) {
          await q(`UPDATE ${rec.table} SET data=$2, sheet_row=$3, deleted_at=NULL, version=version+1, updated_at=now() WHERE id=$1`,
            [rec.id, JSON.stringify(rec.data), rec.sheet_row]);
          restored++;
        }
      }
      return send(200, { ok: true, restored });
    }
    if (p === '/api/admin/delete-production' && method === 'POST') {
      const from = String(b.from || ''), to = String(b.to || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to)
        return send(400, { ok: false, error: '삭제 기간이 올바르지 않습니다.' });
      const deleted = {};
      for (const dataset of ['prod2','prod5','prod3','work2','work5','work3','moveIn','moveOut']) {
        const table = dataset.startsWith('prod') ? 'production_records' : dataset.startsWith('work') ? 'workdata_records' : 'movements';
        const r = await q(`UPDATE ${table} SET deleted_at=now(), version=version+1, updated_at=now()
          WHERE dataset=$1 AND deleted_at IS NULL
            AND substring(COALESCE(data->>'날짜',''),1,10) >= $2
            AND substring(COALESCE(data->>'날짜',''),1,10) <= $3`, [dataset, from, to]);
        deleted[dataset] = r.rowCount;
      }
      return send(200, { ok: true, from, to, deleted });
    }
    if (p === '/api/admin/rename-customer' && method === 'POST') {
      const from = String(b.from || '').trim(), to = String(b.to || '').trim();
      if (!from || !to || from === to) return send(400, { ok: false, error: '거래처명이 올바르지 않습니다.' });
      await autoBackup();
      const walk = (v, key) => {
        if (typeof v === 'string') return (v === from && (key === null || String(key).includes('거래처'))) ? to : v;
        if (Array.isArray(v)) return v.map(x => walk(x, null));
        if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = walk(x, k); return o; }
        return v;
      };
      const changed = {};
      for (const table of RECORD_TABLES) {
        const r = await q(`SELECT id, data FROM ${table} WHERE deleted_at IS NULL`);
        let n = 0;
        for (const row of r.rows) {
          const next = walk(row.data, '');
          if (JSON.stringify(next) !== JSON.stringify(row.data)) {
            await q(`UPDATE ${table} SET data=$2, version=version+1, updated_at=now() WHERE id=$1`, [row.id, JSON.stringify(next)]);
            n++;
          }
        }
        if (n) changed[table] = n;
      }
      const ss = await q('SELECT key, value FROM sync_state');
      for (const row of ss.rows) {
        const next = walk(row.value, '');
        if (JSON.stringify(next) !== JSON.stringify(row.value)) {
          await setState(row.key, next);
          changed['sync_state:' + row.key] = 1;
        }
      }
      return send(200, { ok: true, from, to, changed });
    }
    if (p === '/api/admin/rename-spec' && method === 'POST') {
      const from = String(b.from || '').trim(), to = String(b.to || '').trim();
      if (!from || !to || from === to) return send(400, { ok: false, error: '규격명이 올바르지 않습니다.' });
      await autoBackup();
      const walk = (v, key) => {
        if (typeof v === 'string') return (v === from && (key === null || String(key).includes('규격'))) ? to : v;
        if (Array.isArray(v)) return v.map(x => walk(x, null));
        if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = walk(x, k); return o; }
        return v;
      };
      const changed = {};
      for (const table of ['production_records', 'recipes', 'categories', 'master_lists']) {
        const r = await q(`SELECT id, data FROM ${table} WHERE deleted_at IS NULL`);
        let n = 0;
        for (const row of r.rows) {
          const next = walk(row.data, '');
          if (JSON.stringify(next) !== JSON.stringify(row.data)) {
            await q(`UPDATE ${table} SET data=$2, version=version+1, updated_at=now() WHERE id=$1`, [row.id, JSON.stringify(next)]);
            n++;
          }
        }
        if (n) changed[table] = n;
      }
      return send(200, { ok: true, from, to, changed });
    }
    if (p === '/api/admin/fix-orphan-pair' && method === 'POST') {
      const machine = String(b.machine || ''), prodDate = String(b.prodDate || ''), workDate = String(b.workDate || ''), spec = String(b.spec || '');
      if (!['2','5','3'].includes(machine) || !prodDate || !workDate || !spec) return send(400, { ok: false, error: '짝 맞추기 정보가 올바르지 않습니다.' });
      await autoBackup();
      const prods = await listRecords('prod' + machine);
      const works = await listRecords('work' + machine);
      const linked = new Set(works.map(r => r.data._prodId).filter(Boolean));
      const prod = prods.find(r => !linked.has(r.id) && String(r.data['날짜'] || '').startsWith(prodDate) && r.data['규격'] === spec);
      const prodIds = new Set(prods.map(r => r.id));
      const work = works.find(r => (!r.data._prodId || !prodIds.has(r.data._prodId)) && String(r.data['날짜'] || '').startsWith(workDate) && r.data['규격'] === spec);
      if (!prod || !work) return send(404, { ok: false, error: '짝 없는 행을 찾지 못했습니다.', prod: !!prod, work: !!work });
      await updateRecord(prod, { ...prod.data, 날짜: workDate });
      await updateRecord(work, { ...work.data, _prodId: prod.id });
      return send(200, { ok: true, prodId: prod.id, workId: work.id, date: workDate });
    }
    if (p === '/api/lists' && method === 'GET') {
      const doc = await getDoc('master_lists', 'lists', 'lists');
      const lists = doc ? { ...doc.data.lists } : Object.fromEntries(LIST_NAMES.map(n => [n, []])); if (!lists['설비']) lists['설비'] = ['2호기','3호기','5호기']; return send(200, { ok: true, source: 'db', lists });
    }
    if (p === '/api/lists' && method === 'PUT') { if (!LIST_NAMES.includes(b.category) || !Array.isArray(b.values)) return send(400,{ok:false,error:'순서 정보가 없습니다.'}); const doc=await getDoc('master_lists','lists','lists'); const lists=doc?doc.data.lists:{}; const cur=lists[b.category]||[]; if (b.values.length!==cur.length || b.values.some(v=>!cur.includes(v))) return send(400,{ok:false,error:'항목이 달라졌습니다.'}); lists[b.category]=b.values; await putDoc('master_lists','lists','lists',{lists},'입력목록'); return send(200,{ok:true}); }
    if (p === '/api/lists' && (method === 'POST' || method === 'DELETE')) {
      if (!LIST_NAMES.includes(b.category) || !String(b.value || '').trim()) return send(400, { ok: false, error: '구분과 항목을 입력하세요.' });
      const doc = await getDoc('master_lists', 'lists', 'lists');
      const lists = doc ? doc.data.lists : Object.fromEntries(LIST_NAMES.map(n => [n, []]));
      const value = String(b.value).trim(), arr = lists[b.category] || (b.category === '설비' ? ['2호기','3호기','5호기'] : []);
      if (method === 'POST') { if (arr.includes(value)) return send(400, { ok: false, error: '이미 있는 항목입니다.' }); arr.push(value); }
      else { if (!arr.includes(value)) return send(404, { ok: false, error: '항목을 찾지 못했습니다.' }); lists[b.category] = arr.filter(v => v !== value); }
      if (method === 'POST') lists[b.category] = arr;
      await putDoc('master_lists', 'lists', 'lists', { lists }, '입력목록');
      return send(200, { ok: true });
    }
    if (p === '/api/recipes' && method === 'GET')
      return send(200, { ok: true, rows: (await listRecords('recipes')).map(pub) });
    if (p === '/api/recipes' && method === 'POST') {
      const data = { 품목: b['품목'] || '', 제품규격: b['제품규격'] || '', 알루미늄거래처: b['알루미늄거래처'] || '', 알루미늄규격: b['알루미늄규격'] || '', 유리섬유거래처: b['유리섬유거래처'] || '', 유리섬유규격: b['유리섬유규격'] || '', 필름거래처: b['필름거래처'] || '', 필름규격: b['필름규격'] || '' };
      const row = await insertTop('recipes', data);
      return send(200, { ok: true, row: pub(row) });
    }
    if ((m = p.match(/^\/api\/recipes\/(\d+)$/)) && method === 'PUT') {
      const row = await getByRow('recipes', m[1]); if (!row) return send(404, { ok: false, error: '레시피를 찾지 못했습니다.' });
      const data = { ...row.data, 품목: b['품목'] ?? row.data['품목'], 제품규격: b['제품규격'] ?? row.data['제품규격'], 알루미늄거래처: b['알루미늄거래처'] ?? '', 알루미늄규격: b['알루미늄규격'] ?? '', 유리섬유거래처: b['유리섬유거래처'] ?? '', 유리섬유규격: b['유리섬유규격'] ?? '', 필름거래처: b['필름거래처'] ?? '', 필름규격: b['필름규격'] ?? '' };
      await updateRecord(row, data);
      return send(200, { ok: true });
    }
    if ((m = p.match(/^\/api\/recipes\/(\d+)$/)) && method === 'DELETE') {
      const row = await getByRow('recipes', m[1]); if (!row) return send(404, { ok: false, error: '레시피를 찾지 못했습니다.' });
      await deleteRecord(row);
      return send(200, { ok: true });
    }
    if (p === '/api/export' && method === 'GET') {
      const out = {};
      for (const name of Object.keys(DATASETS)) out[name] = (await listRecords(name)).map(pub);
      return send(200, { ok: true, data: out });
    }
    if (p === '/api/categories' && method === 'GET') {
      const out = { ok: true };
      for (const key of ['in', 'out']) {
        const doc = await getDoc('categories', 'cat_' + key, 'cat_' + key);
        out[key] = { categories: [...new Set([...(CATEGORY_FALLBACK[key].categories||[]), ...((doc&&doc.data.categories)||[])])], specs: { ...CATEGORY_FALLBACK[key].specs, ...((doc&&doc.data.specs)||{}) }, source: 'db' };
      }
      let outRows=[]; try{ outRows = await listRecords('moveout'); }catch{}
      const countBy = (rows, field) => { const c = {}; rows.forEach(r => { const v = r.data[field]; if (v) c[v] = (c[v] || 0) + 1; }); return c; };
      const catCount = countBy(outRows, '품목'), specCount = countBy(outRows, '규격');
      if (out.out && Array.isArray(out.out.categories)) out.out.categories = [...out.out.categories].sort((a, b) => (catCount[b] || 0) - (catCount[a] || 0));
      if (out.out && out.out.specs) for (const k of Object.keys(out.out.specs)) out.out.specs[k] = [...out.out.specs[k]].sort((a, b) => (specCount[b] || 0) - (specCount[a] || 0));
      return send(200, out);
    }
    if (p === '/api/categories' && (method === 'POST' || method === 'DELETE')) {
      const key = b.type, category = String(b.category || '').trim(), spec = String(b.spec || '').trim();
      if (!['in', 'out'].includes(key) || !category) return send(400, { ok: false, error: '입고·출고 구분과 항목을 입력하세요.' });
      const doc = await getDoc('categories', 'cat_' + key, 'cat_' + key);
      const data = doc ? { categories: [...(doc.data.categories || [])], specs: { ...(doc.data.specs || {}) } }
        : { categories: [...CATEGORY_FALLBACK[key].categories], specs: {} };
      if (spec) {
        const specs = [...(data.specs[category] || [])];
        if (method === 'POST') {
          if (!data.categories.includes(category)) data.categories.push(category);
          if (specs.includes(spec)) return send(400, { ok: false, error: '이미 있는 규격입니다.' });
          specs.push(spec);
        } else {
          if (!specs.includes(spec)) return send(404, { ok: false, error: '규격을 찾지 못했습니다.' });
          data.specs[category] = specs.filter(v => v !== spec);
        }
        if (method === 'POST') data.specs[category] = specs;
      } else if (method === 'POST') {
        if (data.categories.includes(category)) return send(400, { ok: false, error: '이미 있는 구분입니다.' });
        data.categories.push(category);
        if (!data.specs[category]) data.specs[category] = [];
      } else {
        if (!data.categories.includes(category) && !data.specs[category]) return send(404, { ok: false, error: '구분을 찾지 못했습니다.' });
        data.categories = data.categories.filter(v => v !== category);
        delete data.specs[category];
      }
      await putDoc('categories', 'cat_' + key, 'cat_' + key, data, key === 'in' ? '입고구분' : '출고구분');
      return send(200, { ok: true, [key]: data });
    }
    if (p === '/api/production' && method === 'GET') {
      if (!MACHINES[req.query.machine]) return send(400, { ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
      const limit = Math.min(2000, Math.max(10, Number(req.query.limit) || 2000));
      const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : '';
      const text = String(req.query.q || '').trim();
      return send(200, { ok: true, machine: req.query.machine, rows: (text ? await searchRecords('prod' + req.query.machine, text) : month ? await listRecordsMonth('prod' + req.query.machine, month) : await listRecords('prod' + req.query.machine, limit)).map(pub) });
    }
    if (p === '/api/production' && method === 'POST') {
      if (!MACHINES[b.machine]) return send(400, { ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
      if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return send(400, { ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
      const data = {}; prodFields(b.machine).forEach(f => data[f.name] = ['생산량', '생산Lot', '비고'].includes(f.name) ? '' : (b[f.name] || ''));
      const row = await insertTop('prod' + b.machine, data);
      await insertTop('work' + b.machine, workdataFromProduction(b.machine, data, row.id));
      let workOrder = null;
      if (data['작업지시번호']) {
        const woRow = await findWorkOrder(data['작업지시번호']);
        if (woRow) {
          workOrder = { ...woRow.data };
          if (!['작업완료','출고완료','보류'].includes(workOrder['상태'])) {
            workOrder['상태'] = '작업중';
            await updateRecord(woRow, workOrder);
          }
          workOrder['작업호기'] = (await workOrderMachines()).get(data['작업지시번호']) || [];
          workOrder['상태'] = woStatus(workOrder, workOrder['작업호기']);
        }
      }
      if (data['같이생산작업번호']) {
        const wo2 = await findWorkOrder(data['같이생산작업번호']);
        if (wo2 && !['작업완료','출고완료','보류'].includes(wo2.data['상태'])) await updateRecord(wo2, { ...wo2.data, 상태: '작업중' });
      }
      return send(200, { ok: true, row: row.sheet_row, id: row.id, workOrder });
    }
    if ((m = p.match(/^\/api\/production\/(\d)\/(\d+)\/qty$/)) && method === 'PATCH') {
      const row = await getForDelete('prod' + m[1], m[2], req.query.id); if (!row) return send(404, { ok: false, error: '기록을 찾지 못했습니다.' });
      const qty = b.qty === '' || b.qty == null ? '' : Number(b.qty);
      if (qty !== '' && (!Number.isFinite(qty) || qty < 0)) return send(400, { ok: false, error: '생산량은 0 이상의 숫자여야 합니다.' });
      const oldQty = numVal(row.data['생산량']);
      await updateRecord(row, { ...row.data, 생산량: qty });
      const bomDelta = bomQty(qty === '' ? 0 : qty) - bomQty(oldQty);
      const deducted = bomDelta ? bomMaterials(m[1], row.data).map(x => ({ category: x.cat, spec: x.spec, qty: bomDelta })) : [];
      const wo = row.data['작업지시번호'] && stageOf(row.data, m[1]) !== '1차' ? await adjustWorkOrderQty(row.data['작업지시번호'], (qty === '' ? 0 : qty) - oldQty) : null;
      if (row.data['같이생산작업번호'] && stageOf(row.data, m[1]) !== '1차') await adjustWorkOrderQty(row.data['같이생산작업번호'], (qty === '' ? 0 : qty) - oldQty);
      return send(200, { ok: true, bom: deducted, workOrder: wo });
    }
    if ((m = p.match(/^\/api\/(production|workdata)\/(\d)\/(\d+)\/note$/)) && method === 'PATCH') {
      const row = await getForDelete((m[1] === 'production' ? 'prod' : 'work') + m[2], m[3], req.query.id);
      if (!row) return send(404, { ok: false, error: '기록을 찾지 못했습니다.' });
      await updateRecord(row, { ...row.data, 비고: String(b.note || '') });
      return send(200, { ok: true });
    }
    if ((m = p.match(/^\/api\/production\/(\d)\/(\d+)$/)) && method === 'PUT') {
      if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return send(400, { ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
      const row = await getForDelete('prod' + m[1], m[2], req.query.id); if (!row) return send(404, { ok: false, error: '기록을 찾지 못했습니다.' });
      const data = { ...row.data };
      prodFields(m[1]).forEach(f => { if (f.name === '생산Lot') data[f.name] = ''; else if (!['생산량', '비고'].includes(f.name)) data[f.name] = b[f.name] ?? data[f.name] ?? ''; });
      await updateRecord(row, data);
      const oldWo = row.data['작업지시번호'] || '', newWo = data['작업지시번호'] || '';
      const workRows = await listRecords('work' + m[1]);
      const sameBasic = r => String(r.data['날짜'] || '').slice(0, 10) === String(row.data['날짜'] || '').slice(0, 10) && String(r.data['거래처'] || '') === String(row.data['거래처'] || '') && String(r.data['품목'] || '').replace(/\(1차\)$/, '') === String(row.data['품목'] || '').replace(/\(1차\)$/, '') && String(r.data['규격'] || '') === String(row.data['규격'] || '');
      const linkedWork = workRows.find(r => r.data._prodId === row.id) || workRows.find(r => sameBasic(r) && !r.data._prodId && (r.data['작업지시번호'] === oldWo && oldWo || !r.data['작업지시번호']));
      if (linkedWork) await updateRecord(linkedWork, { ...linkedWork.data, 날짜: data['날짜'], 거래처: data['거래처'], 품목: data['품목'], 규격: data['규격'], 작업지시번호: newWo, 공정: stageOf(data, m[1]), _prodId: row.id });
      else if (newWo) await insertTop('work' + m[1], workdataFromProduction(m[1], data, row.id));
      const rawQty = numVal(row.data['생산량']);
      const oldActualQty = stageOf(row.data, m[1]) === '1차' ? 0 : rawQty;
      const newActualQty = stageOf(data, m[1]) === '1차' ? 0 : rawQty;
      const workOrders = [];
      const woDeltas = {};
      if (oldWo && oldActualQty) woDeltas[oldWo] = (woDeltas[oldWo] || 0) - oldActualQty;
      if (newWo && newActualQty) woDeltas[newWo] = (woDeltas[newWo] || 0) + newActualQty;
      const oldWo2 = row.data['같이생산작업번호'] || '', newWo2 = data['같이생산작업번호'] || '';
      if (oldWo2 && oldActualQty) woDeltas[oldWo2] = (woDeltas[oldWo2] || 0) - oldActualQty;
      if (newWo2 && newActualQty) woDeltas[newWo2] = (woDeltas[newWo2] || 0) + newActualQty;
      for (const [number, delta] of Object.entries(woDeltas)) {
        if (!delta) continue;
        const o = await adjustWorkOrderQty(number, delta); if (o) workOrders.push(o);
      }
      if (newWo2 && !newActualQty) {
        const woRow2 = await findWorkOrder(newWo2);
        if (woRow2 && !['작업완료','출고완료','보류'].includes(woRow2.data['상태'])) await updateRecord(woRow2, { ...woRow2.data, 상태: '작업중' });
      }
      if (newWo && !newActualQty && !workOrders.length) {
        const woRow = await findWorkOrder(newWo);
        if (woRow && !['작업완료','출고완료','보류'].includes(woRow.data['상태'])) {
          await updateRecord(woRow, { ...woRow.data, 상태: '작업중' });
          workOrders.push({ ...woRow.data, 상태: '작업중', 작업호기: (await workOrderMachines()).get(newWo) || [] });
        }
      }
      // BOM은 작업일보 행에서 다시 계산하므로 규격 수정 때 따로 되돌리거나 다시 쌓을 것이 없다.
      return send(200, { ok: true, row: row.sheet_row, workOrders });
    }
    if ((m = p.match(/^\/api\/production\/(\d)\/(\d+)$/)) && method === 'DELETE') {
      const row = await getForDelete('prod' + m[1], m[2], req.query.id); if (!row) return send(404, { ok: false, error: '기록을 찾지 못했습니다.' });
      const qty = numVal(row.data['생산량']);
      await deleteRecord(row);
      const workRows = await listRecords('work' + m[1]);
      const normItem = v => String(v || '').replace(/\(1차\)$/, '');
      const matchingWork = workRows.filter(r => !r.data._prodId
        && String(r.data['날짜'] || '').slice(0, 10) === String(row.data['날짜'] || '').slice(0, 10)
        && r.data['거래처'] === row.data['거래처'] && normItem(r.data['품목']) === normItem(row.data['품목'])
        && r.data['규격'] === row.data['규격']
        && (!row.data['작업지시번호'] || !r.data['작업지시번호'] || r.data['작업지시번호'] === row.data['작업지시번호']));
      const isEmptyWork = r => MACHINES[m[1]].workFields.every(f => !String(r.data[f] || '').trim()) && !String(r.data['비고'] || '').trim();
      // 연결 ID가 없는 옛 행은 값 적힌 작업데이터를 지우지 않도록 빈 행을 먼저 지운다.
      const linked = workRows.find(r => r.data._prodId === row.id)
        || matchingWork.find(isEmptyWork)
        || matchingWork[0];
      if (linked) await deleteRecord(linked);
      if (qty && row.data['작업지시번호'] && stageOf(row.data, m[1]) !== '1차') await adjustWorkOrderQty(row.data['작업지시번호'], -qty);
      if (qty && row.data['같이생산작업번호'] && stageOf(row.data, m[1]) !== '1차') await adjustWorkOrderQty(row.data['같이생산작업번호'], -qty);
      return send(200, { ok: true });
    }
    if (p === '/api/workdata' && method === 'GET') {
      if (!MACHINES[req.query.machine]) return send(400, { ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
      const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : '';
      const text = String(req.query.q || '').trim();
      const workRows = text ? await searchRecords('work' + req.query.machine, text) : month ? await listRecordsMonth('work' + req.query.machine, month) : await listRecords('work' + req.query.machine, Math.min(2000, Math.max(10, Number(req.query.limit) || 2000)));
      const prodById = new Map((await listRecords('prod' + req.query.machine)).map(r => [r.id, r.data]));
      const rows = workRows.map(r => { const o = pub(r); if (o._prodId && prodById.has(o._prodId)) o['공정'] = stageOf(prodById.get(o._prodId), req.query.machine); return o; });
      return send(200, { ok: true, machine: req.query.machine, fields: MACHINES[req.query.machine].workFields, rows });
    }
    if (p === '/api/workdata' && method === 'POST') {
      if (!MACHINES[b.machine]) return send(400, { ok: false, error: 'machine은 2, 5, 3 중 하나입니다.' });
      if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return send(400, { ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
      const data = {}; DATASETS['work' + b.machine].fields.forEach(f => data[f.name] = b[f.name] || '');
      const row = await insertTop('work' + b.machine, data);
      return send(200, { ok: true, row: row.sheet_row, id: row.id });
    }
    if ((m = p.match(/^\/api\/workdata\/(\d)\/(\d+)$/)) && (method === 'PUT' || method === 'DELETE')) {
      const row = await getForDelete('work' + m[1], m[2], req.query.id); if (!row) return send(404, { ok: false, error: '기록을 찾지 못했습니다.' });
      if (method === 'DELETE') { await deleteRecord(row); return send(200, { ok: true }); }
      if (!b['날짜'] || !b['거래처'] || !b['품목'] || !b['규격']) return send(400, { ok: false, error: '날짜·거래처·품목·규격은 필수입니다.' });
      const data = { ...row.data };
      DATASETS['work' + m[1]].fields.forEach(f => { if (!['비고','작업지시번호'].includes(f.name)) data[f.name] = b[f.name] ?? data[f.name] ?? ''; });
      await updateRecord(row, data);
      return send(200, { ok: true, row: row.sheet_row });
    }
    if (p === '/api/movements' && method === 'GET') {
      const ds = req.query.type === 'out' ? 'moveOut' : 'moveIn';
      const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : '';
      const text = String(req.query.q || '').trim();
      const rows = (text ? await searchRecords(ds, text) : month ? await listRecordsMonth(ds, month) : await listRecords(ds, Math.min(2000, Math.max(10, Number(req.query.limit) || 2000)))).map(pub).filter(r => r['날짜'] && (!month || String(r['날짜']).startsWith(month)))
        .sort((a, c) => String(c['날짜']).localeCompare(String(a['날짜'])) || c._sheetRow - a._sheetRow);
      return send(200, { ok: true, type: req.query.type || 'in', rows });
    }
    if (p === '/api/movements' && method === 'POST') {
      if (!b['날짜'] || !b['품목'] || !b['규격'] || b['수량'] == null) return send(400, { ok: false, error: '날짜·품목·규격·수량은 필수입니다.' });
      const ds = b.type === 'out' ? 'moveOut' : 'moveIn';
      const data = {}; DATASETS[ds].fields.forEach(f => data[f.name] = b[f.name] || '');
      const row = await insertTop(ds, data);
      if (ds === 'moveOut' && b['작업지시번호']) await completeWorkOrderShipment(b['작업지시번호'], b['날짜']);
      let registered = [];
      try { registered = await registerInboundMaster(data, ds); } catch (e) {}
      return send(200, { ok: true, row: row.sheet_row, id: row.id, registered });
    }
    if ((m = p.match(/^\/api\/movements\/(in|out)\/(\d+)$/)) && (method === 'PUT' || method === 'DELETE')) {
      const ds = m[1] === 'out' ? 'moveOut' : 'moveIn';
      const row = method === 'DELETE' ? await getForDelete(ds, m[2], req.query.id) : await getByRow(ds, m[2]); if (!row) return send(404, { ok: false, error: '기록을 찾지 못했습니다.' });
      if (method === 'DELETE') { await deleteRecord(row); return send(200, { ok: true }); }
      if (!b['날짜'] || !b['품목'] || !b['규격'] || b['수량'] == null || b['수량'] === '') return send(400, { ok: false, error: '날짜·품목·규격·수량은 필수입니다.' });
      const data = { ...row.data };
      DATASETS[ds].fields.forEach(f => { if (f.name !== '작업상태') data[f.name] = b[f.name] ?? data[f.name] ?? ''; });
      await updateRecord(row, data);
      if (ds === 'moveOut' && data['작업지시번호']) await completeWorkOrderShipment(data['작업지시번호'], data['날짜']);
      let registered = [];
      try { registered = await registerInboundMaster(data, ds); } catch (e) {}
      return send(200, { ok: true, row: row.sheet_row, registered });
    }
    if (p === '/api/inventory' && method === 'GET') {
      const items = await inventoryItems();
      return send(200, { ok: true, items, negativeCount: items.filter(x => x.negative).length, lowCount: items.filter(x => x.low).length });
    }
    if (p === '/api/inventory/adjust' && method === 'PATCH') {
      const category = String(b.category || '').trim(), spec = String(b.spec || '').trim();
      if (!category || !spec) return send(400, { ok: false, error: '구분과 규격이 필요합니다.' });
      let adjust = b.adjust === '' || b.adjust == null ? 0 : Number(b.adjust);
      if (b.target != null && b.target !== '') {
        const target = Number(b.target);
        if (!Number.isFinite(target)) return send(400, { ok: false, error: '현재고는 숫자여야 합니다.' });
        const cur = (await inventoryItems()).find(x => x.category === category && x.spec === spec);
        adjust = cur ? cur.adjustQty + target - cur.stock : target;
      }
      if (!Number.isFinite(adjust)) return send(400, { ok: false, error: '조정값은 숫자여야 합니다.' });
      if (b.adjust != null || (b.target != null && b.target !== '')) {
        const adjustments = (await getState('inventoryAdjustments').catch(() => null)) || {};
        adjustments[category + '|' + spec] = adjust;
        await setState('inventoryAdjustments', adjustments);
      }
      if (b.note != null) {
        const notes = (await getState('inventoryNotes').catch(() => null)) || {};
        const note = String(b.note).trim();
        if (note) notes[category + '|' + spec] = note; else delete notes[category + '|' + spec];
        await setState('inventoryNotes', notes);
      }
      return send(200, { ok: true });
    }
    if (p === '/api/inspection' && method === 'GET')
      return send(200, { ok: true, rows: (await listRecords('inspections')).map(pub).filter(r => r['날짜']) });
    if (p === '/api/inspection' && method === 'POST') {
      if (!b['날짜'] || !b['설비'] || !b['점검항목']) return send(400, { ok: false, error: '날짜·설비·점검항목은 필수입니다.' });
      const data = {}; DATASETS.inspections.fields.forEach(f => data[f.name] = b[f.name] || '');
      const row = await insertTop('inspections', data);
      return send(200, { ok: true, row: row.sheet_row, id: row.id });
    }
    if ((m = p.match(/^\/api\/inspection\/(\d+)$/)) && (method === 'PUT' || method === 'DELETE')) {
      const row = method === 'DELETE' ? await getForDelete('inspections', m[1], req.query.id) : await getByRow('inspections', m[1]); if (!row) return send(404, { ok: false, error: '기록을 찾지 못했습니다.' });
      if (method === 'DELETE') { await deleteRecord(row); return send(200, { ok: true }); }
      if (!b['날짜'] || !b['설비'] || !b['점검항목']) return send(400, { ok: false, error: '날짜·설비·점검항목은 필수입니다.' });
      const data = {}; DATASETS.inspections.fields.forEach(f => data[f.name] = b[f.name] || '');
      await updateRecord(row, data);
      return send(200, { ok: true, row: row.sheet_row });
    }
    if (p === '/api/invoice-ocr' && method === 'POST') {
      const key = process.env.GEMINI_API_KEY;
      if (!key) return send(400, { ok: false, error: '송장 읽기 설정이 아직 없습니다.' });
      const image = String(b.image || '').replace(/^data:image\/\w+;base64,/, '');
      if (!image) return send(400, { ok: false, error: '사진이 없습니다.' });
      const kind=b.kind==='order'; const prompt = kind ? '이 발주서 사진에서 작업지시 정보를 읽어 JSON만 출력하세요. 형식: {"거래처":"","rows":[{"제품":"","규격":"","계획수량":0,"납품일자":"YYYY-MM-DD","비고":""}]}. 거래처는 발주한 회사명입니다. 제품은 품명 그대로, 규격은 치수 그대로 쓰세요. 수량은 숫자만 쓰세요. 납품일자가 없으면 빈 문자열로 두세요.' : '이 송장·납품확인서 사진에서 입고 정보를 읽어 JSON만 출력하세요. 형식: {"거래처":"","날짜":"YYYY-MM-DD","rows":[{"품목":"","규격":"","수량":0,"단위":"M 또는 KG"}]}. 품목은 알루미늄, 유리섬유, 필름, 테이프, 기타 중 하나로 고르세요. 알루미늄 규격은 두께*폭 숫자만 쓰세요(예: 100*580). 같은 규격이 여러 줄이면 수량을 합치지 말고 줄마다 따로 쓰세요. 날짜가 없으면 빈 문자열로 두세요. 손글씨 숫자는 획을 carefully 보고 7과 2, 1과 7을 구분하세요.';
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=' + key, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: image } }] }] })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return send(502, { ok: false, error: '송장을 읽지 못했습니다.' });
      const text = (((j.candidates || [])[0] || {}).content || {}).parts?.map(x => x.text || '').join('') || '';
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) return send(502, { ok: false, error: '송장 내용을 찾지 못했습니다.' });
      return send(200, { ok: true, data: JSON.parse(m[0]) });
    }

    if (p === '/api/ncr' && method === 'GET') {
      const items = (await getState('ncrItems').catch(() => null)) || [];
      return send(200, { ok: true, rows: items });
    }
    if (p === '/api/ncr' && (method === 'POST' || method === 'PUT' || method === 'DELETE')) {
      let items = (await getState('ncrItems').catch(() => null)) || [];
      if (method === 'DELETE') {
        items = items.filter(x => x.id !== b.id);
      } else {
        const photos = Array.isArray(b.photos) ? b.photos.slice(0, 5) : [];
        const item = { id: b.id || ('ncr' + Date.now()), date: b.date || '', customer: b.customer || '', product: b.product || '', spec: b.spec || '', lot: b.lot || '', qty: b.qty || '', detail: b.detail || '', action: b.action || '', status: b.status || '접수', manager: b.manager || '', photos };
        const i = items.findIndex(x => x.id === item.id);
        if (i >= 0) items[i] = item; else items.unshift(item);
      }
      await setState('ncrItems', items);
      return send(200, { ok: true, rows: items });
    }
    if (p === '/api/workorders/new-badge' && method === 'GET') {
      const email = String((req.session && req.session.email) || '').toLowerCase();
      if (!email) return send(200, { ok: true, hasNew: false });
      const seenAt = await woSeenAt(email);
      const r = await q(`SELECT MAX(created_at) AS latest FROM workorders WHERE dataset='workorders' AND deleted_at IS NULL`);
      const latest = r.rows[0] && r.rows[0].latest ? new Date(r.rows[0].latest).getTime() : 0;
      return send(200, { ok: true, hasNew: latest > seenAt });
    }
    if (p === '/api/workorders/read' && method === 'POST') {
      const email = String((req.session && req.session.email) || '').toLowerCase();
      if (email) await setState('woNRead:' + email, { seenAt: Date.now() });
      return send(200, { ok: true, hasNew: false });
    }
    if (p === '/api/workorders' && method === 'GET') {
      const rows = (await enrichWorkOrders(await listRecords('workorders'))).filter(o => o['번호'] || o['거래처']);
      return send(200, { ok: true, rows });
    }
    if (p === '/api/workorders' && method === 'POST') {
      if (!b['거래처'] || !b['제품'] || !b['규격']) return send(400, { ok: false, error: '거래처·제품·규격은 필수입니다.' });
      const rows = await listRecords('workorders');
      const prefix = `WO-${todayKST().replace(/-/g, '').slice(2)}-`;
      const seq = rows.map(r => String(r.data['번호'] || '')).filter(n => n.startsWith(prefix)).reduce((mx, n) => Math.max(mx, Number(n.slice(prefix.length)) || 0), 0) + 1;
      const number = prefix + String(seq).padStart(2, '0');
      try { await woReadBaseline(); } catch (e) { /* N 기준 실패가 등록을 막으면 안 된다 */ }
      const row = await insertTop('workorders', { 거래처: b['거래처'], 등록일: todayKST(), 제품: b['제품'], 규격: b['규격'], 계획수량: b['계획수량'] || '',
        납품일자: b['납품일자'] || '', 출고일: '', 비고: b['비고'] || '', 번호: number, 생산수량: 0,
        상태: ['대기', '보류'].includes(b['상태']) ? b['상태'] : '대기', 세분화규격: b['세분화규격'] || '' });
      // 등록한 본인에게는 빨간 N이 뜨지 않게 읽음 처리한다. 실패해도 등록 결과는 그대로 돌려준다.
      try {
        const email = String((req.session && req.session.email) || '').toLowerCase();
        if (email) await setState('woNRead:' + email, { seenAt: Date.now() });
      } catch (e) { /* N 기록 실패는 무시 */ }
      let registered = [];
      try { registered = await registerWorkOrderMaster(b); } catch (e) { /* 자동 등록 실패가 작업지시 등록을 막으면 안 된다 */ }
      return send(200, { ok: true, 번호: number, row: row.sheet_row, id: row.id, registered });
    }
    if ((m = p.match(/^\/api\/workorders\/(\d+)\/complete$/)) && method === 'POST') {
      const row = req.query.id ? await getById('workorders', req.query.id) : await getByRow('workorders', m[1]);
      if (!row) return send(404, { ok: false, error: '작업지시를 찾지 못했습니다.' });
      await updateRecord(row, { ...row.data, 상태: '작업완료', 수동완료: 'Y' });
      return send(200, { ok: true });
    }
    if ((m = p.match(/^\/api\/workorders\/(\d+)$/)) && (method === 'PUT' || method === 'DELETE')) {
      const row = method === 'DELETE' ? await getForDelete('workorders', m[1], req.query.id) : await getByRow('workorders', m[1]); if (!row) return send(404, { ok: false, error: '작업지시를 찾지 못했습니다.' });
      if (method === 'DELETE') { await deleteRecord(row); return send(200, { ok: true }); }
      if (!b['거래처'] || !b['제품'] || !b['규격']) return send(400, { ok: false, error: '거래처·제품·규격은 필수입니다.' });
      const next = { ...row.data, 거래처: b['거래처'], 제품: b['제품'], 규격: b['규격'],
        계획수량: b['계획수량'] ?? row.data['계획수량'] ?? '', 납품일자: b['납품일자'] ?? row.data['납품일자'] ?? '',
        비고: b['비고'] ?? row.data['비고'] ?? '', 세분화규격: b['세분화규격'] ?? row.data['세분화규격'] ?? '' };
      // 수정 팝업 상태 칸: 작업완료는 수동완료로, 대기·작업중은 수동완료 해제(실제 표시는 생산량 기준 자동), 보류는 보류로 저장한다.
      if (['대기', '작업중', '작업완료', '보류'].includes(b['상태'])) {
        next['수동완료'] = b['상태'] === '작업완료' ? 'Y' : '';
        next['상태'] = b['상태'] === '보류' ? '보류' : b['상태'] === '작업완료' ? '작업완료' : '대기';
      }
      await updateRecord(row, next);
      let registered = [];
      try { registered = await registerWorkOrderMaster(b); } catch (e) { /* 자동 등록 실패가 작업지시 수정을 막으면 안 된다 */ }
      return send(200, { ok: true, row: row.sheet_row, registered });
    }
    if (p === '/api/raji' && method === 'GET') {
      const records = (await listRecords('raji')).map(r => ({ ...r.data, _sheetRow: r.sheet_row }));
      const today = todayKST(), todayRows = [];
      for (const machine of ['2', '5', '3']) {
        (await listRecords('prod' + machine, 300)).forEach(r => {
          const o = r.data;
          if (String(o['날짜']).slice(0, 10) === today && o['거래처'] === '라지' && /ALGCPE/.test(o['품목'] || '') && !/1차/.test(o['품목'] || ''))
            todayRows.push({ 설비: MACHINES[machine].tab, 날짜: o['날짜'], 거래처: o['거래처'], 품목: o['품목'], 규격: o['규격'], 생산량: o['생산량'], 작업지시번호: o['작업지시번호'], _sheetRow: r.sheet_row });
        });
      }
      const shipments = (await listRecords('moveOut')).map(pub).filter(r => r['거래처'] === '라지' && r['날짜'])
        .map(r => ({ 날짜: r['날짜'], 거래처: r['거래처'], 품목: r['품목'], 규격: r['규격'], 수량: r['수량'], 비고: r['비고'], 작업지시번호: r['작업지시번호'], _sheetRow: r._sheetRow }));
      const orders = (await enrichWorkOrders(await listRecords('workorders'))).filter(o => o['거래처'] === '라지');
      return send(200, { ok: true, today: todayRows, records, shipments, orders });
    }
    if (p === '/api/raji' && method === 'POST') {
      if (!b['규격']) return send(400, { ok: false, error: '규격은 필수입니다.' });
      const records = await listRecords('raji');
      const id = b.id || `RJ-${todayKST().replace(/-/g, '')}-${String(records.length + 1).padStart(2, '0')}`;
      const lotRanges = Array.isArray(b.lotRanges) ? b.lotRanges.filter(Boolean) : [];
      const defects = Array.isArray(b.defects) ? b.defects.filter(d => d && (d.lot || d.내용)) : [];
      const measures = b.measures || {};
      const hasMeasure = ['al', 'gc', 'weight'].some(k => (measures[k] || []).some(v => String(v ?? '').trim() !== ''));
      const data = { id, 출고일: b['출고일'] || todayKST(), 규격: b['규격'], 작업지시번호: b['작업지시번호'] || '', 상태: b['상태'] || '생산완료',
        생산량: b['생산량'] || '', lotRanges, defects, measures, 체크리스트작성: !!lotRanges.length, 성적서작성: hasMeasure, 수정일: todayKST() };
      const found = records.find(r => r.data.id === id);
      if (found) await updateRecord(found, data); else await insertTop('raji', data);
      return send(200, { ok: true, id });
    }
    return send(404, { ok: false, error: 'DB 모드에서 지원하지 않는 요청입니다: ' + method + ' ' + p });
  } catch (e) {
    console.error(e);
    return send(502, { ok: false, error: '데이터베이스 처리 중 오류가 발생했습니다: ' + e.message });
  }
}

// ---- 서비스 계정 Sheets 클라이언트 ----
function serviceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
  if (raw) {
    try { return JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')); } catch { throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON 형식이 올바르지 않습니다.'); }
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '';
  const key = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (email && key) return { client_email: email, private_key: key };
  return null;
}
function syncSheetsClient() {
  const sa = serviceAccount();
  if (!sa) throw new Error('서비스 계정이 설정되지 않았습니다. GOOGLE_SERVICE_ACCOUNT_JSON 환경변수를 넣으세요.');
  const auth = new google.auth.JWT({ email: sa.client_email, key: sa.private_key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  return google.sheets({ version: 'v4', auth });
}
async function sheetMeta(sheets) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))' });
  return meta.data.sheets || [];
}
async function ensureSheetTab(sheets, tab, headers, headerRow = 1) {
  let sh = (await sheetMeta(sheets)).find(x => x.properties.title === tab);
  if (!sh) {
    const r = await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] } });
    sh = { properties: r.data.replies[0].addSheet.properties };
    if (headers) await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${tab}!A${headerRow}:${col(headers.length)}${headerRow}`, valueInputOption: 'USER_ENTERED', requestBody: { values: [headers] } });
  }
  // 숨은 ID 열(AA) 확보 + 숨기기
  const grid = sh.properties.gridProperties || {};
  const requests = [];
  if ((grid.columnCount || 0) < ID_COL) requests.push({ appendDimension: { sheetId: sh.properties.sheetId, dimension: 'COLUMNS', length: ID_COL - (grid.columnCount || 0) } });
  requests.push({ updateDimensionProperties: { range: { sheetId: sh.properties.sheetId, dimension: 'COLUMNS', startIndex: ID_COL - 1, endIndex: ID_COL }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } });
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
  return sh.properties.sheetId;
}
async function readSheetValues(sheets, tab, range) {
  try {
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${tab}!${range}` });
    return r.data.values || [];
  } catch (e) {
    if (/Unable to parse range|not found/i.test(e.message)) return null;
    throw e;
  }
}
function cellData(v) {
  if (v === '' || v == null) return { userEnteredValue: { stringValue: '' } };
  if (typeof v === 'boolean') return { userEnteredValue: { stringValue: v ? 'Y' : '' } };
  if (typeof v === 'number') return { userEnteredValue: { numberValue: v } };
  const str = String(v);
  const dm = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dm) return { userEnteredValue: { numberValue: Date.UTC(+dm[1], +dm[2] - 1, +dm[3]) / 86400000 + 25569 }, userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } };
  if (/^-?\d+(\.\d+)?$/.test(str) && !/^0\d/.test(str)) return { userEnteredValue: { numberValue: Number(str) } };
  return { userEnteredValue: { stringValue: str } };
}
function sheetValue(data, field, ds) {
  let v = data[field.name];
  if (field.name === '공정' && !v) v = stageOf(data, ds.machine);
  if (ds.raji) {
    if (['lotRanges', 'defects', 'measures'].includes(field.name)) v = JSON.stringify(v || (field.name === 'measures' ? {} : []));
    if (['체크리스트작성', '성적서작성'].includes(field.name)) v = v ? 'Y' : '';
  }
  return v ?? '';
}
function parseSheetRow(ds, r) {
  const data = {};
  ds.fields.forEach(f => {
    let v = r[f.col - 1] || '';
    if (ds.raji) {
      if (['lotRanges', 'defects'].includes(f.name)) { try { v = JSON.parse(v || '[]'); } catch { v = []; } }
      if (f.name === 'measures') { try { v = JSON.parse(v || '{}'); } catch { v = {}; } }
      if (['체크리스트작성', '성적서작성'].includes(f.name)) v = v === 'Y';
    }
    data[f.name] = v;
  });
  return data;
}
async function readDatasetSheet(sheets, ds) {
  const values = await readSheetValues(sheets, ds.tab, `A${ds.firstRow}:${col(ID_COL)}10000`);
  if (values === null) return null;
  return values.map((r, i) => ({ sheetRow: ds.firstRow + i, id: String(r[ID_COL - 1] || '').trim(), data: parseSheetRow(ds, r) }))
    .filter(x => x.id || String(x.data[ds.keyField] ?? '').trim());
}
async function snapshots(dataset) {
  const r = await q('SELECT * FROM sync_snapshots WHERE dataset=$1', [dataset]);
  return new Map(r.rows.map(x => [x.record_id, x]));
}
async function saveSnapshot(dataset, id, tab, sheetRow, data) {
  await q(`INSERT INTO sync_snapshots(dataset,record_id,sheet_tab,sheet_row,data,updated_at) VALUES($1,$2,$3,$4,$5,now())
    ON CONFLICT(dataset,record_id) DO UPDATE SET sheet_tab=$3,sheet_row=$4,data=$5,updated_at=now()`,
    [dataset, id, tab, sheetRow, JSON.stringify(data)]);
}
async function addConflict(dataset, id, dbData, sheetData, snapData) {
  const open = await q(`SELECT id FROM sync_conflicts WHERE dataset=$1 AND record_id=$2 AND status='open'`, [dataset, id]);
  if (open.rows.length) {
    await q('UPDATE sync_conflicts SET db_data=$2,sheet_data=$3,snapshot_data=$4 WHERE id=$1',
      [open.rows[0].id, dbData ? JSON.stringify(dbData) : null, sheetData ? JSON.stringify(sheetData) : null, snapData ? JSON.stringify(snapData) : null]);
  } else {
    await q('INSERT INTO sync_conflicts(dataset,record_id,db_data,sheet_data,snapshot_data) VALUES($1,$2,$3,$4,$5)',
      [dataset, id, dbData ? JSON.stringify(dbData) : null, sheetData ? JSON.stringify(sheetData) : null, snapData ? JSON.stringify(snapData) : null]);
  }
}
async function allDbRecords(dataset) {
  const d = DATASETS[dataset];
  const r = await q(`SELECT * FROM ${d.table} WHERE dataset=$1 ORDER BY sheet_row ASC NULLS LAST`, [dataset]);
  return r.rows;
}

// ---- 동기화: 시트 -> DB ----
async function pullDataset(sheets, name, ds) {
  const sheetRows = await readDatasetSheet(sheets, ds);
  if (sheetRows === null) return { skipped: true };
  const dbRows = await allDbRecords(name);
  const dbById = new Map(dbRows.map(r => [r.id, r]));
  const snap = await snapshots(name);
  const seen = new Set();
  let conflicts = 0;
  // 대량 삭제 가드
  const missing = [...snap.keys()].filter(id => !sheetRows.some(x => x.id === id));
  if (missing.length > 20 && missing.length > snap.size * 0.1)
    throw new Error(`${ds.tab} 탭에서 ${missing.length}행이 한 번에 사라져 동기화를 중단했습니다. 시트에서 실수로 지웠는지 확인하세요.`);
  for (const sr of sheetRows) {
    if (!sr.id) {
      // 시트에서 직접 추가한 행: 새 기록으로 받아들이고 ID 부여 (반영 때 시트에 적어줌)
      const id = ds.raji && sr.data.id ? 'raji:' + sr.data.id : newId();
      if (dbById.has(id)) { sr.id = id; }
      else {
        await q(`UPDATE ${ds.table} SET sheet_row=sheet_row+1 WHERE dataset=$1 AND deleted_at IS NULL AND sheet_row>=$2`, [name, sr.sheetRow]);
        await q(`INSERT INTO ${ds.table}(id,dataset,machine,record_type,sheet_tab,sheet_row,data) VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [id, name, ds.machine || null, ds.type || null, ds.tab, sr.sheetRow, JSON.stringify(sr.data)]);
        seen.add(id);
        continue;
      }
    }
    seen.add(sr.id);
    const db = dbById.get(sr.id), sn = snap.get(sr.id);
    if (!db) {
      await q(`INSERT INTO ${ds.table}(id,dataset,machine,record_type,sheet_tab,sheet_row,data) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [sr.id, name, ds.machine || null, ds.type || null, ds.tab, sr.sheetRow, JSON.stringify(sr.data)]);
      await saveSnapshot(name, sr.id, ds.tab, sr.sheetRow, sr.data);
      continue;
    }
    if (db.deleted_at) { await q(`UPDATE ${ds.table} SET deleted_at=NULL, sheet_row=$1, data=$2, version=version+1, updated_at=now() WHERE id=$3`, [sr.sheetRow, JSON.stringify(sr.data), sr.id]); await saveSnapshot(name, sr.id, ds.tab, sr.sheetRow, sr.data); continue; }
    const sheetChanged = !sn || !sameData(sr.data, sn.data);
    const dbChanged = db.deleted_at ? true : (!sn || !sameData(db.data, sn.data));
    if (sheetChanged && dbChanged && !sameData(sr.data, db.data)) {
      const merged = db.data && db.data._prodId ? { ...sr.data, _prodId: db.data._prodId } : sr.data;
      await q(`UPDATE ${ds.table} SET sheet_row=$1, data=$2, version=version+1, updated_at=now() WHERE id=$3`, [sr.sheetRow, JSON.stringify(merged), sr.id]);
      await saveSnapshot(name, sr.id, ds.tab, sr.sheetRow, sr.data);
      continue;
    }
    if (sheetChanged) {
      const merged = db.data && db.data._prodId ? { ...sr.data, _prodId: db.data._prodId } : sr.data;
      await q(`UPDATE ${ds.table} SET data=$2, sheet_row=$3, deleted_at=NULL, version=version+1, updated_at=now() WHERE id=$1`,
        [sr.id, JSON.stringify(merged), sr.sheetRow]);
      await saveSnapshot(name, sr.id, ds.tab, sr.sheetRow, sr.data);
    } else if (!db.deleted_at && db.sheet_row !== sr.sheetRow && !dbChanged) {
      await q(`UPDATE ${ds.table} SET sheet_row=$2 WHERE id=$1`, [sr.id, sr.sheetRow]);
      await saveSnapshot(name, sr.id, ds.tab, sr.sheetRow, sn.data);
    }
  }
  // 시트에서 지운 행
  for (const [id, sn] of snap) {
    if (seen.has(id)) continue;
    const db = dbById.get(id);
    if (!db || db.deleted_at) { await q('DELETE FROM sync_snapshots WHERE dataset=$1 AND record_id=$2', [name, id]); continue; }
    if (!sameData(db.data, sn.data)) { await addConflict(name, id, db.data, null, sn.data); conflicts++; continue; }
    await deleteRecord(db);
    await q('DELETE FROM sync_snapshots WHERE dataset=$1 AND record_id=$2', [name, id]);
  }
  return { conflicts };
}

// ---- 동기화: DB -> 시트 ----
async function pushDataset(sheets, name, ds) {
  const open = await q(`SELECT COUNT(*)::int AS c FROM sync_conflicts WHERE dataset=$1 AND status='open'`, [name]);
  if (open.rows[0].c) return { conflicts: open.rows[0].c };
  const sheetId = await ensureSheetTab(sheets, ds.tab, ds.headers, ds.headerRow || 1);
  const dbRows = (await allDbRecords(name)).filter(r => !r.deleted_at);
  const snap = await snapshots(name);
  const sheetRows = (await readDatasetSheet(sheets, ds)) || [];
  const sheetById = new Map(sheetRows.filter(x => x.id).map(x => [x.id, x]));
  const requests = [];
  // 삭제: 스냅샷에 있는데 DB에서 지운 행 (아래쪽부터)
  const dbIds = new Set(dbRows.map(r => r.id));
  const toDelete = sheetRows.filter(x => x.id && snap.has(x.id) && !dbIds.has(x.id)).sort((a, b) => b.sheetRow - a.sheetRow);
  toDelete.forEach(x => requests.push({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: x.sheetRow - 1, endIndex: x.sheetRow } } }));
  // 신규: 시트에 없는 DB 행을 제자리(맨 위 등)에 삽입 (위쪽부터)
  const toInsert = dbRows.filter(r => !sheetById.has(r.id)).sort((a, b) => a.sheet_row - b.sheet_row);
  toInsert.forEach(r => requests.push({ insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: r.sheet_row - 1, endIndex: r.sheet_row }, inheritFromBefore: false } }));
  if (requests.length) await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
  // 변경/신규 행 값 쓰기 (연속 열 구간 단위 updateCells, 숨은 ID 포함)
  const writeReqs = [];
  for (const r of dbRows) {
    const sn = snap.get(r.id);
    const isNew = !sheetById.has(r.id);
    const sheetStage = sheetById.get(r.id) ? sheetById.get(r.id).data['공정'] : '';
    if (!isNew && sn && sameData(r.data, sn.data) && sn.sheet_row === r.sheet_row && (sheetStage || '') === (stageOf(r.data, ds.machine) || '')) continue;
    const cells = ds.fields.map(f => ({ col: f.col, value: sheetValue(r.data, f, ds) }));
    cells.push({ col: ID_COL, value: r.id });
    cells.sort((a, b) => a.col - b.col);
    let seg = [cells[0]];
    const flush = () => writeReqs.push({ updateCells: {
      range: { sheetId, startRowIndex: r.sheet_row - 1, endRowIndex: r.sheet_row, startColumnIndex: seg[0].col - 1, endColumnIndex: seg[seg.length - 1].col },
      rows: [{ values: seg.map(c => cellData(c.value)) }], fields: 'userEnteredValue,userEnteredFormat.numberFormat' } });
    for (let i = 1; i < cells.length; i++) {
      if (cells[i].col === seg[seg.length - 1].col + 1) seg.push(cells[i]);
      else { flush(); seg = [cells[i]]; }
    }
    flush();
  }
  for (let i = 0; i < writeReqs.length; i += 500)
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests: writeReqs.slice(i, i + 500) } });
  // 헤더 행 숨은 ID 제목
  const headerRow = ds.headerRow || Math.max(1, ds.firstRow - 1);
  await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${ds.tab}!${col(ID_COL)}${headerRow}`, valueInputOption: 'RAW', requestBody: { values: [['_id']] } });
  for (const r of dbRows) await saveSnapshot(name, r.id, ds.tab, r.sheet_row, r.data);
  for (const [id] of snap) if (!dbIds.has(id)) await q('DELETE FROM sync_snapshots WHERE dataset=$1 AND record_id=$2', [name, id]);
  return { conflicts: 0 };
}

// ---- 문서형 데이터(입력목록·입고구분·출고구분) 동기화 ----
function parseListsSheet(values) {
  const lists = Object.fromEntries(LIST_NAMES.map(n => [n, []]));
  (values || []).slice(1).forEach(r => r.forEach((v, i) => { if (v && String(v).trim() && LIST_NAMES[i]) lists[LIST_NAMES[i]].push(String(v).trim()); }));
  if (String((values && values[0] && values[0][11]) || '').trim() !== '설비') lists['설비'] = ['2호기','3호기','5호기'];
  return { lists };
}
function parseCategorySheet(values) {
  if (!values || !values.length) return null;
  const categories = values.slice(1).map(r => String(r[0] || '').trim()).filter(Boolean);
  const specs = {};
  (values[0] || []).slice(1, ID_COL - 1).forEach((h, j) => {
    const name = String(h || '').trim(); if (!name || name === '_id') return;
    specs[name] = values.slice(1).map(r => String(r[j + 1] || '').trim()).filter(Boolean);
  });
  if (!categories.length && !Object.keys(specs).length) return null;
  const merged = [...categories];
  Object.keys(specs).forEach(k => { if (!merged.includes(k)) merged.push(k); });
  return { categories: merged, specs };
}
const DOC_DATASETS = [
  { name: 'lists', table: 'master_lists', id: 'lists', tab: '입력목록', parse: parseListsSheet },
  { name: 'cat_in', table: 'categories', id: 'cat_in', tab: '입고구분', parse: parseCategorySheet },
  { name: 'cat_out', table: 'categories', id: 'cat_out', tab: '출고구분', parse: parseCategorySheet },
];
async function pullDoc(sheets, doc) {
  const values = await readSheetValues(sheets, doc.tab, `A1:${col(ID_COL)}500`);
  if (values === null) return { skipped: true };
  const sheetData = doc.parse(values);
  if (!sheetData) return { skipped: true };
  const dbDoc = await getDoc(doc.table, doc.name, doc.id);
  const sn = (await snapshots(doc.name)).get(doc.id);
  const sheetChanged = !sn || !sameData(sheetData, sn.data);
  const dbChanged = !dbDoc || !sn || !sameData(dbDoc.data, sn.data);
  if (sheetChanged && dbChanged && dbDoc && !sameData(sheetData, dbDoc.data)) {
    await addConflict(doc.name, doc.id, dbDoc.data, sheetData, sn ? sn.data : null);
    return { conflicts: 1 };
  }
  if (sheetChanged) {
    await putDoc(doc.table, doc.name, doc.id, sheetData, doc.tab);
    await saveSnapshot(doc.name, doc.id, doc.tab, 2, sheetData);
  }
  return { conflicts: 0 };
}
async function pushDoc(sheets, doc) {
  const open = await q(`SELECT COUNT(*)::int AS c FROM sync_conflicts WHERE dataset=$1 AND status='open'`, [doc.name]);
  if (open.rows[0].c) return { conflicts: open.rows[0].c };
  const dbDoc = await getDoc(doc.table, doc.name, doc.id);
  if (!dbDoc) return { skipped: true };
  const sn = (await snapshots(doc.name)).get(doc.id);
  if (sn && sameData(dbDoc.data, sn.data)) return { conflicts: 0 };
  await ensureSheetTab(sheets, doc.tab, null);
  let values;
  if (doc.name === 'lists') {
    const lists = { ...(dbDoc.data.lists || {}) }; if (!lists['설비']) lists['설비'] = ['2호기','3호기','5호기'];
    const max = Math.max(0, ...LIST_NAMES.map(n => (lists[n] || []).length));
    values = [LIST_NAMES.map(n => n)];
    for (let i = 0; i < max; i++) values.push(LIST_NAMES.map(n => (lists[n] || [])[i] || ''));
  } else {
    const { categories = [], specs = {} } = dbDoc.data;
    const specNames = Object.keys(specs);
    const max = Math.max(categories.length, ...specNames.map(n => specs[n].length), 0);
    values = [[doc.name === 'cat_in' ? '입고 구분' : '출고 구분', ...specNames]];
    for (let i = 0; i < max; i++) values.push([categories[i] || '', ...specNames.map(n => specs[n][i] || '')]);
  }
  const width = Math.max(...values.map(v => v.length));
  await sheets.spreadsheets.values.clear({ spreadsheetId: SHEET_ID, range: `${doc.tab}!A1:${col(Math.max(width, 26))}500` });
  await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${doc.tab}!A1:${col(width)}${values.length}`, valueInputOption: 'USER_ENTERED', requestBody: { values } });
  await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${doc.tab}!${col(ID_COL)}1:${col(ID_COL)}2`, valueInputOption: 'RAW', requestBody: { values: [['_id'], [doc.id]] } });
  await saveSnapshot(doc.name, doc.id, doc.tab, 2, dbDoc.data);
  return { conflicts: 0 };
}

// ---- 재고 동기화 (조정값만 양방향, 나머지는 시트 계산값을 가져옴) ----
const INV_BLOCKS = [[1, '알루미늄', 'G', 'X'], [8, '유리섬유', 'N', 'Y'], [15, '필름', 'U', 'Z']];
function parseInventorySheet(values) {
  const items = [];
  for (let i = 1; i < (values || []).length; i++) for (const [c, cat, , idLetter] of INV_BLOCKS) {
    const spec = String(values[i][c + 1] || '').trim(); if (!spec) continue;
    items.push({ id: String(values[i][colIndex(idLetter) - 1] || '').trim() || `inv:${cat}:${spec}`, sheetRow: i + 1,
      data: { category: cat, spec, inQty: values[i][c + 2] || '', outQty: values[i][c + 3] || '', baseQty: values[i][c + 4] || '',
        adjustQty: values[i][c + 5] || '', sheetStock: numVal(values[i][c + 6]) } });
  }
  return items;
}
function colIndex(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
async function pullInventory(sheets) {
  const values = await readSheetValues(sheets, '재고', 'A1:Z200');
  if (values === null) return { skipped: true };
  const items = parseInventorySheet(values);
  const snap = await snapshots('inventory');
  let conflicts = 0;
  for (const it of items) {
    const db = await q('SELECT * FROM inventory_items WHERE id=$1', [it.id]);
    const row = db.rows[0], sn = snap.get(it.id);
    if (!row) {
      await q(`INSERT INTO inventory_items(id,dataset,sheet_tab,sheet_row,data) VALUES($1,'inventory','재고',$2,$3)`, [it.id, it.sheetRow, JSON.stringify(it.data)]);
      await saveSnapshot('inventory', it.id, '재고', it.sheetRow, it.data);
      continue;
    }
    const sheetAdjChanged = !sn || norm(it.data.adjustQty) !== norm(sn.data.adjustQty);
    const dbAdjChanged = !sn || norm(row.data.adjustQty) !== norm(sn.data.adjustQty);
    if (sheetAdjChanged && dbAdjChanged && norm(it.data.adjustQty) !== norm(row.data.adjustQty)) {
      await addConflict('inventory', it.id, row.data, it.data, sn ? sn.data : null);
      conflicts++;
      continue;
    }
    if (!dbAdjChanged) {
      await q(`UPDATE inventory_items SET data=$2, sheet_row=$3, deleted_at=NULL, version=version+1, updated_at=now() WHERE id=$1`,
        [it.id, JSON.stringify(it.data), it.sheetRow]);
      await saveSnapshot('inventory', it.id, '재고', it.sheetRow, it.data);
    }
  }
  return { conflicts };
}
async function pushInventory(sheets) {
  const open = await q(`SELECT COUNT(*)::int AS c FROM sync_conflicts WHERE dataset='inventory' AND status='open'`);
  if (open.rows[0].c) return { conflicts: open.rows[0].c };
  const snap = await snapshots('inventory');
  const rows = (await q(`SELECT * FROM inventory_items WHERE dataset='inventory' AND deleted_at IS NULL`)).rows;
  const data = [];
  for (const r of rows) {
    const block = INV_BLOCKS.find(([, cat]) => cat === r.data.category); if (!block) continue;
    const sn = snap.get(r.id);
    if (!sn || norm(r.data.adjustQty) !== norm(sn.data.adjustQty))
      data.push({ range: `재고!${block[2]}${r.sheet_row}`, values: [[r.data.adjustQty === '' ? '' : numVal(r.data.adjustQty)]] });
    data.push({ range: `재고!${block[3]}${r.sheet_row}`, values: [[r.id]] });
  }
  if (data.length) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { valueInputOption: 'USER_ENTERED', data } });
  for (const r of rows) await saveSnapshot('inventory', r.id, '재고', r.sheet_row, r.data);
  return { conflicts: 0 };
}

// ---- 이관 + 동기화 실행 ----
async function migrateSheetToDb(sheetsArg) {
  await ensureSchema();
  const sheets = sheetsArg || syncSheetsClient();
  const counts = {};
  for (const [name, ds] of Object.entries(DATASETS)) {
    if (ds.headers) await ensureSheetTab(sheets, ds.tab, ds.headers, ds.headerRow || 1);
    else await ensureSheetTab(sheets, ds.tab, null);
    const rows = (await readDatasetSheet(sheets, ds)) || [];
    for (const sr of rows) {
      const id = sr.id || (ds.raji && sr.data.id ? 'raji:' + sr.data.id : newId());
      await q(`INSERT INTO ${ds.table}(id,dataset,machine,record_type,sheet_tab,sheet_row,data) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(id) DO UPDATE SET dataset=$2,machine=$3,record_type=$4,sheet_tab=$5,sheet_row=$6,data=$7,deleted_at=NULL,updated_at=now()`,
        [id, name, ds.machine || null, ds.type || null, ds.tab, sr.sheetRow, JSON.stringify(sr.data)]);
      await saveSnapshot(name, id, ds.tab, sr.sheetRow, sr.data);
    }
    counts[name] = rows.length;
    // 숨은 ID를 시트에 적어 이후 동기화가 행 번호가 아닌 ID로 찾게 한다
    const dbRows = (await allDbRecords(name)).filter(r => !r.deleted_at);
    if (dbRows.length) {
      await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { valueInputOption: 'RAW',
        data: dbRows.map(r => ({ range: `${ds.tab}!${col(ID_COL)}${r.sheet_row}`, values: [[r.id]] })) } });
    }
    const headerRow = ds.headerRow || Math.max(1, ds.firstRow - 1);
    await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: `${ds.tab}!${col(ID_COL)}${headerRow}`, valueInputOption: 'RAW', requestBody: { values: [['_id']] } });
  }
  for (const doc of DOC_DATASETS) { await pullDoc(sheets, doc); counts[doc.name] = 1; }
  await pullInventory(sheets);
  const invCount = await q(`SELECT COUNT(*)::int AS c FROM inventory_items WHERE dataset='inventory' AND deleted_at IS NULL`);
  counts.inventory = invCount.rows[0].c;
  // 레시피가 비어 있으면 시드 26개는 시트 방식 ensureRecipeTab이 만들던 것을 이관 시점에 보장하지 않는다.
  // (시트에 레시피 탭이 있으면 그대로 이관되고, 없으면 빈 목록으로 시작해 시트에서 채운 뒤 가져오면 된다.)
  const emails = (process.env.ALLOWED_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  for (const email of emails) await q('INSERT INTO users(email) VALUES($1) ON CONFLICT(email) DO NOTHING', [email]);
  await setState('migration', { done: true, at: new Date().toISOString(), counts });
  await setState('lastSync', { at: new Date().toISOString(), direction: 'migrate' });
  readyCache = { t: Date.now(), v: true };
  return counts;
}
let syncRunning = false;
async function runSync(direction = 'both') {
  if (!DATABASE_URL) throw new Error('DATABASE_URL이 설정되지 않았습니다.');
  if (syncRunning) throw new Error('동기화가 이미 진행 중입니다.');
  syncRunning = true;
  try {
    await ensureSchema();
    const sheets = syncSheetsClient();
    const mig = await getState('migration');
    if (!mig || !mig.done) {
      if (direction === 'push') throw new Error('먼저 시트에서 가져오기(이관)를 실행하세요.');
      const counts = await migrateSheetToDb(sheets);
      return { migrated: true, counts, at: new Date().toISOString() };
    }
    let conflicts = 0;
    if (direction === 'pull') { // DB가 기준: 새로고침(both)은 시트 값을 가져오지 않는다
      for (const [name, ds] of Object.entries(DATASETS)) conflicts += (await pullDataset(sheets, name, ds)).conflicts || 0;
      for (const doc of DOC_DATASETS) conflicts += (await pullDoc(sheets, doc)).conflicts || 0;
      conflicts += (await pullInventory(sheets)).conflicts || 0;
    }
    if (false) {
      const before = await syncStatus();
      for (const [name, ds] of Object.entries(DATASETS)) conflicts += (await pullDataset(sheets, name, ds)).conflicts || 0;
      for (const doc of DOC_DATASETS) conflicts += (await pullDoc(sheets, doc)).conflicts || 0;
      conflicts += (await pullInventory(sheets)).conflicts || 0;
      if (conflicts) throw Object.assign(new Error('양쪽에서 다르게 바뀐 항목이 있어 반영을 중단했습니다. 충돌을 먼저 해결하세요.'), { conflicts });
      void before;
    }
    if (direction === 'push' || direction === 'both') {
      if (conflicts) throw Object.assign(new Error('양쪽에서 다르게 바뀐 항목이 있어 시트 반영을 중단했습니다. 충돌을 먼저 해결하세요.'), { conflicts });
      for (const [name, ds] of Object.entries(DATASETS)) conflicts += (await pushDataset(sheets, name, ds)).conflicts || 0;
      for (const doc of DOC_DATASETS) conflicts += (await pushDoc(sheets, doc)).conflicts || 0;
      conflicts += (await pushInventory(sheets)).conflicts || 0;
      if (conflicts) throw Object.assign(new Error('충돌이 있어 일부를 반영하지 못했습니다.'), { conflicts });
    }
    const at = new Date().toISOString();
    await setState('lastSync', { at, direction });
    return { at, conflicts };
  } finally { syncRunning = false; }
}
async function resolveConflict(id, choice) {
  const r = await q(`SELECT * FROM sync_conflicts WHERE id=$1 AND status='open'`, [id]);
  const c = r.rows[0]; if (!c) throw new Error('충돌을 찾지 못했습니다.');
  const doc = DOC_DATASETS.find(d => d.name === c.dataset);
  if (choice === 'sheet') {
    if (doc) {
      await putDoc(doc.table, doc.name, doc.id, c.sheet_data, doc.tab);
      await saveSnapshot(doc.name, doc.id, doc.tab, 2, c.sheet_data);
    } else if (c.dataset === 'inventory') {
      await q(`UPDATE inventory_items SET data=$2, deleted_at=NULL, version=version+1, updated_at=now() WHERE id=$1`, [c.record_id, JSON.stringify(c.sheet_data)]);
      const row = (await q('SELECT sheet_row FROM inventory_items WHERE id=$1', [c.record_id])).rows[0];
      await saveSnapshot('inventory', c.record_id, '재고', row ? row.sheet_row : null, c.sheet_data);
    } else {
      const ds = DATASETS[c.dataset];
      if (c.sheet_data === null) {
        const db = (await allDbRecords(c.dataset)).find(x => x.id === c.record_id);
        if (db && !db.deleted_at) await deleteRecord(db);
        await q('DELETE FROM sync_snapshots WHERE dataset=$1 AND record_id=$2', [c.dataset, c.record_id]);
      } else {
        await q(`UPDATE ${ds.table} SET data=$2, deleted_at=NULL, version=version+1, updated_at=now() WHERE id=$1`, [c.record_id, JSON.stringify(c.sheet_data)]);
        const db = (await allDbRecords(c.dataset)).find(x => x.id === c.record_id);
        await saveSnapshot(c.dataset, c.record_id, ds.tab, db ? db.sheet_row : ds.firstRow, c.sheet_data);
      }
    }
  }
  // choice==='db'이면 스냅샷을 그대로 둬서 다음 반영 때 DB 값이 시트로 간다
  await q(`UPDATE sync_conflicts SET status='resolved', resolved_at=now() WHERE id=$1`, [id]);
  return { ok: true };
}
async function recordLogin(email, name) {
  if (!DATABASE_URL || !email) return;
  try { await ensureSchema(); await q(`INSERT INTO users(email,name,last_login_at) VALUES($1,$2,now()) ON CONFLICT(email) DO UPDATE SET name=$2,last_login_at=now()`, [email, name || null]); }
  catch (e) { console.error('사용자 기록 실패', e.message); }
}
module.exports = { DATABASE_URL, dbReady, syncStatus, handleDbApi, runSync, resolveConflict, migrateSheetToDb, ensureSchema, recordLogin, serviceAccount };
