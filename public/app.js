/* SJ테크 ERP - 프론트엔드. 저장·로그인은 서버(/api, /auth/google)가 실제로 처리한다.
   Lot No. 생산 Lot 자동기입 없음. 생산량은 팝업이 아니라 목록에서 기록마다 따로 입력·저장한다.
   라지성적서는 출고 전 작업지시를 기준으로 표시한다. */
const $=s=>document.querySelector(s);
let me=null, lists={}, recipes=[], syncInfo=null, syncing=false, state={page:'dashboard', machine:'2', tab:'prod', mobileMenuOpen:false, masterTab:'categories', month:'', woNew:false};
const M={ '2':{name:'2호기', work:['알루미늄','유리섬유','리와인더']}, '5':{name:'5호기', work:['알루미늄','유리섬유','리와인더','프레스','히터온도','보조온도']}, '3':{name:'3호기', work:['알루미늄','리와인더','리와인더스피드','온도1','온도2']} };
const apiCache=new Map(); const API_TTL=120000;
// 저장 후에는 관련 목록 캐시만 지운다 (전부 지우면 메뉴 이동·목록 재조회가 전부 시트 왕복이 된다)
function invalidateApiCache(p){
  const map=[['/api/workorders',['/api/workorders','/api/raji']],
    ['/api/production',['/api/production','/api/inventory','/api/workorders','/api/raji']],
    ['/api/workdata',['/api/workdata']],
    ['/api/movements',['/api/movements','/api/inventory','/api/workorders','/api/raji']],
    ['/api/inspection',['/api/inspection']],['/api/lists',['/api/lists']],
    ['/api/raji',['/api/raji']],['/api/inventory',['/api/inventory']]];
  const hit=map.find(([k])=>p.startsWith(k));
  if(!hit){ apiCache.clear(); return; }
  for(const key of [...apiCache.keys()]) if(hit[1].some(pre=>key.startsWith(pre))) apiCache.delete(key);
}
async function api(p, opt={}){
  const {keepCache, ...fetchOpt}=opt;
  const method=fetchOpt.method||'GET';
  if(method==='GET'&&p!=='/api/me'&&p!=='/api/workorders/new-badge'){ const hit=apiCache.get(p); if(hit&&Date.now()-hit.t<API_TTL) return hit.v; }
  const r=await fetch(p, {headers:{'Content-Type':'application/json'}, ...fetchOpt});
  const j=await r.json().catch(()=>({ok:false,error:'서버 응답을 읽지 못했습니다.'}));
  if(r.status===401 && p!=='/api/me'){ location.href='/auth/google'; throw new Error('로그인 화면으로 이동합니다.'); }
  if(!r.ok) throw new Error(j.error||('HTTP '+r.status));
  if(method==='GET'&&p!=='/api/me'&&p!=='/api/workorders/new-badge') apiCache.set(p,{t:Date.now(),v:j});
  else if(method!=='GET'&&!keepCache) invalidateApiCache(p);
  return j;
}
// 낙관적 저장: 팝업을 먼저 닫고 화면에 먼저 반영한 뒤 실제 저장은 뒤에서 한다.
// 실패하면 알리고 해당 목록을 서버 값으로 다시 불러온다.
let pendingSaves=0;
function showPending(){
  let el=document.getElementById('save-pending');
  if(!el){ el=document.createElement('div'); el.id='save-pending'; el.textContent='저장 중…';
    el.style.cssText='position:fixed;right:16px;bottom:16px;z-index:9999;background:#1c2128;color:#fff;padding:8px 14px;border-radius:999px;font-size:14px;box-shadow:0 4px 16px rgba(0,0,0,.25)';
    document.body.appendChild(el); }
  el.style.display=pendingSaves?'':'none';
}
window.addEventListener('beforeunload',e=>{ if(pendingSaves>0){ e.preventDefault(); e.returnValue=''; } });
let saveQueue=Promise.resolve();
function optimisticSave(requestFn, onOk, resyncPaths){
  pendingSaves++; showPending();
  // 연속 입력·삭제 저장이 순서가 바뀌어 옛 값이 마지막에 덮지 않게 한 건씩 보낸다.
  saveQueue=saveQueue.then(()=>requestFn()).then(r=>{ (resyncPaths||[]).forEach(p=>invalidateApiCache(p)); if(onOk) onOk(r); }).catch(err=>{
    alert('저장하지 못했습니다: '+err.message+'\n목록을 서버 값으로 다시 불러옵니다.');
    (resyncPaths||[]).forEach(p=>invalidateApiCache(p)); render();
  }).finally(()=>{ pendingSaves--; showPending(); });
}
function patchCache(path, fn){ const hit=apiCache.get(path); if(hit){ fn(hit.v); hit.t=Date.now(); } }
function patchCachePrefix(prefix, fn){ for(const [key,hit] of apiCache) if(key.startsWith(prefix)){ fn(hit.v); hit.t=Date.now(); } }
function shiftRows(rows, fromRow, delta){ (rows||[]).forEach(r=>{ if(r._sheetRow>=fromRow) r._sheetRow+=delta; }); }
function todayKST(){ return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul'}).format(new Date()); }
function esc(s){ return String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function today(){ return todayKST(); }
if(localStorage.getItem('dark')==='1') document.body.classList.add('dark');
window.toggleDark=()=>{ const on=document.body.classList.toggle('dark'); localStorage.setItem('dark',on?'1':'0'); render(); };
// 목록 선택 칸: datalist는 값이 이미 들어 있으면 화살표를 눌러도 목록이 안 떠서,
// 클릭/화살표 시 전체 목록이 뜨는 커스텀 드롭다운을 쓴다. 직접 입력도 된다.
function comboOptions(arr, val){
  return (arr||[]).map(v=>`<button type="button" class="combo-option${String(v)===String(val??'')?' selected':''}" data-value="${esc(v)}" role="option" aria-selected="${String(v)===String(val??'')}">${esc(v)}</button>`).join('')
    + '<div class="combo-empty" hidden>목록에 없습니다. 직접 입력하세요.</div>';
}
function dl(name, arr, label, val=''){
  return `<label>${label}</label><div class="combo"><input class="combo-input" name="${name}" value="${esc(val)}" placeholder="선택 또는 입력" autocomplete="off" role="combobox" aria-expanded="false" aria-haspopup="listbox"><button type="button" class="combo-arrow" tabindex="-1" aria-label="${esc(label)} 목록 열기">▾</button><div class="combo-list" role="listbox" hidden>${comboOptions(arr,val)}</div></div>`;
}
function setComboOptions(input, arr){
  const combo=input&&input.closest('.combo'); if(!combo) return;
  const list=combo.querySelector('.combo-list');
  list.innerHTML=comboOptions(arr,input.value);
  if(!list.hidden) filterCombo(input);
}
// 네이버 자동완성처럼, 입력 글자가 포함된 항목만 실시간으로 좁혀 보여준다.
// 앞부분이 맞는 항목을 먼저, 그다음 중간에 포함된 항목 순으로 정렬한다.
function filterCombo(input){
  const combo=input.closest('.combo'), list=combo.querySelector('.combo-list');
  const q=input.value.trim().toLowerCase().replace(/\s+/g,'');
  const opts=[...list.querySelectorAll('.combo-option')];
  let shown=0;
  const rank=o=>{
    const v=o.dataset.value.toLowerCase().replace(/\s+/g,'');
    if(!q) return 0;
    if(v.startsWith(q)) return 0;
    if(v.includes(q)) return 1;
    return -1;
  };
  opts.sort((a,b)=>rank(a)-rank(b)).forEach(o=>{
    const hit=rank(o)>=0;
    o.hidden=!hit;
    o.classList.remove('active');
    if(hit){
      shown++;
      // 입력 글자와 맞는 부분을 굵게 표시
      const raw=o.dataset.value, idx=q?raw.toLowerCase().replace(/\s+/g,'').indexOf(q):-1;
      if(idx>=0&&raw.replace(/\s+/g,'')===raw){
        o.innerHTML=esc(raw.slice(0,idx))+'<mark>'+esc(raw.slice(idx,idx+q.length))+'</mark>'+esc(raw.slice(idx+q.length));
      }else o.textContent=raw;
      list.appendChild(o);
    }
  });
  const empty=list.querySelector('.combo-empty');
  if(empty){ empty.hidden=shown>0; list.appendChild(empty); }
  list.scrollTop=0;
}
function closeCombos(except){
  document.querySelectorAll('.combo').forEach(c=>{
    if(c===except) return;
    const list=c.querySelector('.combo-list'); if(list) list.hidden=true;
    c.classList.remove('up');
    const input=c.querySelector('.combo-input'); if(input) input.setAttribute('aria-expanded','false');
  });
}
function openCombo(combo){
  const input=combo.querySelector('.combo-input'), list=combo.querySelector('.combo-list');
  if(!input||!list) return;
  closeCombos(combo);
  // 열 때는 입력된 값이 있어도 전체 목록을 보여준다.
  list.querySelectorAll('.combo-option').forEach(o=>{
    o.hidden=false;
    o.textContent=o.dataset.value;
    const sel=o.dataset.value===input.value;
    o.classList.toggle('selected',sel);
    o.setAttribute('aria-selected',String(sel));
    o.classList.remove('active');
  });
  const empty=list.querySelector('.combo-empty');
  if(empty) empty.hidden=list.querySelectorAll('.combo-option').length>0;
  list.hidden=false;
  input.setAttribute('aria-expanded','true');
  // 팝업 아래쪽 칸이면 목록을 위로 띄운다.
  combo.classList.remove('up');
  const box=combo.closest('.modal .box');
  const bound=box?box.getBoundingClientRect():{top:0,bottom:window.innerHeight};
  const rect=combo.getBoundingClientRect();
  const need=Math.min(248,list.scrollHeight)+8;
  if(bound.bottom-rect.bottom<need && rect.top-bound.top>bound.bottom-rect.bottom) combo.classList.add('up');
  const sel=list.querySelector('.combo-option.selected');
  if(sel) sel.scrollIntoView({block:'nearest'});
}
function chooseComboOption(option){
  const combo=option.closest('.combo'), input=combo.querySelector('.combo-input');
  input.value=option.dataset.value;
  closeCombos();
  input.focus();
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.dispatchEvent(new Event('change',{bubbles:true}));
}
document.addEventListener('click',e=>{
  const option=e.target.closest('.combo-option');
  if(option){ chooseComboOption(option); return; }
  const arrow=e.target.closest('.combo-arrow');
  if(arrow){
    const combo=arrow.closest('.combo'), list=combo.querySelector('.combo-list');
    if(list.hidden){ openCombo(combo); combo.querySelector('.combo-input').focus(); }
    else closeCombos();
    return;
  }
  const input=e.target.closest('.combo-input');
  if(input){
    const combo=input.closest('.combo');
    // 이미 열려 있으면 입력해 좁힌 목록을 전체 목록으로 되돌리지 않는다.
    if(combo.querySelector('.combo-list').hidden) openCombo(combo);
    return;
  }
  if(!e.target.closest('.combo')) closeCombos();
});
document.addEventListener('input',e=>{
  const input=e.target.closest&&e.target.closest('.combo-input'); if(!input) return;
  const combo=input.closest('.combo'), list=combo.querySelector('.combo-list');
  if(list.hidden){
    // 선택으로 값이 채워진 합성 이벤트는 닫힌 목록을 다시 열지 않는다.
    // 실제 타이핑이면 목록을 열고 바로 좁혀 보여준다.
    if(!e.isTrusted) return;
    openCombo(combo);
  }
  filterCombo(input);
});
document.addEventListener('keydown',e=>{
  const input=e.target.closest&&e.target.closest('.combo-input'); if(!input) return;
  const combo=input.closest('.combo'), list=combo.querySelector('.combo-list');
  if(e.key==='Escape'){ closeCombos(); return; }
  if(e.key==='Tab'){ closeCombos(); return; }
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();
    if(list.hidden){ openCombo(combo); return; }
    const opts=[...list.querySelectorAll('.combo-option:not([hidden])')];
    if(!opts.length) return;
    let i=opts.findIndex(o=>o.classList.contains('active'));
    i=e.key==='ArrowDown'?(i+1)%opts.length:(i-1+opts.length)%opts.length;
    opts.forEach(o=>o.classList.remove('active'));
    opts[i].classList.add('active');
    opts[i].scrollIntoView({block:'nearest'});
    return;
  }
  if(e.key==='Enter'&&!list.hidden){
    const active=list.querySelector('.combo-option.active');
    if(active){ e.preventDefault(); chooseComboOption(active); }
  }
});
let curRows={}, curList={rows:[], rowHtml:null};
function monthBox(){ return `<span class="search"><input type="month" value="${state.month||''}" onchange="setMonth(this.value)" aria-label="월 선택">${state.month?'<button onclick="setMonth(\'\')">최근으로</button>':''}</span>`; }
window.setMonth=v=>{ state.month=v||''; render(); };
function searchBox(ph){ return `<span class="search"><input id="search" placeholder="${ph}" oninput="onSearch(this.value)" aria-label="검색"><span id="search-count" style="color:#667085;font-size:14px"></span></span>`; }
let searchTimer=null;
window.onSearch=q=>{
  q=String(q||'').trim();
  clearTimeout(searchTimer);
  if(!q||!curList.endpoint){
    const rows=q?curList.rows.filter(r=>Object.values(r).join(' ').toLowerCase().includes(q.toLowerCase())):curList.rows;
    curList.filtered=rows;
    const tb=document.getElementById('tbody'); if(tb) tb.innerHTML=rows.slice(0,100).map(curList.rowHtml).join('')||'<tr><td>검색 결과가 없습니다.</td></tr>';
    const c=document.getElementById('search-count'); if(c) c.textContent=q?rows.length+'건':'';
    return;
  }
  searchTimer=setTimeout(async()=>{
    const d=await api(curList.endpoint+'&q='+encodeURIComponent(q));
    const rows=sortSetRows(d.rows||[]);
    rows.forEach(r=>curRows[r._sheetRow]=r);
    curList.filtered=rows;
    const tb=document.getElementById('tbody'); if(tb) tb.innerHTML=rows.slice(0,100).map(curList.rowHtml).join('')||'<tr><td>검색 결과가 없습니다.</td></tr>';
    const c=document.getElementById('search-count'); if(c) c.textContent=rows.length+'건';
  },300);
};
function noteCell(kind,m,r){ return `<span class="qty"><input class="${kind==='work'?'work-inline':''}" value="${esc(r['비고'])}" id="note-${kind}-${r._sheetRow}" aria-label="비고" style="width:180px" onkeydown="if(event.key==='Enter'){event.preventDefault();saveNote('${kind}','${m}',${r._sheetRow});${kind==='work'?'focusNextWorkInput(this);':'this.blur();'}}" onblur="saveNote('${kind}','${m}',${r._sheetRow})"></span>`; }
window.focusNextWorkInput=el=>{
  const row=el.closest('tr'); if(!row) return;
  const inputs=[...row.querySelectorAll('.work-inline')], i=inputs.indexOf(el);
  const next=inputs[i+1]||row.nextElementSibling?.querySelector('.work-inline');
  if(next){ next.focus(); next.select(); } else el.blur();
};

async function init(){
  try{ me=await api('/api/me'); }catch(e){ $('#app').innerHTML=`<div class="card"><h2>서버에 연결하지 못했습니다</h2><p>${esc(e.message)}</p><p>서버가 실행 중인지, BASE_URL이 맞는지 확인하세요.</p></div>`; return; }
  if(!me.configured){ $('#app').innerHTML=`<div class="card"><h2>로그인이 아직 설정되지 않았습니다</h2><p>관리자가 Google OAuth 클라이언트 ID/SECRET과 BASE_URL을 설정해야 합니다. .env를 확인하세요.</p></div>`; return; }
  if(!me.loggedIn){ $('#app').innerHTML=`<div class="login-wrap">
    <div class="login-wave wave1"></div><div class="login-wave wave2"></div>
    <div class="login-card">
    <img class="login-logo-img" src="/logo.png" alt="SJ테크">
    <div><span class="login-badge">직원 전용</span></div>
    <p class="login-desc">Google 계정(@${esc(me.allowedDomain)})으로 로그인해야 사용할 수 있습니다.</p>
    <a href="/auth/google" class="login-btn"><span class="g-mark">G</span> Google 계정으로 로그인</a>
    <div class="login-info">ⓘ&nbsp; 승인된 Google 계정만 접속 가능합니다.<br>로그인 문의: 관리자(lcs@sjthn.com)</div>
    <p class="login-copy">SJ테크 ERP는 현장 작업일보와 작업데이터, 입출고와 재고를 관리하는 회사 내부 업무용 앱입니다.<br><a href="/privacy.html">개인정보처리방침</a> · © SJ테크. All rights reserved.</p>
    </div></div>`; return; }
  const [l,rec,cat,wo,inv]=await Promise.all([
    api('/api/lists').catch(e=>({lists:{},warning:'입력목록을 불러오지 못했습니다: '+e.message})),
    api('/api/recipes').catch(()=>({rows:[]})),
    api('/api/categories?ts='+Date.now()).catch(()=>null),
    api('/api/workorders').catch(()=>({rows:[]})),
    api('/api/inventory').catch(()=>({items:[]}))]);
  syncInfo=me.sync||null;
  lists=l.lists||{}; if(l.warning) alert(l.warning);
  recipes=rec.rows||[]; if(cat) categories=cat; workOrders=wo.rows||[]; invItems=inv.items||[];
  render();
  checkWoNew();
  // 메뉴를 눌렀을 때 바로 뜨도록 작업일보·작업데이터·입출고를 뒤에서 미리 불러온다.
  setTimeout(()=>{ ['2','5','3'].forEach(m=>{ api(`/api/production?machine=${m}&limit=500${state.month?'&month='+state.month:''}`).catch(()=>{}); api(`/api/workdata?machine=${m}&limit=500${state.month?'&month='+state.month:''}`).catch(()=>{}); });
  api('/api/movements?type=in&limit=500').catch(()=>{}); api('/api/movements?type=out&limit=500').catch(()=>{}); }, 1500);
}
const SIDE_ICONS={
grid:'<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
clip:'<rect x="5" y="4" width="14" height="18" rx="2"/><path d="M9 4a3 3 0 0 1 6 0M9 12l2 2 4-4"/>',
machine:'<path d="M4 15a8 8 0 1 1 16 0"/><path d="m12 15 4-5"/><path d="M3 19h18"/>',
moon:'<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z"/>',
sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
in:'<path d="M12 3v11m0 0 4-4m-4 4-4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
out:'<path d="M12 14V3m0 0 4 4m-4-4L8 7"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
box:'<path d="M12 3 4 7v10l8 4 8-4V7l-8-4Z"/><path d="M4 7l8 4 8-4M12 11v10"/>',
wrench:'<path d="M14.5 6.5a4 4 0 0 1 5.6-3.6l-3 3 1 2.6 2.6 1a4 4 0 0 1-5.2 4.5L7 22.5a2.1 2.1 0 0 1-3-3l8.5-8.5a4 4 0 0 1 2-4.5Z"/>',
book:'<path d="M5 4a2 2 0 0 1 2-2h13v18H7a2 2 0 0 0-2 2V4Z"/><path d="M5 20a2 2 0 0 1 2-2h13"/>'
};
function sideIcon(name){return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">${SIDE_ICONS[name]||''}</svg>`;}
function menu(){
  const items=[['dashboard','grid','현황판'],['sec','작업계획'],['wo','clip','작업지시'],['sec','작업일보'],['2','machine','2호기'],['5','machine','5호기'],['3','machine','3호기'],['sec','자재'],['in','in','입고'],['out','out','출고'],['inv','box','재고'],['sec','관리'],['insp','wrench','설비점검'],['sec','품질관리'],['raji','clip','라지성적서'],['ncr','wrench','부적합품 관리'],['sec','설정'],['master','book','기준정보'],['sched','clip','생산스케줄']];
  const low=invItems.filter(x=>x.low).length;
  const wait=(typeof workOrders!=='undefined'?workOrders:[]).filter(o=>(o['상태']||'대기')==='대기').length;
  return `<aside class="sidebar${state.mobileMenuOpen?' mobile-open':''}"><div class="brand"><div class="brand-mark">SJ</div><div><b>SJ테크 ERP</b><span>직원 전용</span></div><button class="mobile-menu-btn" onclick="toggleMobileMenu()" aria-expanded="${state.mobileMenuOpen?'true':'false'}" aria-label="메뉴 열기 닫기"><span class="mobile-menu-icon"><i></i><i></i><i></i></span>${state.mobileMenuOpen?'닫기':'메뉴'}</button></div>
  ${items.map(([k,icon,v])=>k==='sec'?`<div class="side-section">${icon}</div>`:`<button${k==='wo'?' id="menu-wo"':''} class="${state.page===k?'active':''}" onclick="go('${k}')">${icon?sideIcon(icon):''}${v}${k==='wo'&&state.woNew?' <span class="side-ndot">N</span>':''}${k==='wo'&&wait?` <span class="side-badge side-wait">대기 ${wait}</span>`:''}${k==='inv'&&low?` <span class="side-badge">부족 ${low}</span>`:''}</button>`).join('')}
  <div class="side-user"><div>${esc(me.name||me.email)}</div><div class="side-email">${esc(me.email)}</div>
  <button onclick="toggleDark()">${sideIcon(document.body.classList.contains('dark')?'sun':'moon')}${document.body.classList.contains('dark')?'밝은 모드':'다크 모드'}</button>
  <a href="/auth/logout"><button>로그아웃</button></a></div>
  ${syncBlockHtml()}</aside>`;
}

function syncTimeText(){
  if(!syncInfo) return '';
  if(syncInfo.needsMigration) return '새로고침을 누르면 이관이 시작됩니다';
  if(!syncInfo.lastSyncAt) return '아직 동기화한 적 없음';
  const d=new Date(syncInfo.lastSyncAt);
  const parts=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(d);
  const get=t=>parts.find(x=>x.type===t)?.value||'';
  const todayParts=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric'}).formatToParts(new Date());
  const isToday=get('month')===todayParts.find(x=>x.type==='month')?.value && get('day')===todayParts.find(x=>x.type==='day')?.value;
  return `마지막 동기화 ${isToday?'':get('month')+'/'+get('day')+' '}${get('hour')}:${get('minute')} 완료`;
}
function syncBlockHtml(){
  if(!syncInfo||!syncInfo.configured) return '';
  const conflicts=(syncInfo.conflicts||[]).length;
  return `<div class="side-sync">
    <button onclick="openBackup()">백업·복구</button>
  </div>`;
}
window.openBackup=async()=>{
  const d=await api('/api/backup');
  openModal(`<h3>백업·복구</h3><p style="color:#667085">DB 전체를 백업합니다. 복구는 지워진 행만 되살리고 현재 값은 덮지 않습니다.</p>
  <button class="primary" onclick="createBackup()">지금 백업</button> <button onclick="downloadExcel()">엑셀 다운로드</button> <button onclick="deleteOldData()">2026-12-14 이전 작업일보·입출고 삭제</button>
  ${(d.backups||[]).map(x=>`<div class="sync-conflict">${new Date(x.createdAt).toLocaleString('ko-KR')} · ${esc(x.note||'')} · ${x.records}건 <button onclick="restoreBackup(${x.id})">복구</button></div>`).join('')||'<p>백업이 없습니다.</p>'}
  <button type="button" onclick="closeModal()">닫기</button>`);
};
window.createBackup=async()=>{ await api('/api/backup',{method:'POST',body:JSON.stringify({note:'수동 백업'})}); openBackup(); };
window.deleteOldData=async()=>{
  await api('/api/backup',{method:'POST',body:JSON.stringify({note:'2026-01-01~12-14 삭제 전 백업'})});
  const r=await api('/api/admin/delete-production',{method:'POST',body:JSON.stringify({from:'2026-01-01',to:'2026-12-14'})});
  apiCache.clear(); closeModal(); render();
  alert('삭제 완료\n'+Object.entries(r.deleted||{}).map(([k,v])=>k+': '+v+'건').join('\n')); };
window.restoreBackup=async id=>{ const r=await api('/api/backup/'+id+'/restore',{method:'POST',body:'{}'}); apiCache.clear(); closeModal(); render(); alert('복구 완료: '+r.restored+'건'); };
window.runSync=async direction=>{
  if(syncing) return;
  syncing=true; render();
  try{
    const r=await api('/api/sync',{method:'POST',body:JSON.stringify({direction})});
    syncInfo=r.status||syncInfo;
    apiCache.clear();
    const [l,rec,cat,wo,inv]=await Promise.all([api('/api/lists'),api('/api/recipes'),api('/api/categories'),api('/api/workorders'),api('/api/inventory')]);
    lists=l.lists||{}; recipes=rec.rows||[]; categories=cat; workOrders=wo.rows||[]; invItems=inv.items||[];
  }catch(e){
    alert('동기화하지 못했습니다: '+e.message);
    try{ syncInfo=await api('/api/sync/status'); }catch{}
  }finally{ syncing=false; render(); }
};
window.openSyncConflicts=()=>{
  const rows=(syncInfo&&syncInfo.conflicts)||[];
  const brief=v=>{ if(!v) return '(삭제됨)'; const flat=Object.entries(v).map(([k,x])=>k+': '+(Array.isArray(x)?x.join(', '):(x&&typeof x==='object'?Object.entries(x).map(([k2,x2])=>k2+'['+(Array.isArray(x2)?x2.length:Object.keys(x2||{}).length)+']').join(', '):x))).filter(t=>!t.endsWith(': ')); return esc(flat.join(' · ').slice(0,600)); };
  openModal(`<h3>동기화 충돌</h3><p style="color:#667085">양쪽에서 다르게 바뀐 항목입니다. 어느 쪽 값을 쓸지 고르세요. DB 값을 고르면 다음 시트 반영 때 시트로 갑니다.</p>
  ${rows.map(c=>`<div class="sync-conflict"><b>${esc(c.dataset)}</b>
    <div>DB: ${brief(c.db)}</div><div>시트: ${brief(c.sheet)}</div>
    <button onclick="resolveSyncConflict(${c.id},'db')">DB 값 사용</button>
    <button onclick="resolveSyncConflict(${c.id},'sheet')">시트 값 사용</button></div>`).join('')||'<p>충돌이 없습니다.</p>'}
  <button type="button" onclick="closeModal()">닫기</button>`);
};
window.resolveSyncConflict=async(id,choice)=>{
  try{
    const r=await api(`/api/sync/conflicts/${id}/resolve`,{method:'POST',body:JSON.stringify({choice})});
    syncInfo=r.status||syncInfo; apiCache.clear(); closeModal(); render();
  }catch(e){ alert('충돌을 해결하지 못했습니다: '+e.message); }
};
window.toggleMobileMenu=()=>{ state.mobileMenuOpen=!state.mobileMenuOpen; const side=document.querySelector('.sidebar'); if(side) side.classList.toggle('mobile-open',state.mobileMenuOpen); const btn=document.querySelector('.mobile-menu-btn'); if(btn){ btn.setAttribute('aria-expanded',state.mobileMenuOpen?'true':'false'); btn.lastChild.textContent=state.mobileMenuOpen?'닫기':'메뉴'; } };
// 작업지시 메뉴 대기 건수: 다른 사람이 등록·시작한 것도 30초 자동 갱신 때 같이 맞춘다.
function paintWoWait(){ const btn=document.getElementById('menu-wo'); if(!btn) return;
  const wait=workOrders.filter(o=>(o['상태']||'대기')==='대기').length;
  let badge=btn.querySelector('.side-wait');
  if(wait&&!badge){ badge=document.createElement('span'); badge.className='side-badge side-wait'; btn.appendChild(badge); }
  if(wait) badge.textContent='대기 '+wait; else if(badge) badge.remove(); }
async function refreshWoWait(){ try{ await loadWorkOrders(); paintWoWait(); }catch(e){} }
// 새 작업지시 빨간 N: 등록자 본인을 제외한 계정에 뜨고, 작업지시 메뉴에 들어가면 사라진다. 확인 실패 시 N만 안 뜬다.
function paintWoNew(){ const btn=document.getElementById('menu-wo'); if(!btn) return; const dot=btn.querySelector('.side-ndot');
  if(state.woNew&&!dot){ const s=document.createElement('span'); s.className='side-ndot'; s.textContent='N'; const wait=btn.querySelector('.side-wait'); if(wait) btn.insertBefore(s,wait); else btn.appendChild(s); }
  else if(!state.woNew&&dot) dot.remove(); }
async function markWoRead(){ state.woNew=false; paintWoNew();
  try{ await api('/api/workorders/read',{method:'POST',body:'{}',keepCache:true}); }catch(e){} }
async function checkWoNew(){ if(!me||!me.loggedIn) return;
  try{ const r=await api('/api/workorders/new-badge');
    const ae=document.activeElement;
    const busy=($('#modal')&&$('#modal').innerHTML)||(ae&&['INPUT','TEXTAREA','SELECT'].includes(ae.tagName))||($('#search')&&$('#search').value);
    if(r.hasNew&&state.page==='wo'&&!busy){ await markWoRead(); return; }
    state.woNew=!!r.hasNew; paintWoNew();
  }catch(e){} }
function go(p){ state.mobileMenuOpen=false; if(p==='master'){ state.page='master'; } else if(p==='master-categories'||p==='master-lists'){ state.page='master'; state.masterTab=p==='master-lists'?'lists':'categories'; } else state.page=p; if(['2','5','3'].includes(p)){ state.machine=p; state.tab='prod'; }
  if(p==='wo'){ if(state.woNew) invalidateApiCache('/api/workorders'); markWoRead(); } else checkWoNew();
  render(); }
window.go=go;
async function render(keep){
  const app=$('#app');
  const pageAtStart=state.page;
  const scrollY=keep?window.scrollY:0, mainScroll=keep?($('#main')?.scrollTop||0):0;
  if(!keep&&!$('#main')) app.innerHTML=`<div class="layout">${menu()}<main class="main" id="main"><p>불러오는 중…</p></main></div>`;
  let html='';
  try{
    if(state.page==='dashboard'){ html=await dashboard(); }
    else if(['2','5','3'].includes(state.page)){ html=await machinePage(); }
    else if(state.page==='in'||state.page==='out'){ html=await movementsPage(state.page); }
    else if(state.page==='inv'){ html=await inventoryPage(); }
    else if(state.page==='insp'){ html=await inspectionPage(); }
    else if(state.page==='wo'){ html=await workOrderPage(); }
    else if(state.page==='raji'){ html=await rajiPage(); }
    else if(state.page==='ncr'){ html=await ncrPage(); }
    else if(state.page==='sched'){ html=await schedulePage(); }
    else if(state.page==='master'){ html=masterPage(); }
  }catch(e){ html=`<div class="warn">불러오지 못했습니다: ${esc(e.message)}</div>`; }
  if(keep&&state.page!==pageAtStart) return;
  const mainEl=$('#main'); if(mainEl){ mainEl.innerHTML=html; const sb=document.querySelector('.sidebar'); if(sb) sb.outerHTML=menu(); } else app.innerHTML=`<div class="layout">${menu()}<main class="main" id="main">${html}</main></div>`;
  document.querySelectorAll('.seg,.tabs').forEach(c=>{const b=c.querySelector('button.active'),i=c.querySelector('.seg-ind'); if(b&&i){i.style.transition='none';i.style.left=b.offsetLeft+'px';i.style.width=b.offsetWidth+'px';requestAnimationFrame(()=>i.style.transition='');}});
  if(keep){ window.scrollTo(0,scrollY); const main=$('#main'); if(main) main.scrollTop=mainScroll; }
}
// 다른 직원이 입력한 내용도 오래된 화면으로 보이지 않게, 입력 중이 아닐 때만 30초마다 조용히 새로 불러온다.
let autoRefreshing=false;
setInterval(async ()=>{
  if(autoRefreshing||document.hidden||pendingSaves||syncing||!me||!me.loggedIn) return;
  refreshWoWait(); checkWoNew();
  if(['raji','master','sched'].includes(state.page)) return;
  if($('#modal')?.innerHTML) return;
  const ae=document.activeElement;
  if(ae&&['INPUT','TEXTAREA','SELECT'].includes(ae.tagName)) return;
  if($('#search')?.value) return;
  ['/api/production','/api/workdata','/api/workorders','/api/movements','/api/inventory','/api/inspection'].forEach(p=>invalidateApiCache(p));
  autoRefreshing=true; try{ await render(true); }finally{ autoRefreshing=false; }
},30000);
async function dashboard(){
  const base = state.baseDate || today();
  const month = base.slice(0,7);
  const [p2,p5,p3,inv,mi,mo,insp,wo]=await Promise.all([
    api('/api/production?machine=2&limit=500'),api('/api/production?machine=5&limit=500'),api('/api/production?machine=3&limit=500'),
    api('/api/inventory'),api('/api/movements?type=in'),api('/api/movements?type=out'),api('/api/inspection').then(d=>({rows:d.rows||[]})).catch(()=>({rows:[]})),api('/api/workorders').catch(()=>({rows:[]}))]);
  workOrders=wo.rows||[];
  invItems=inv.items; const neg=inv.items.filter(x=>x.low);
  const num=v=>Number(String(v??'').replace(/,/g,''))||0;
  const fmt=v=>num(v).toLocaleString('ko-KR');
  const machines=[['2','2호기',p2.rows],['5','5호기',p5.rows],['3','3호기',p3.rows]];
  const card=([m,name,rows])=>{
    const todayRows=rows.filter(r=>(r['날짜']||'').slice(0,10)===base); const blankRows=todayRows.filter(r=>!r['생산량']); const workingRow=blankRows[blankRows.length-1];
    const last=rows[0]?rows[0]['날짜'].slice(0,10):'—';
    return `<div class="dash-card"><div class="dash-row"><span class="dash-label">${name}</span></div>
      ${todayRows.length?`<div class="dash-scroll"><table class="dash-table"><tr><th>거래처</th><th>제품명</th><th>규격</th><th>생산량</th></tr>
      ${todayRows.map(r=>`<tr><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td><td>${r['생산량']?fmt(r['생산량'])+'M':(r===workingRow?'<span class="badge st-working">작업중</span>':'<span class="badge">작업대기</span>')}</td></tr>`).join('')}</table></div>`
      :'<div class="dash-sub" style="margin:14px 0">오늘 작업 기록이 없습니다.</div>'}
      <a href="#" onclick="go('${m}');return false;" class="dash-link">${name} 작업일보 →</a></div>`;
  };
  const moveCard=(label,rows,page)=>{
    const todayRows=rows.filter(r=>(r['날짜']||'').slice(0,10)===base);
    const monthQty=rows.filter(r=>(r['날짜']||'').slice(0,7)===month).reduce((a,r)=>a+num(r['수량']),0);
    return `<div class="dash-card"><div class="dash-row"><span class="dash-label">${label==='입고'?'↓':'↑'} 오늘 ${label}</span></div>
      ${todayRows.length?`<div class="dash-scroll"><table class="dash-table"><tr><th>거래처</th><th>품목</th><th>규격</th><th>수량</th></tr>${todayRows.map(r=>`<tr><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td><td>${fmt(r['수량'])}M</td></tr>`).join('')}</table></div>`:`<div class="dash-sub" style="margin:14px 0">${label} 기록이 없습니다.</div>`}
      <a href="#" onclick="go('${page}');return false;" class="dash-link">${label} 등록·조회 →</a></div>`;
  };
  const woCard=(()=>{
    const cnt=st=>workOrders.filter(o=>(o['상태']||'대기')===st).length;
    const list=workOrders.filter(o=>(o['상태']||'대기')!=='출고완료')
      .sort((a,b)=>{ const rank=o=>({'작업완료':0,'작업중':1,'대기':2}[o['상태']||'대기']??3);
        if(rank(a)!==rank(b)) return rank(a)-rank(b);
        const da=String(a['납품일자']||'').slice(0,10), db=String(b['납품일자']||'').slice(0,10);
        if(!da&&db) return -1; if(da&&!db) return 1;
        return da.localeCompare(db)||String(a['번호']||'').localeCompare(String(b['번호']||'')); });
    const due=o=>{ const d=String(o['납품일자']||'').slice(0,10); if(!d) return '<span>ASAP</span>';
      const label=Number(d.slice(5,7))+'월 '+Number(d.slice(8,10))+'일';
      if(d<base) return `<span class="wo-late">${label} 지남</span>`;
      const soon=new Date(base+'T00:00:00Z'); soon.setUTCDate(soon.getUTCDate()+3);
      return d<=soon.toISOString().slice(0,10)?`<span class="wo-soon">${label}</span>`:`<span>${label}</span>`; };
    const row=o=>{ const plan=num(o['계획수량']), prod=num(o['생산수량']);
      const pct=plan>0?Math.min(100,Math.round(prod/plan*100)):0;
      return `<div class="wo-dash-line"><div class="wo-dash-top"><span class="wo-dash-name"><b>${esc(o['번호'])}</b>&nbsp;&nbsp;${esc(o['거래처'])} ${esc(o['제품'])} ${esc(o['규격'])}</span>${o['상태']==='작업중'?`<span class="wo-bar"><i style="width:${pct}%"></i></span><span class="wo-dash-sub">${fmt(prod)} / ${fmt(plan)}M</span>`:'<span></span><span></span>'}<span class="wo-dash-right">${woBadge(o)}${due(o)}</span></div></div>`; };
    return `<div class="dash-card" style="margin-top:16px"><div class="dash-row"><h3 class="dash-sec" style="margin:0">작업지시 현황</h3><a href="#" onclick="go('wo');return false;" class="dash-link" style="margin:0">작업지시 →</a></div>
    <div class="wo-summary"><span class="wo-c-wait">대기 ${cnt('대기')}</span><span class="wo-c-work">작업중 ${cnt('작업중')}</span><span class="wo-c-done">작업완료 ${cnt('작업완료')}</span></div>
    ${list.length?`<div class="wo-dash-scroll">${list.map(row).join('')}</div>`:'<div class="dash-sub" style="margin-top:8px">진행 중인 작업지시가 없습니다.</div>'}
    </div>`;
  })();
  return `<div class="dash-head"><h2>현황판</h2><label class="dash-date">기준일 <input type="date" value="${base}" onchange="state.baseDate=this.value;render()"></label></div>
  <h3 class="dash-sec">오늘 생산 현황</h3>
  <div class="dash-grid3">${machines.map(card).join('')}</div>
  <div class="dash-grid2">${moveCard('입고',mi.rows,'in')}${moveCard('출고',mo.rows,'out')}</div>
  ${neg.length?`<div class="warn">⚠ 재고 부족 ${neg.length}건 (3,000M 미만)&nbsp;&nbsp;<a href="#" onclick="go('inv');return false;">재고에서 확인 →</a></div>`:''}
  ${woCard}
  <div class="dash-card" style="margin-top:16px"><div class="dash-row"><h3 class="dash-sec" style="margin:0">최근 설비점검 <span class="dash-sub">(12개월)</span></h3><a href="#" onclick="go('insp');return false;" class="dash-link" style="margin:0">전체 보기 →</a></div>
  ${(()=>{ const end=new Date(base+'T00:00:00Z'); const start=new Date(end); start.setUTCFullYear(start.getUTCFullYear()-1); const rows=insp.rows.filter(r=>{ const d=String(r['날짜']||'').slice(0,10); const t=Date.parse(d+'T00:00:00Z'); return Number.isFinite(t)&&t>=start.getTime()&&t<=end.getTime(); }).sort((a,b)=>String(b['날짜']).localeCompare(String(a['날짜']))||(b._sheetRow||0)-(a._sheetRow||0)); return rows.length?`<div class="insp-scroll">${rows.map(r=>`<div class="dash-line insp-line">${esc(String(r['날짜']).slice(0,10))}&nbsp;&nbsp;<b>${esc(r['설비'])}</b>&nbsp;&nbsp;${esc(r['점검항목'])}&nbsp;&nbsp;<span class="badge">${esc(r['상태'])}</span>${r['비고']?' · '+esc(r['비고']):''}</div>`).join('')}</div>`:'<div class="dash-sub" style="margin-top:12px">최근 12개월 설비점검 기록이 없습니다.</div>'; })()}
  </div>`;
}
window.state=state;
const sortSetRows=rows=>rows.sort((a,b)=>String(b['날짜']||'').slice(0,10).localeCompare(String(a['날짜']||'').slice(0,10))||(a._sheetRow-b._sheetRow));
async function machinePage(){
  const m=state.machine, name=M[m].name;
  if(state.tab==='work') return workPage(m);
  const d=await api(`/api/production?machine=${m}&limit=500${state.month?'&month='+state.month:''}`); sortSetRows(d.rows);
  const cols = m==='3' ? ['날짜','거래처','품목','규격','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름1거래처','필름1Lot','필름2거래처','필름2Lot','알루미늄2거래처','알루미늄2Lot'] : ['날짜','거래처','품목','규격','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름거래처','필름Lot'];
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, endpoint:`/api/production?machine=${m}`, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}"><td>${r['작업지시번호']?`<button class="wo-link" onclick="openWoPopup('${esc(r['작업지시번호'])}')">${esc(r['작업지시번호'])}</button>`:''}</td>${cols.map(c=>{ const specKey=c.replace(/Lot$/,'규격'); const rec=recipes.find(x=>x['품목']===r['품목']&&x['제품규격']===r['규격'])||recipes.find(x=>x['품목']===String(r['품목']||'').replace(/\(1차\)$/,'')&&x['제품규격']===r['규격']); const is2=m!=='3'&&String(r['품목']||'').includes('ALGCPE')&&!String(r['품목']||'').includes('(1차)')&&String(r['알루미늄거래처']||'').trim()==='1차'; const spec=c.endsWith('Lot')&&!(is2&&(specKey==='유리섬유규격'||specKey==='알루미늄규격'))?((r[specKey]&&r[specKey]!=='1차 반제품')?r[specKey]:(rec?rec[specKey]||'':'')):''; const stage=c==='품목'&&m!=='3'?(String(r['품목']||'').includes('(1차)')?'1차':String(r['알루미늄거래처']||'').trim()==='1차'?'2차':''):''; const val=(c==='날짜'||c==='거래처')?`<button class="cell-link" onclick="openProdForm('${m}',${r._sheetRow})">${esc(r[c])}</button>`:esc(r[c]); return `<td>${val}${spec?`<div class="cell-sub">${esc(spec)}</div>`:''}</td>`; }).join('')}<td><span class="qty"><input type="number" min="0" value="${esc(r['생산량'])}" id="qty-${r._sheetRow}" aria-label="생산량" onkeydown="if(event.key==='Enter'){event.preventDefault();saveQty('${m}',${r._sheetRow});this.blur();}" onblur="saveQty('${m}',${r._sheetRow})"></span></td><td>${noteCell('prod',m,r)}</td><td><span class="row-btns"><button onclick="openProdForm('${m}',${r._sheetRow})">수정</button><button onclick="copyProd('${m}',${r._sheetRow})">복사</button><button class="danger" onclick="deleteRow('/api/production/${m}/${r._sheetRow}','${r._id||''}')">삭제</button></span></td></tr>`};
  return `<h2>${name}</h2><div class="toolbar"><div class="tabs"><i class="seg-ind"></i><button class="active">작업일보</button><button onclick="tabPick(this,'work')">작업데이터</button></div><button class="primary" onclick="openProdForm('${m}')">+ ${name} 입력</button>${searchBox('검색: 거래처, 품목, 규격, Lot, 날짜 등')}${monthBox()}</div>
  <div class="card table-wrap"><table><thead><tr><th>작업번호</th>${cols.map(c=>`<th>${c}</th>`).join('')}<th>생산량 (즉석 입력)</th><th>비고 (즉석 입력)</th><th>관리</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')}</tbody></table>
  <p>${state.month?state.month+' 기록을 표시합니다.':'최근 100건만 표시합니다. 검색하면 전체 기록에서 찾습니다.'}</p></div>`;
}
window.tabPick=(btn,t)=>{segSlide(btn);state.tab=t;setTimeout(render,300);};
async function workPage(m){
  const name=M[m].name, d=await api(`/api/workdata?machine=${m}&limit=500${state.month?'&month='+state.month:''}`); sortSetRows(d.rows);
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, endpoint:`/api/workdata?machine=${m}`, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}"><td>${r['작업지시번호']?`<button class="wo-link" onclick="openWoPopup('${esc(r['작업지시번호'])}')">${esc(r['작업지시번호'])}</button>`:''}</td><td>${esc(r['날짜'])}</td><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td>${M[m].work.map(f=>`<td><input class="work-inline" value="${esc(r[f])}" aria-label="${f}" style="width:92px" onkeydown="if(event.key==='Enter'){event.preventDefault();saveWorkField('${m}',${r._sheetRow},'${f}',this.value,'${r._id||''}');focusNextWorkInput(this);}" onblur="saveWorkField('${m}',${r._sheetRow},'${f}',this.value,'${r._id||''}')"></td>`).join('')}<td>${noteCell('work',m,r)}</td><td><span class="row-btns"><button class="danger" onclick="deleteRow('/api/workdata/${m}/${r._sheetRow}','${r._id||''}')">삭제</button></span></td></tr>`};
  return `<h2>${name}</h2><div class="toolbar"><div class="tabs"><i class="seg-ind"></i><button onclick="tabPick(this,'prod')">작업일보</button><button class="active">작업데이터</button></div>${searchBox('검색: 거래처, 품목, 규격, 날짜 등')}${monthBox()}</div>
  <div class="card table-wrap"><table><thead><tr><th>작업번호</th><th>날짜</th><th>거래처</th><th>품목</th><th>규격</th>${M[m].work.map(f=>`<th>${f}</th>`).join('')}<th>비고 (즉석 입력)</th><th>관리</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')}</tbody></table></div>`;
}
async function movementsPage(type){
  const d=await api(`/api/movements?type=${type}&limit=500${state.month?'&month='+state.month:''}`);
  const label=type==='in'?'입고':'출고';
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, endpoint:`/api/movements?type=${type}`, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}">${type==='out'?`<td>${r['작업지시번호']?`<button class="wo-link" onclick="openWoPopup('${esc(r['작업지시번호'])}')">${esc(r['작업지시번호'])}</button>`:''}</td>`:''}<td>${esc(r['날짜'])}</td><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td><td>${numFmt(r['수량'])}</td><td>${esc(r['비고'])}</td><td><span class="row-btns"><button onclick="openMoveForm('${type}',${r._sheetRow})">수정</button><button onclick="copyMove('${type}',${r._sheetRow})">복사</button><button class="danger" onclick="deleteRow('/api/movements/${type}/${r._sheetRow}','${r._id||''}')">삭제</button></span></td></tr>`};
  return `<h2>${label}</h2><div class="toolbar"><button class="primary" onclick="openMoveForm('${type}')">+ ${label} 입력</button>${type==='in'?`<label class="primary" style="cursor:pointer;display:inline-flex;align-items:center;justify-content:center;align-self:stretch;padding:0 12px;width:112px;height:44px;margin:0;box-sizing:border-box;border-radius:8px;background:transparent;color:#1971c2;border:1px solid #d0d7de" title="송장 사진"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="14" r="3.5"/></svg><input type="file" accept="image/*" capture="environment" style="display:none" onchange="readInvoice(this)"></label>`:''}${searchBox('검색: 거래처, 품목, 규격, 날짜 등')}${monthBox()}<button onclick="downloadMoveExcel('${type}')">엑셀 다운로드</button></div>
  <div class="card table-wrap"><table><thead><tr>${type==='out'?'<th>작업번호</th>':''}<th>날짜</th><th>거래처</th><th>품목</th><th>규격</th><th>수량(M)</th><th>비고</th><th>수정</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')}</tbody></table></div>`;
}
async function inventoryPage(){
  const d=await api('/api/inventory'); invItems=d.items;
  const fmt=v=>{ const n=Number(String(v??'').replace(/,/g,'')); return v===''||v==null||!Number.isFinite(n)?'0':n.toLocaleString('ko-KR'); };
  curRows={}; d.items.forEach(x=>curRows[x.category+'|'+x.spec]=x);
  curList={rows:d.items, rowHtml:x=>`<tr class="${x.low?'neg-row':''}"><td>${esc(x.category)}</td><td><b>${esc(x.spec)}</b></td><td class="num">${fmt(x.inQty)}</td><td class="num">${fmt(x.bomQty)}</td><td class="num">${fmt(x.adjustQty)}</td><td class="num ${x.low?'neg':''}">${x.low?'<span class="badge st-hold">재고 부족</span> ':''}<b>${fmt(x.stock)}M</b></td><td><button onclick="openAdjust('${esc(x.category)}','${esc(x.spec).replace(/'/g,"\\'")}')">조정</button></td></tr>`};
  const filter=state.invFilter||'전체';
  const shown=filter==='전체'?d.items:d.items.filter(x=>x.category===filter);
  return `<div class="dash-head"><h2>재고 ${d.lowCount?`<span class="neg-badge">재고 부족 ${d.lowCount}건</span>`:''}</h2></div>
  <p style="color:#667085">현재고 = 입고량 - BOM 사용량 + 조정값입니다. 수치가 실제와 다르면 조정 버튼으로 맞출 수 있습니다.</p>
  <div class="toolbar"><button class="primary" onclick="openInvAdd()">+ 재고 등록</button><span class="seg"><i class="seg-ind"></i>${['전체','알루미늄','유리섬유','필름'].map(f=>`<button class="${filter===f?'active':''}" onclick="invPick(this,'${f}')">${f}</button>`).join('')}</span>
  <span class="search"><input id="search" placeholder="검색: 예) 612#1015, 40*850" oninput="onInvSearch(this.value)" aria-label="검색"><span id="search-count" style="color:#667085;font-size:14px"></span></span></div>
  <div class="card table-wrap"><table><thead><tr><th>구분</th><th>규격</th><th class="num">입고량</th><th class="num">BOM 사용량</th><th class="num">조정값</th><th class="num">현재고</th><th>관리</th></tr></thead><tbody id="tbody">
  ${shown.map(curList.rowHtml).join('')}</tbody></table></div>`;
}
window.openInvAdd=()=>{
  openModal(`<h3>재고 등록</h3>
  <form onsubmit="return submitInvAdd(event)">
  <label>구분</label><select name="category">${['알루미늄','유리섬유','유리섬유(코팅)','필름','테이프','기타'].map(v=>`<option>${v}</option>`).join('')}</select>
  <label>규격</label><input name="spec" required>
  <label>실제 현재고(M)</label><input type="number" name="target" required>
  <button class="primary" type="submit">저장</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitInvAdd=e=>{ e.preventDefault(); const b=formData(e.target);
  api('/api/inventory/adjust',{method:'PATCH',body:JSON.stringify({category:b.category,spec:b.spec,target:Number(b.target)})})
    .then(()=>{ closeModal(); render(); }).catch(err=>alert(err.message));
  return false; };

window.invPick=(btn,f)=>{segSlide(btn);state.invFilter=f;setTimeout(render,300);};
window.onInvSearch=q=>{
  q=String(q||'').trim().toLowerCase();
  const filter=state.invFilter||'전체';
  let rows=filter==='전체'?curList.rows:curList.rows.filter(x=>x.category===filter);
  if(q) rows=rows.filter(r=>Object.values(r).join(' ').toLowerCase().includes(q));
  curList.filtered=rows;
  const tb=document.getElementById('tbody'); if(tb) tb.innerHTML=rows.map(curList.rowHtml).join('')||'<tr><td>검색 결과가 없습니다.</td></tr>';
  const c=document.getElementById('search-count'); if(c) c.textContent=q?rows.length+'건':'';
};
window.openAdjust=(category,spec)=>{
  const x=curRows[category+'|'+spec]||{};
  openModal(`<h3>재고 조정</h3><p>${esc(category)} · <b>${esc(spec)}</b></p>
  <p style="color:#667085">입고 ${numFmt(x.inQty)}M - BOM 사용량 ${numFmt(x.bomQty)}M + 조정값 = 현재고 ${numFmt(x.stock)}M</p>
  <form onsubmit="return submitAdjust(event,'${esc(category)}','${esc(spec)}')">
  <label>실제 현재고(M)</label><input type="number" name="target" value="${esc(x.stock)}">
  <p style="color:#667085">실제 재고 수량을 적으면 조정값이 자동으로 계산됩니다.</p>
  <button class="primary" type="submit">저장</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitAdjust=(e,category,spec)=>{ e.preventDefault(); const b=formData(e.target);
  const x=invItems.find(i=>i.category===category&&i.spec===spec);
  const target=b.target===''?0:Number(b.target)||0;
  const adjust=x?target-((Number(x.inQty)||0)-(Number(x.bomQty)||0)):0;
  if(x){ x.adjustQty=adjust; x.stock=target; x.low=['알루미늄','유리섬유','필름'].includes(x.category)&&x.stock<3000; x.negative=x.stock<0;
    patchCache('/api/inventory',v=>{ v.items=invItems; v.lowCount=invItems.filter(i=>i.low).length; v.negativeCount=invItems.filter(i=>i.stock<0).length; }); }
  closeModal(); render();
  optimisticSave(()=>api('/api/inventory/adjust',{method:'PATCH',body:JSON.stringify({category,spec,adjust}),keepCache:true}),null,['/api/inventory']);
  return false; };
let ncrRows=[], ncrPhotos=[];
async function ncrPage(){
  const d=await api('/api/ncr'); ncrRows=d.rows||[];
  const open=ncrRows.filter(x=>x.status!=='처리 완료').length;
  const badge=s=>s==='처리 완료'?'<span class="badge">처리 완료</span>':s==='처리 중'?'<span class="badge st-hold">처리 중</span>':'<span class="badge" style="background:#fff1f1;color:#e03131">접수</span>';
  return `<h2>부적합품 관리 ${open?`<span class="neg-badge">미처리 ${open}건</span>`:''}</h2>
  <div class="toolbar"><button class="primary" onclick="openNcrForm()">+ 부적합 등록</button></div>
  <div class="card table-wrap"><table><thead><tr><th>발견일</th><th>품목 · 규격</th><th>Lot</th><th>수량</th><th>부적합 내용</th><th>사진</th><th>처리</th><th>상태</th><th>관리</th></tr></thead><tbody>
  ${ncrRows.map(x=>`<tr><td>${esc(String(x.date).slice(5))}</td><td><b>${esc(x.product)}</b> ${esc(x.spec)}</td><td>${esc(x.lot)}</td><td>${esc(x.qty)}</td><td>${esc(x.detail)}</td><td>${(x.photos||[]).map((p,i)=>`<a href="#" onclick="viewNcrPhoto('${x.id}',${i});return false">사진${i+1}</a>`).join(' ')}</td><td>${esc(x.action||'-')}</td><td>${badge(x.status)}</td><td><span class="row-btns"><button onclick="openNcrForm('${x.id}')">수정</button><button class="danger" onclick="deleteNcr('${x.id}')">삭제</button></span></td></tr>`).join('')||'<tr><td colspan="9">등록된 부적합품이 없습니다.</td></tr>'}
  </tbody></table></div>`;
}
window.viewNcrPhoto=(id,i)=>{ const x=ncrRows.find(r=>r.id===id); if(!x||!x.photos[i])return;
  openModal(`<h3>사진${i+1}</h3><img src="${x.photos[i]}" style="max-width:100%;border-radius:8px"><p><button type="button" onclick="closeModal()">닫기</button></p>`); };
window.openNcrForm=id=>{
  const x=ncrRows.find(r=>r.id===id)||{}; ncrPhotos=[...(x.photos||[])];
  openModal(`<h3>${id?'부적합 수정':'부적합 등록'}</h3>
  <form onsubmit="return submitNcr(event,'${id||''}')">
  <label>발견일</label><input type="date" name="date" value="${esc(x.date||today())}">
  <label>거래처</label><input name="customer" value="${esc(x.customer||'')}">
  <label>품목</label><input name="product" value="${esc(x.product||'')}">
  <label>규격</label><input name="spec" value="${esc(x.spec||'')}">
  <label>Lot</label><input name="lot" value="${esc(x.lot||'')}">
  <label>수량</label><input name="qty" value="${esc(x.qty||'')}" placeholder="예: 300M">
  <label>부적합 내용</label><input name="detail" value="${esc(x.detail||'')}">
  <label>사진 첨부 (최대 5장)</label><input type="file" accept="image/*" multiple onchange="addNcrPhotos(this)">
  <p id="ncr-photo-names" style="color:#1971c2;font-weight:700">${ncrPhotos.map((p,i)=>'사진'+(i+1)).join(' ')}</p>
  <label>처리 방법</label><select name="action">${['','재작업','수정','폐기','반품','클레임'].map(v=>`<option ${x.action===v?'selected':''}>${v}</option>`).join('')}</select>
  <label>상태</label><select name="status">${['접수','처리 중','처리 완료'].map(v=>`<option ${x.status===v?'selected':''}>${v}</option>`).join('')}</select>
  <label>담당자</label><input name="manager" value="${esc(x.manager||'')}">
  <button class="primary" type="submit">저장</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.addNcrPhotos=input=>{
  [...input.files].slice(0,5-ncrPhotos.length).forEach(file=>{
    const img=new Image(); img.onload=()=>{
      const scale=Math.min(1,1600/Math.max(img.width,img.height));
      const c=document.createElement('canvas'); c.width=Math.round(img.width*scale); c.height=Math.round(img.height*scale);
      c.getContext('2d').drawImage(img,0,0,c.width,c.height);
      ncrPhotos.push(c.toDataURL('image/jpeg',0.8));
      const el=document.querySelector('#ncr-photo-names'); if(el) el.textContent=ncrPhotos.map((p,i)=>'사진'+(i+1)).join(' ');
      URL.revokeObjectURL(img.src);
    }; img.src=URL.createObjectURL(file);
  });
};
window.submitNcr=(e,id)=>{ e.preventDefault(); const b=formData(e.target);
  api('/api/ncr',{method:id?'PUT':'POST',body:JSON.stringify({...b,id:id||undefined,photos:ncrPhotos})})
    .then(()=>{ closeModal(); render(); }).catch(err=>alert(err.message));
  return false; };
window.deleteNcr=id=>{ if(!confirm('이 부적합 기록을 삭제할까요?'))return;
  api('/api/ncr',{method:'DELETE',body:JSON.stringify({id})}).then(()=>render()).catch(err=>alert(err.message)); };

async function inspectionPage(){
  const d=await api('/api/inspection'); d.rows=[...(d.rows||[])].sort((a,b)=>String(b['날짜']).localeCompare(String(a['날짜']))||((a._sheetRow||0)-(b._sheetRow||0)));
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}"><td>${esc(r['날짜'].slice(0,10))}</td><td>${esc(r['설비'])}</td><td>${esc(r['점검항목'])}</td><td><span class="badge">${esc(r['상태'])}</span></td><td>${esc(r['비고'])}</td><td><span class="row-btns"><button onclick="openInspForm(${r._sheetRow})">수정</button><button class="danger" onclick="deleteRow('/api/inspection/${r._sheetRow}','${r._id||''}')">삭제</button></span></td></tr>`};
  return `<h2>설비점검</h2><div class="toolbar"><button class="primary" onclick="openInspForm()">+ 설비점검 입력</button>${searchBox('검색: 설비, 점검항목, 상태, 날짜 등')}</div>
  <div class="card table-wrap"><table><thead><tr><th>날짜</th><th>설비</th><th>점검항목</th><th>상태</th><th>비고</th><th>수정</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')||'<tr><td>기록이 없습니다.</td></tr>'}</tbody></table></div>`;
}
window.openInspForm=row=>{
  const r=row?curRows[row]||{}:{}, edit=!!row;
  const statuses=['정상','점검','정비','수리','교체','점검필요'];
  openModal(`<h3>설비점검 ${edit?'수정':'입력'}</h3><form onsubmit="return submitInsp(event,${row||'null'})">
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('설비',lists['설비']||['2호기','3호기','5호기'],'설비',r['설비'])}
  <label>점검항목</label><input name="점검항목" value="${esc(r['점검항목'])}" placeholder="예: 테프론 교체" required>
  <label>상태</label><select name="상태">${statuses.map(s=>`<option ${r['상태']===s?'selected':''}>${s}</option>`).join('')}</select>
  ${t==='out'?`<label style="display:flex;gap:8px;align-items:center;margin:10px 0"><input type="checkbox" style="width:18px;height:18px;flex:none;margin:0" name="자재판매" ${String(r['비고']||'').includes('[자재판매]')?'checked':''}> 자재 판매 (재고에서 차감)</label>`:''}<label>비고</label><input name="비고" value="${esc(String(r['비고']||'').replace('[자재판매] ',''))}">
  <button class="primary" type="submit">${edit?'수정 저장':'저장 (맨 위에 추가)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitInsp=(e,row)=>{ e.preventDefault(); const b=formData(e.target);
  patchCache('/api/inspection',v=>{ v.rows=v.rows||[];
    if(row){ const r=v.rows.find(x=>x._sheetRow===row); if(r) Object.assign(r,b); }
    else { shiftRows(v.rows,2,1); v.rows.unshift({...b,_sheetRow:2}); } });
  closeModal(); render();
  optimisticSave(()=>row?api(`/api/inspection/${row}`,{method:'PUT',body:JSON.stringify(b),keepCache:true})
                       :api('/api/inspection',{method:'POST',body:JSON.stringify(b),keepCache:true}),null,['/api/inspection']);
  return false; };
function masterPage(){
  const secs=[['거래처','거래처'],['품목','품목'],['제품 규격','제품규격'],['알루미늄 거래처','알루미늄거래처'],['유리섬유 거래처','유리섬유거래처'],['필름 거래처','필름거래처'],['알루미늄 규격','알루미늄규격'],['유리섬유 규격','유리섬유규격'],['필름 규격','필름규격'],['설비','설비']];
  const card=([title,key])=>{ const arr=lists[key]||(key==='설비'?['2호기','3호기','5호기']:[]); return `<div class="dash-card master-card"><div class="dash-label">${title} <span class="dash-sub">${arr.length}개</span></div>
    <div class="chips">${arr.map(v=>`<span class="chip" draggable="true" data-list-key="${key}" data-list-value="${esc(v)}" ondragstart="chipDragStart(event)" ondragover="event.preventDefault()" ondrop="chipDrop(event)">${esc(v)}<button class="chip-x" title="삭제" onclick="deleteListItem('${key}','${esc(v).replace(/'/g,"\\'")}')">×</button></span>`).join('')||'<span class="dash-sub">항목이 없습니다.</span>'}</div>
    <div class="master-add"><input id="add-${key}" placeholder="새 항목 입력" onkeydown="if(event.key==='Enter')addListItem('${key}')"><button onclick="addListItem('${key}')">추가</button></div></div>`; };
  const missingRecipeItems=(lists['품목']||[]).filter(v=>!recipes.some(r=>r['품목']===v)); const recipeRows=recipes.map(r=>`<tr><td>${esc(r['품목'])}</td><td>${esc(r['제품규격'])}</td><td>${esc(r['알루미늄규격'])}${r['알루미늄거래처']?`<div class="cell-sub">${esc(r['알루미늄거래처'])}</div>`:''}</td><td>${esc(r['유리섬유규격'])}${r['유리섬유거래처']?`<div class="cell-sub">${esc(r['유리섬유거래처'])}</div>`:''}</td><td>${esc(r['필름규격'])}${r['필름거래처']?`<div class="cell-sub">${esc(r['필름거래처'])}</div>`:''}</td></tr>`.replace('</tr>',`<td><button onclick=\"editRecipe(${r._sheetRow})\">수정</button> <button onclick=\"deleteRecipe(${r._sheetRow})\">삭제</button></td></tr>`)).join('');
  const catCard=(title,key,data)=>`<div class="dash-card master-card"><div class="dash-label">${title} <span class="dash-sub">${(data.categories||[]).length}개</span></div>
    <div class="chips">${(data.categories||[]).map(v=>`<span class="chip cat-chip" title="규격 보기·수정" onclick="openCategorySpecs('${key}','${esc(v).replace(/'/g,"\\'")}')">${esc(v)}<span class="cat-spec-count">${((data.specs||{})[v]||[]).length}</span><button class="chip-x" title="구분 삭제" onclick="event.stopPropagation();deleteCategory('${key}','${esc(v).replace(/'/g,"\\'")}')">×</button></span>`).join('')||'<span class="dash-sub">항목이 없습니다.</span>'}</div>
    <div class="master-add"><input id="add-cat-${key}" placeholder="새 ${title} 입력" onkeydown="if(event.key==='Enter')addCategory('${key}')"><button onclick="addCategory('${key}')">추가</button></div>
    <p class="dash-sub">구분을 누르면 규격을 추가·삭제할 수 있습니다.</p></div>`;
  const subTabs=`<div class="tabs master-tabs"><i class="seg-ind"></i><button class="${state.masterTab==='categories'?'active':''}" onclick="masterPick(this,'master-categories')">입고·출고구분</button><button class="${state.masterTab==='lists'?'active':''}" onclick="masterPick(this,'master-lists')">입력목록·레시피</button></div>`;
  if(state.masterTab==='categories') return `<h2>기준정보</h2>${subTabs}<div class="master-grid master-cat-grid">${catCard('입고구분','in',categories.in)}${catCard('출고구분','out',categories.out)}</div>`;
  return `<h2>기준정보</h2>${subTabs}<p style="color:#667085">시트의 입력목록과 같은 목록입니다. 여기서 추가·삭제하면 입력 팝업에 바로 반영됩니다. 알루미늄2·필름2 거래처·규격은 알루미늄·필름 목록을 함께 씁니다.</p>
  <div class="master-grid">${secs.map(card).join('')}</div>
  <h3 style="margin-top:28px">자재 레시피 <button onclick="addRecipe()">+ 레시피 추가</button> (품목+제품규격 기준 자동 채우기)</h3>
  <p style="color:#667085">작업일보 입력에서 품목과 제품 규격을 고르면 아래 자재 규격이 자동으로 채워집니다. 레시피는 여기서 추가·수정·삭제합니다. 예외 작업은 레시피를 바꾸지 마세요.</p>
  <div class="card table-wrap"><table><thead><tr><th>품목</th><th>제품규격</th><th>알루미늄 규격</th><th>유리섬유 규격</th><th>필름 규격</th><th>관리</th></tr></thead><tbody>${recipeRows}${missingRecipeItems.map(v=>`<tr><td>${esc(v)}</td><td colspan="4">레시피 없음</td><td><button onclick="addRecipe('${esc(v).replace(/'/g,"\\'")}')">입력</button></td></tr>`).join('')}</tbody></table></div>`;
}
function syncCategoryCache(){ patchCache('/api/categories',v=>{ v.in=categories.in; v.out=categories.out; }); }
window.addCategory=key=>{
  const input=document.getElementById('add-cat-'+key), value=input.value.trim();
  if(!value){ alert('새 구분을 입력하세요.'); return; }
  const data=categories[key]||{categories:[],specs:{}};
  if((data.categories||[]).includes(value)){ alert('이미 있는 구분입니다.'); return; }
  data.categories=[...(data.categories||[]),value]; data.specs={...(data.specs||{}),[value]:(data.specs||{})[value]||[]}; categories[key]=data;
  syncCategoryCache(); render();
  optimisticSave(()=>api('/api/categories',{method:'POST',body:JSON.stringify({type:key,category:value}),keepCache:true}),null,['/api/categories']);
};
window.deleteCategory=(key,value)=>{
  const specs=((categories[key]||{}).specs||{})[value]||[];
  if(!confirm(value+' 구분을 삭제할까요?'+(specs.length?`\n규격 ${specs.length}개도 함께 삭제됩니다. 기존 입출고 기록은 지워지지 않습니다.`:''))) return;
  const data=categories[key]; data.categories=(data.categories||[]).filter(v=>v!==value); if(data.specs) delete data.specs[value];
  syncCategoryCache(); render();
  optimisticSave(()=>api('/api/categories',{method:'DELETE',body:JSON.stringify({type:key,category:value}),keepCache:true}),null,['/api/categories']);
};
window.openCategorySpecs=(key,value)=>{
  const data=categories[key]||{categories:[],specs:{}}; const specs=(data.specs||{})[value]||[];
  openModal(`<h3>${key==='in'?'입고':'출고'}구분 · ${esc(value)}</h3>
  <p style="color:#667085">이 구분을 고르면 아래 규격이 드롭다운에 나옵니다.</p>
  <div class="chips">${specs.map(v=>`<span class="chip">${esc(v)}<button class="chip-x" title="규격 삭제" onclick="deleteCategorySpec('${key}','${esc(value).replace(/'/g,"\\'")}','${esc(v).replace(/'/g,"\\'")}')">×</button></span>`).join('')||'<span class="dash-sub">등록된 규격이 없습니다. 입력 팝업에서는 직접 입력할 수 있습니다.</span>'}</div>
  <div class="master-add"><input id="add-cat-spec" placeholder="새 규격 입력" onkeydown="if(event.key==='Enter')addCategorySpec('${key}','${esc(value).replace(/'/g,"\\'")}')"><button onclick="addCategorySpec('${key}','${esc(value).replace(/'/g,"\\'")}')">추가</button></div>
  <button type="button" onclick="closeModal()" style="margin-top:14px">닫기</button>`);
};
window.addCategorySpec=(key,category)=>{
  const input=document.getElementById('add-cat-spec'), value=input.value.trim();
  if(!value){ alert('새 규격을 입력하세요.'); return; }
  const data=categories[key]; data.specs=data.specs||{}; const specs=data.specs[category]||[];
  if(specs.includes(value)){ alert('이미 있는 규격입니다.'); return; }
  data.specs[category]=[...specs,value]; syncCategoryCache(); openCategorySpecs(key,category);
  optimisticSave(()=>api('/api/categories',{method:'POST',body:JSON.stringify({type:key,category,spec:value}),keepCache:true}),null,['/api/categories']);
};
window.deleteCategorySpec=(key,category,value)=>{
  if(!confirm(value+' 규격을 삭제할까요? 기존 입출고 기록은 지워지지 않습니다.')) return;
  const data=categories[key]; data.specs[category]=((data.specs||{})[category]||[]).filter(v=>v!==value);
  syncCategoryCache(); openCategorySpecs(key,category);
  optimisticSave(()=>api('/api/categories',{method:'DELETE',body:JSON.stringify({type:key,category,spec:value}),keepCache:true}),null,['/api/categories']);
};
window.addListItem=key=>{
  const input=document.getElementById('add-'+key), value=input.value.trim();
  if(!value){ alert('새 항목을 입력하세요.'); return; }
  if((lists[key]||(key==='설비'?['2호기','3호기','5호기']:[])).includes(value)){ alert('이미 있는 항목입니다.'); return; }
  lists[key]=[...(lists[key]||(key==='설비'?['2호기','3호기','5호기']:[])),value];
  patchCache('/api/lists',v=>{ v.lists=lists; });
  render();
  optimisticSave(()=>api('/api/lists',{method:'POST',body:JSON.stringify({category:key,value}),keepCache:true}),null,['/api/lists']);
};
window.deleteListItem=(key,value)=>{
  if(!confirm(value+' 항목을 삭제할까요?')) return;
  lists[key]=(lists[key]||(key==='설비'?['2호기','3호기','5호기']:[])).filter(v=>v!==value);
  patchCache('/api/lists',v=>{ v.lists=lists; });
  render();
  optimisticSave(()=>api('/api/lists',{method:'DELETE',body:JSON.stringify({category:key,value}),keepCache:true}),null,['/api/lists']);
};
// ---- 폼 ----
function openModal(html){ $('#modal').innerHTML=`<div class="modal"><div class="box">${html}</div></div>`;
  const box=document.querySelector('#modal .box'); const scope=box.querySelector('form')||box;
  const btns=[...scope.children].filter(el=>el.tagName==='BUTTON');
  if(btns.length){ const foot=document.createElement('div'); foot.className='modal-actions'; btns[0].before(foot); btns.forEach(b=>foot.appendChild(b)); }
}
function closeModal(){ $('#modal').innerHTML=''; }
window.closeModal=closeModal;
function formData(form){ const o={}; new FormData(form).forEach((v,k)=>o[k]=String(v).trim()); return o; }
window.openProdForm=(m,row,copy,preset)=>{
  const L=lists, film2 = m==='3', src=row?curRows[row]||{}:{}, r=copy?{...src,'날짜':today()}:(preset?{...preset}:src), edit=!!row&&!copy;
  const filmName = film2?'필름1':'필름';
  openModal(`<h3>${M[m].name} 작업일보 ${edit?'수정':'입력'}</h3><form id="f" onsubmit="return submitProd(event,'${m}',${edit?row:'null'})">
  ${woSelectHtml(r['작업지시번호'],'prod')}
  <div class="wo-ref" id="wo-ref"></div>
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', L['거래처']||[], '거래처', r['거래처'])}${dl('품목', L['품목']||[], '품목', r['품목'])}${dl('규격', L['제품규격']||[], '제품 규격', r['규격'])}
  
  ${dl('알루미늄거래처', L['알루미늄거래처']||[], '알루미늄 거래처', r['알루미늄거래처'])}${dl('알루미늄규격', L['알루미늄규격']||[], '알루미늄 규격', r['알루미늄규격'])}<div class="stock-line" id="stock-알루미늄규격"></div><label>알루미늄 Lot</label><input name="알루미늄Lot" value="${esc(r['알루미늄Lot'])}">
  ${dl('유리섬유거래처', L['유리섬유거래처']||[], '유리섬유 거래처', r['유리섬유거래처'])}${dl('유리섬유규격', L['유리섬유규격']||[], '유리섬유 규격', r['유리섬유규격'])}<div class="stock-line" id="stock-유리섬유규격"></div><label>유리섬유 Lot</label><input name="유리섬유Lot" value="${esc(r['유리섬유Lot'])}">
  ${dl(filmName+'거래처', L['필름거래처']||[], filmName+' 거래처', r[filmName+'거래처'])}${dl(filmName+'규격', L['필름규격']||[], filmName+' 규격', r[filmName+'규격'])}<div class="stock-line" id="stock-${filmName}규격"></div><label>${filmName} Lot</label><input name="${filmName}Lot" value="${esc(r[filmName+'Lot'])}">
  ${film2?`${dl('필름2거래처', L['필름거래처']||[], '필름2 거래처', r['필름2거래처'])}${dl('필름2규격', L['필름규격']||[], '필름2 규격', r['필름2규격'])}<div class="stock-line" id="stock-필름2규격"></div><label>필름2 Lot</label><input name="필름2Lot" value="${esc(r['필름2Lot'])}">${dl('알루미늄2거래처', L['알루미늄거래처']||[], '알루미늄2 거래처', r['알루미늄2거래처'])}${dl('알루미늄2규격', L['알루미늄규격']||[], '알루미늄2 규격', r['알루미늄2규격'])}<div class="stock-line" id="stock-알루미늄2규격"></div><label>알루미늄2 Lot</label><input name="알루미늄2Lot" value="${esc(r['알루미늄2Lot'])}">`:''}
  <p style="color:#667085">생산량과 비고는 이 팝업에서 입력하지 않습니다. 목록에서 즉석으로 입력하세요.</p>
  <button class="primary" type="submit">${edit?'수정 저장':'저장 (맨 위에 추가)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
  const form=document.querySelector('#modal form');
  const applyRecipe=()=>{
    const item=form.querySelector('[name="품목"]').value.trim(), spec=form.querySelector('[name="규격"]').value.trim();
    const stage=item.includes('(1차)')?'1차':'';
    const base=item.replace(/\(1차\)$/,'');
    const rec=recipes.find(r=>r['품목']===item && r['제품규격']===spec)
      ||recipes.find(r=>r['품목']===base+'(1차)' && r['제품규격']===spec)
      ||recipes.find(r=>r['품목']===base && r['제품규격']===spec);
    const set=(name,val)=>{ const el=form.querySelector(`[name="${name}"]`); if(el) el.value=val||''; };
    if(rec){ set('알루미늄규격',rec['알루미늄규격']); set('유리섬유규격',rec['유리섬유규격']); set('필름규격',rec['필름규격']); set('필름1규격',rec['필름규격']); if(rec['알루미늄거래처']) set('알루미늄거래처',rec['알루미늄거래처']); if(rec['유리섬유거래처']) set('유리섬유거래처',rec['유리섬유거래처']); if(rec['필름거래처']){ set('필름거래처',rec['필름거래처']); set('필름1거래처',rec['필름거래처']); } }
    
    
    refreshStockLines(form);
  };
  form.querySelector('[name="품목"]').addEventListener('change', applyRecipe);
  form.querySelector('[name="규격"]').addEventListener('change', applyRecipe);
  const woSel=form.querySelector('#wo-select');
  const showWoRef=o=>{
    const el=form.querySelector('#wo-ref'); if(!el) return;
    const parts=[];
    if(o&&o['세분화규격']) parts.push('세분화 규격: '+o['세분화규격']);
    if(o&&o['비고']) parts.push('작업지시 비고: '+o['비고']);
    el.textContent=parts.join(' · '); el.style.display=parts.length?'':'none';
  };
  if(woSel) woSel.addEventListener('change',()=>{
    const o=workOrders.find(x=>x['번호']===woSel.value);
    showWoRef(o||null);
    if(!o) return;
    form.querySelector('[name="거래처"]').value=o['거래처'];
    form.querySelector('[name="품목"]').value=o['제품'];
    form.querySelector('[name="규격"]').value=o['규격'];
    applyRecipe(); refreshStockLines(form);
  });
  showWoRef((r['작업지시번호']&&workOrders.find(x=>x['번호']===r['작업지시번호']))||(r['세분화규격']||r['작업지시비고']?{세분화규격:r['세분화규격']||'',비고:r['작업지시비고']||''}:null));
  form.querySelectorAll('input').forEach(el=>el.addEventListener('change',()=>refreshStockLines(form)));
  if(!row&&r['품목']&&r['규격']) applyRecipe();
  refreshStockLines(form);
};
window.submitProd=async(e,m,row)=>{ e.preventDefault(); const b={machine:m, ...formData(e.target)};
  const stage=m==='3'?'':((String(b['품목']||'').includes('(1차)')||/1차$/.test(String(b['품목']||'')))?'1차':String(b['품목']||'').includes('ALGCPE')?'2차':''); delete b['공정'];
  if(stage==='1차'){ if(!b['품목'].includes('(1차)')&&!/1차$/.test(b['품목'])) b['품목']+='(1차)'; if(b['알루미늄거래처']==='1차') b['알루미늄거래처']=''; }
  else if(stage==='2차'){ b['품목']=b['품목'].replace(/\(1차\)$/,''); b['알루미늄거래처']='1차'; b['알루미늄규격']=''; b['유리섬유규격']=''; }
  else if(m!=='3'){ b['품목']=b['품목'].replace(/\(1차\)$/,''); if(b['알루미늄거래처']==='1차') b['알루미늄거래처']=''; }
  const baseItem=b['품목'].replace(/\(1차\)$/,'');
  const rec=recipes.find(r=>r['품목']===b['품목'] && r['제품규격']===b['규격'])
    ||recipes.find(r=>r['품목']===baseItem+'(1차)' && r['제품규격']===b['규격'])
    ||recipes.find(r=>r['품목']===baseItem && r['제품규격']===b['규격']);
  if(rec && !row){
    const film=b['필름규격']||b['필름1규격']||'';
    const diff=[['알루미늄',rec['알루미늄규격'],b['알루미늄규격']],['유리섬유',rec['유리섬유규격'],b['유리섬유규격']],['필름',rec['필름규격'],film]]
      .filter(([n,a,c])=>a && a!==c && !(stage==='1차'&&n==='필름') && !(stage==='2차'&&n!=='필름')).map(([n,a,c])=>`${n}: 평소 ${a} → 입력 ${c||'(빈칸)'}`);
    if(diff.length && !confirm('평소와 다른 규격입니다.\n'+diff.join('\n')+'\n\n이대로 저장할까요?')) return false;
  }
  if(rec && stage!=='1차' && !b['필름규격']) b['필름규격']=rec['필름규격']; if(rec && stage!=='2차' && !b['유리섬유규격']) b['유리섬유규격']=rec['유리섬유규격']; if(rec && stage!=='2차' && (!b['알루미늄규격']||b['알루미늄규격']==='1차 반제품')) b['알루미늄규격']=rec['알루미늄규격'];
  const firstRow=m==='2'?5:4, cacheKey=`/api/production?machine=${m}`;
  patchCachePrefix(cacheKey,v=>{ v.rows=v.rows||[];
    if(row){ const r=v.rows.find(x=>x._sheetRow===row); if(r) Object.assign(r,b); }
    else { shiftRows(v.rows,firstRow,1); v.rows.unshift({...b,생산량:'',비고:'',_sheetRow:firstRow}); } });
  if(b['작업지시번호']){ const o=workOrders.find(x=>x['번호']===b['작업지시번호']); if(o){ o['작업호기']=[...new Set([...(o['작업호기']||[]),m+'호기'])].sort(); if(!['작업완료','출고완료','보류'].includes(o['상태'])) o['상태']='작업중'; syncWoCache(); } }
  invalidateApiCache('/api/inventory'); invalidateApiCache('/api/raji');
  closeModal(); render();
  optimisticSave(()=>row?api(`/api/production/${m}/${row}`,{method:'PUT',body:JSON.stringify(b),keepCache:true})
                       :api('/api/production',{method:'POST',body:JSON.stringify(b),keepCache:true}),
    r=>{ (r.workOrders||[]).forEach(updated=>{ const o=workOrders.find(x=>x['번호']===updated['번호']); if(o) Object.assign(o,updated); }); if((r.workOrders||[]).length) syncWoCache(); },
    ['/api/production','/api/workorders','/api/workdata']);
  return false; };
window.saveQty=(m,row)=>{ const v=document.getElementById('qty-'+row).value;
  if(curRows[row]&&String(curRows[row]['생산량']??'')===String(v)) return;
  if(curRows[row]) curRows[row]['생산량']=v;
  invalidateApiCache('/api/inventory'); invalidateApiCache('/api/raji');
  optimisticSave(()=>api(`/api/production/${m}/${row}/qty${curRows[row]&&curRows[row]._id?('?id='+encodeURIComponent(curRows[row]._id)):''}`,{method:'PATCH',body:JSON.stringify({qty:v}),keepCache:true}),
    r=>{ if(r.workOrder){ const o=workOrders.find(x=>x['번호']===r.workOrder['번호']);
      if(o){ o['생산수량']=r.workOrder['생산수량']; o['상태']=r.workOrder['상태']; o['작업호기']=[...new Set([...(o['작업호기']||[]),...(r.workOrder['작업호기']||[]),m+'호기'])].sort(); syncWoCache(); } } },
    ['/api/production','/api/workorders']); };
window.saveNote=(kind,m,row)=>{ const v=document.getElementById('note-'+kind+'-'+row).value;
  if(curRows[row]&&String(curRows[row]['비고']??'')===String(v)) return;
  const path=(kind==='prod'?`/api/production/${m}/${row}/note`:`/api/workdata/${m}/${row}/note`)+(curRows[row]&&curRows[row]._id?('?id='+encodeURIComponent(curRows[row]._id)):'');
  if(curRows[row]) curRows[row]['비고']=v;
  optimisticSave(()=>api(path,{method:'PATCH',body:JSON.stringify({note:v}),keepCache:true}),null,[kind==='prod'?'/api/production':'/api/workdata']); };
window.saveWorkField=(m,row,field,value,id)=>{
  const r=(id&&curList.rows.find(x=>x._id===id))||curRows[row]; if(!r||String(r[field]??'')===String(value)) return;
  r[field]=value;
  const b={machine:m,날짜:r['날짜'],거래처:r['거래처'],품목:r['품목'],규격:r['규격']};
  M[m].work.forEach(f=>b[f]=r[f]||'');
  optimisticSave(()=>api(`/api/workdata/${m}/${row}${r._id?('?id='+encodeURIComponent(r._id)):''}`,{method:'PUT',body:JSON.stringify(b),keepCache:true}),null,['/api/workdata']);
};
window.openWorkForm=(m, pre, row)=>{
  const r=row?curRows[row]||{}:(pre||{}), edit=!!row;
  openModal(`<h3>${M[m].name} 작업데이터 ${edit?'수정':'입력'}</h3><form onsubmit="return submitWork(event,'${m}',${row||'null'})">
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', lists['거래처']||[], '거래처', r['거래처'])}${dl('품목', lists['품목']||[], '품목', r['품목'])}${dl('규격', lists['제품규격']||[], '제품 규격', r['규격'])}
  ${M[m].work.map(f=>`<label>${f}</label><input name="${f}" value="${esc(r[f])}">`).join('')}
  <p style="color:#667085">비고는 목록에서 즉석으로 입력하세요.</p>
  <button class="primary" type="submit">${edit?'수정 저장':'저장 (맨 위에 추가)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitWork=(e,m,row)=>{ e.preventDefault(); const b={machine:m, ...formData(e.target)};
  patchCachePrefix(`/api/workdata?machine=${m}`,v=>{ v.rows=v.rows||[];
    if(row){ const r=v.rows.find(x=>x._sheetRow===row); if(r) Object.assign(r,b); }
    else { shiftRows(v.rows,3,1); v.rows.unshift({...b,_sheetRow:3}); } });
  closeModal(); render();
  optimisticSave(()=>row?api(`/api/workdata/${m}/${row}`,{method:'PUT',body:JSON.stringify(b),keepCache:true})
                       :api('/api/workdata',{method:'POST',body:JSON.stringify(b),keepCache:true}),null,['/api/workdata']);
  return false; };
window.readInvoice=input=>{
  const file=input.files[0]; if(!file)return;
  const img=new Image(); img.onload=async()=>{
    const scale=Math.min(1,1600/Math.max(img.width,img.height));
    const c=document.createElement('canvas'); c.width=Math.round(img.width*scale); c.height=Math.round(img.height*scale);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    URL.revokeObjectURL(img.src);
    openModal('<h3>송장 읽는 중…</h3>');
    try{
      const r=await api('/api/invoice-ocr',{method:'POST',body:JSON.stringify({image:c.toDataURL('image/jpeg',0.85)})});
      const d=r.data||{}, rows=d.rows||[];
      window._invoice={...d,rows};
      openModal(`<h3>송장 확인</h3>
      <label>거래처</label><input id="inv-customer" value="${esc(d['거래처']||'')}">
      <label>날짜</label><input type="date" id="inv-date" value="${esc(d['날짜']||today())}">
      ${rows.map((x,i)=>`<div style="display:flex;gap:6px;margin:6px 0">
        <input id="inv-item-${i}" value="${esc(x['품목']||'')}" style="flex:1;min-width:90px">
        <input id="inv-spec-${i}" value="${esc(x['규격']||'')}" style="flex:1;min-width:90px">
        <input id="inv-qty-${i}" type="number" step="any" value="${esc(x['수량']||'')}" style="width:90px">
        <select id="inv-unit-${i}"><option ${x['단위']!=='KG'?'selected':''}>M</option><option ${x['단위']==='KG'?'selected':''}>KG</option></select>
      </div>`).join('')||'<p>읽은 항목이 없습니다.</p>'}
      <button class="primary" onclick="saveInvoice()">입고 등록</button> <button type="button" onclick="closeModal()">취소</button>`);
    }catch(e){ openModal(`<h3>송장 읽기 실패</h3><p>${esc(e.message)}</p><button type="button" onclick="closeModal()">닫기</button>`); }
  }; img.src=URL.createObjectURL(file);
};
window.saveInvoice=async()=>{
  const d=window._invoice||{}, rows=d.rows||[];
  const customer=document.querySelector('#inv-customer').value.trim();
  const date=document.querySelector('#inv-date').value||today();
  // 같은 품목·규격·단위는 합쳐서 등록한다.
  const merged={};
  rows.forEach((x,i)=>{
    const item=document.querySelector('#inv-item-'+i).value.trim();
    const spec=document.querySelector('#inv-spec-'+i).value.trim();
    const qty=Number(document.querySelector('#inv-qty-'+i).value)||0;
    const unit=document.querySelector('#inv-unit-'+i).value;
    const k=item+'|'+spec+'|'+unit;
    if(!merged[k]) merged[k]={item,spec,qty:0,unit};
    merged[k].qty+=qty;
  });
  for(const x of Object.values(merged)){
    let qty=x.qty, note='';
    if(x.item==='알루미늄'&&x.unit==='KG'){
      const r=kgToM(x.qty,x.spec); qty=r.saved;
      note=`${x.qty}kg / 환산 ${r.raw.toLocaleString('ko-KR')}M`;
    }
    await api('/api/movements',{method:'POST',body:JSON.stringify({type:'in','날짜':date,'거래처':customer,'품목':x.item,'규격':x.spec,'수량':String(qty),'비고':note})});
  }
  closeModal(); render();
};

window.openMoveForm=(t,row,copy)=>{
  const label=t==='in'?'입고':'출고', src=row?curRows[row]||{}:{}, r=copy?{...src,'날짜':today()}:src, edit=!!row&&!copy;
  const cat=categories[t]||{categories:[],specs:{}};
  const itemOpts=cat.categories.length?cat.categories:(lists['품목']||[]);
  const specOpts=(cat.specs&&cat.specs[r['품목']])||lists['제품규격']||[];
  openModal(`<h3>${label} ${edit?'수정':'입력'}</h3><form id="move-form" onsubmit="return submitMove(event,'${t}',${edit?row:'null'})">
  ${t==='out'?woSelectHtml(r['작업지시번호'],'out'):''}
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', lists['거래처']||[], '거래처', r['거래처'])}${dl('품목', itemOpts, '품목', r['품목'])}${dl('규격', specOpts, '규격', r['규격'])}
  ${t==='in'?`<div id="kg-unit" style="display:none"><label>수량 단위</label><div style="display:flex;gap:6px"><button type="button" id="unit-m" onclick="setMoveUnit('M')">M</button><button type="button" id="unit-kg" onclick="setMoveUnit('KG')">KG</button></div><input type="hidden" name="단위" value="M"></div>`:''}
  <label id="qty-label">수량(M)</label><input type="number" step="any" name="수량" value="${esc(r['수량'])}" required oninput="updateKgPreview()">
  ${t==='in'?'<p id="kg-preview" style="color:#667085"></p>':''}
  ${t==='out'?`<label style="display:flex;gap:8px;align-items:center;margin:10px 0"><input type="checkbox" style="width:18px;height:18px;flex:none;margin:0" name="자재판매" ${String(r['비고']||'').includes('[자재판매]')?'checked':''}> 자재 판매 (재고에서 차감)</label>`:''}<label>비고</label><input name="비고" value="${esc(String(r['비고']||'').replace('[자재판매] ',''))}">
  <button class="primary" type="submit">${edit?'수정 저장':'저장'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
  const form=document.querySelector('#move-form');
  const itemInput=form.querySelector('[name="품목"]');
  if(t==='in'){ const syncUnit=()=>{ const el=form.querySelector('#kg-unit'); if(el) el.style.display=itemInput.value.trim()==='알루미늄'?'':'none'; if(itemInput.value.trim()!=='알루미늄') setMoveUnit('M'); updateKgPreview(); };
    itemInput.addEventListener('input',syncUnit); form.querySelector('[name="규격"]').addEventListener('input',updateKgPreview); itemInput.addEventListener('change',syncUnit); syncUnit(); }
  itemInput.addEventListener('change',()=>{
    const specs=(cat.specs&&cat.specs[itemInput.value.trim()])||[];
    setComboOptions(form.querySelector('[name="규격"]'), specs);
  });
  const woSel=form.querySelector('#wo-select');
  if(woSel) woSel.addEventListener('change',()=>{
    const o=workOrders.find(x=>x['번호']===woSel.value); if(!o) return;
    form.querySelector('[name="거래처"]').value=o['거래처'];
    itemInput.value=o['제품'];
    itemInput.dispatchEvent(new Event('change'));
    form.querySelector('[name="규격"]').value=o['규격'];
    form.querySelector('[name="수량"]').value=o['계획수량']||'';
  });
};
window.setMoveUnit=u=>{ const f=document.querySelector('#move-form'); if(!f)return;
  f.querySelector('[name="단위"]').value=u;
  f.querySelector('#qty-label').textContent='수량('+u+')';
  f.querySelector('#unit-m').className=u==='M'?'primary':'';
  f.querySelector('#unit-kg').className=u==='KG'?'primary':'';
  updateKgPreview(); };
window.kgToM=(kg,spec)=>{ const m=String(spec||'').match(/([\d.]+)\s*\*\s*([\d.]+)/); if(!m)return 0;
  const raw=Number(kg)/2.71/Number(m[2])/Number(m[1])*1000000;
  return {raw:Math.floor(raw), saved:Math.floor(raw/1000)*1000+(raw%1000>=500?1000:0)}; };
window.updateKgPreview=()=>{ const f=document.querySelector('#move-form'); if(!f)return;
  const p=f.querySelector('#kg-preview'); if(!p)return;
  if(f.querySelector('[name="단위"]')?.value!=='KG'){ p.textContent=''; return; }
  const kg=f.querySelector('[name="수량"]').value, spec=f.querySelector('[name="규격"]').value;
  const r=kgToM(kg,spec);
  p.textContent=r.raw?`환산 ${r.raw.toLocaleString('ko-KR')}M → 저장 수량 ${r.saved.toLocaleString('ko-KR')}M (1,000M 단위, 500 이상 올림)`:'규격을 두께*폭으로 입력하면 환산됩니다.'; };

window.submitMove=(e,t,row)=>{ e.preventDefault(); const b={type:t, ...formData(e.target)};
  if(t==='in'&&b['품목']==='알루미늄'&&b['단위']==='KG'){
    const r=kgToM(b['수량'],b['규격']);
    if(!r.raw){ alert('규격을 두께*폭으로 입력해 주세요.'); return false; }
    const note=`${b['수량']}kg / 환산 ${r.raw.toLocaleString('ko-KR')}M`;
    b['비고']=b['비고']?b['비고']+' '+note:note;
    b['수량']=String(r.saved);
  }
  if(b['자재판매']) b['비고']='[자재판매] '+(b['비고']||''); delete b['자재판매']; delete b['단위'];
  const sortRows=rows=>rows.sort((a,c)=>String(c['날짜']).localeCompare(String(a['날짜']))||c._sheetRow-a._sheetRow);
  patchCachePrefix(`/api/movements?type=${t}`,v=>{ v.rows=v.rows||[];
    if(row){ const r=v.rows.find(x=>x._sheetRow===row); if(r) Object.assign(r,b); }
    else { shiftRows(v.rows,3,1); v.rows.push({...b,_sheetRow:3}); }
    sortRows(v.rows); });
  for(const key of [...apiCache.keys()]) if(key.startsWith(`/api/movements?type=${t==='in'?'out':'in'}`)) apiCache.delete(key);
  invalidateApiCache('/api/inventory'); invalidateApiCache('/api/raji');
  if(t==='out'&&b['작업지시번호']){ const o=workOrders.find(x=>x['번호']===b['작업지시번호']);
    if(o){ o['상태']='출고완료'; o['출고일']=b['날짜']; syncWoCache(); } }
  closeModal(); render();
  optimisticSave(()=>row?api(`/api/movements/${t}/${row}`,{method:'PUT',body:JSON.stringify(b),keepCache:true})
                       :api('/api/movements',{method:'POST',body:JSON.stringify(b),keepCache:true}),
    r=>{ if(t==='in'&&r&&r.registered&&r.registered.length){ Promise.all([api('/api/lists?ts='+Date.now()),api('/api/categories?ts='+Date.now())]).then(([l,c])=>{ if(l.lists) lists=l.lists; if(c.in&&c.out) categories={in:c.in,out:c.out}; }).catch(()=>{}); } },
    ['/api/movements','/api/workorders']);
  return false; };
window.copyProd=(m,row)=>openProdForm(m,row,true);
window.copyMove=(t,row)=>openMoveForm(t,row,true);
window.deleteRow=(path,id)=>{
  openModal(`<h3>기록 삭제</h3><p>이 기록을 삭제할까요? 시트에서도 지워집니다.</p><button class="danger" onclick="confirmDeleteRow('${path}','${id||''}')">삭제</button> <button type="button" onclick="closeModal()">취소</button>`);
};
window.confirmDeleteRow=(path,id)=>{
  closeModal();
  const row=Number(path.split('/').pop());
  const cacheKey=path.startsWith('/api/workorders')?'/api/workorders'
    :path.startsWith('/api/production')?`/api/production?machine=${path.split('/')[3]}`
    :path.startsWith('/api/workdata')?`/api/workdata?machine=${path.split('/')[3]}`
    :path.startsWith('/api/movements')?`/api/movements?type=${path.split('/')[3]}`
    :path.startsWith('/api/inspection')?'/api/inspection':null;
  const target=(curList.rows||[]).find(r=>id&&r._id===id)||(curList.rows||[]).find(r=>r._sheetRow===row);
  if(path.startsWith('/api/production')&&target&&target['작업지시번호']){
    const qty=Number(String(target['생산량']||'').replace(/,/g,''))||0;
    const o=workOrders.find(x=>x['번호']===target['작업지시번호']);
    if(o&&qty){ o['생산수량']=Math.max(0,(Number(String(o['생산수량']).replace(/,/g,''))||0)-qty);
      if(o['상태']!=='출고완료'&&o['상태']!=='보류')
        o['상태']=(Number(String(o['계획수량']).replace(/,/g,''))>0&&o['생산수량']>=Number(String(o['계획수량']).replace(/,/g,'')))?'작업완료':(o['생산수량']>0?'작업중':'대기');
      syncWoCache(); }
    invalidateApiCache('/api/inventory'); invalidateApiCache('/api/raji');
  }
  if(path.startsWith('/api/workorders')){ workOrders=workOrders.filter(o=>o._sheetRow!==row); shiftRows(workOrders,row+1,-1); syncWoCache(); }
  else if(cacheKey) patchCachePrefix(cacheKey,v=>{ v.rows=(v.rows||[]).filter(r=>r._sheetRow!==row); shiftRows(v.rows,row+1,-1); });
  render();
  optimisticSave(()=>api(path+((id||(target&&target._id))?('?id='+encodeURIComponent(id||target._id)):''),{method:'DELETE',keepCache:true}),null,[path.split('/').slice(0,3).join('/'),'/api/workorders','/api/production','/api/workdata']);
};


// ---- 생산 스케줄 ----
// 날짜 세로 행, 열 출고→2호기→5호기→3호기. 네모 한 칸 0~1,000M, 호기 열 안에서 옆으로 한 줄로 늘어난다.
let schedData={blocks:[],companyHolidays:[]};
const SCHED_HOLIDAYS={'2026-01-01':'신정','2026-02-16':'설날 연휴','2026-02-17':'설날','2026-02-18':'설날 연휴','2026-03-01':'삼일절','2026-03-02':'대체공휴일','2026-05-05':'어린이날','2026-05-24':'부처님오신날','2026-05-25':'대체공휴일','2026-06-06':'현충일','2026-08-15':'광복절','2026-08-17':'대체공휴일','2026-09-24':'추석 연휴','2026-09-25':'추석','2026-09-26':'추석 연휴','2026-10-03':'개천절','2026-10-05':'대체공휴일','2026-10-09':'한글날','2026-12-25':'크리스마스','2027-01-01':'신정','2027-02-06':'설날 연휴','2027-02-07':'설날','2027-02-08':'설날 연휴','2027-03-01':'삼일절','2027-05-05':'어린이날','2027-05-13':'부처님오신날','2027-06-06':'현충일','2027-08-15':'광복절','2027-08-16':'대체공휴일','2027-09-14':'추석 연휴','2027-09-15':'추석','2027-09-16':'추석 연휴','2027-10-03':'개천절','2027-10-04':'대체공휴일','2027-10-09':'한글날','2027-12-25':'크리스마스'};
function schedDateAdd(ds,n){ const d=new Date(ds+'T00:00:00'); d.setDate(d.getDate()+n); return d.toISOString().slice(0,10); }
function schedMonday(ds){ const d=new Date(ds+'T00:00:00'); const off=(d.getDay()+6)%7; return schedDateAdd(ds,-off); }
function schedSave(){ optimisticSave(()=>api('/api/schedule',{method:'PUT',body:JSON.stringify(schedData),keepCache:true}),null,['/api/schedule']); }
const SCHED_COLORS=[['#1971c2','#dbeafe'],['#e8590c','#ffe8cc'],['#2b8a3e','#d3f9d8'],['#c2255c','#ffdeeb'],['#6741d9','#e5dbff'],['#0b7285','#c5f6fa'],['#e67700','#fff3bf'],['#a61e4d','#fcc2d7'],['#364fc7','#dbe4ff'],['#087f5b','#c3fae8'],['#862e9c','#f3d9fa'],['#d9480f','#ffe8cc']];
function schedColor(wo){ if(!wo) return SCHED_COLORS[0]; let h=0; for(const c of String(wo)) h=(h*31+c.charCodeAt(0))>>>0; return SCHED_COLORS[h%SCHED_COLORS.length]; }
function schedBlockHtml(b){
  const pct=Math.max(0,Math.min(100,(Number(b.qty)||0)/10)); const col=schedColor(b.wo||b.label);
  return `<div class="sched-block" draggable="true" title="${esc(b.label)} ${numFmt(b.qty)}M${b.wo?' · '+esc(b.wo):''}" ondragstart="schedDragStart(event,'block','${esc(b.id)}')" onclick="schedEditBlock('${esc(b.id)}')" style="border-color:${col[0]}"><i style="width:${pct}%;background:${col[1]}"></i><span>${esc(String(b.label).replace(/^[^ ]+ (?=.*\*)/,''))}</span>${(b.stage||b.qty!==1000)?`<small>${b.stage?b.stage+'차':''}${b.stage&&b.qty!==1000?' · ':''}${b.qty!==1000?numFmt(b.qty)+'M':''}</small>`:''}</div>`;
}
async function schedulePage(){
  const [d]=await Promise.all([api('/api/schedule').catch(()=>({blocks:[],companyHolidays:[]})),loadWorkOrders()]);
  schedData={blocks:d.blocks||[],companyHolidays:d.companyHolidays||[]};
  const range=state.schedRange||14;
  if(!state.schedStart) state.schedStart=schedMonday(today());
  const dates=Array.from({length:range},(_,i)=>schedDateAdd(state.schedStart,i));
  const placedWo=new Set(schedData.blocks.map(b=>b.wo).filter(Boolean));
  const unassigned=workOrders.filter(o=>o['상태']!=='출고완료'&&!placedWo.has(o['번호']))
    .map(o=>({...o,remain:(Number(String(o['계획수량']||'').replace(/,/g,''))||0)-(Number(o['생산수량'])||0)}))
    .filter(o=>o.remain>0)
    .sort((a,b)=>String(a['납품일자']||'9999').localeCompare(String(b['납품일자']||'9999')));
  const side=schedData.blocks.filter(b=>b.lane==='side');
  const cell=(date,lane)=>{
    if(lane==='out'){
      const ships=workOrders.filter(o=>String(o['납품일자']||'').slice(0,10)===date&&o['상태']!=='출고완료');
      return `<div class="sched-cell sched-out">${ships.map(o=>`<div class="sched-ship" title="${esc(o['번호'])}">${esc(o['거래처'])} ${esc(o['규격'])}<small>${numFmt(o['계획수량'])}M</small></div>`).join('')}</div>`;
    }
    const blocks=schedData.blocks.filter(b=>b.date===date&&b.lane===lane);
    return `<div class="sched-cell" ondragover="event.preventDefault()" ondrop="schedDrop(event,'${date}','${lane}')">${blocks.map(schedBlockHtml).join('')}</div>`;
  };
  const rows=dates.map(date=>{
    const dow='일월화수목금토'[new Date(date+'T00:00:00').getDay()];
    const hol=SCHED_HOLIDAYS[date], dowN=new Date(date+'T00:00:00').getDay(), isHol=(!!hol||dowN===0||dowN===6)!==schedData.companyHolidays.includes(date);
    const cls=[date===today()?'sched-today':'',isHol?'sched-holiday':''].join(' ');
    return `<div class="sched-row ${cls}">
      <button class="sched-date" title="눌러서 회사 휴무 지정/해제" onclick="schedToggleHoliday('${date}')"><b>${Number(date.slice(5,7))}/${Number(date.slice(8,10))}</b> ${dow}${hol?`<small>${esc(hol)}</small>`:''}</button>
      ${cell(date,'out')}${cell(date,'2')}${cell(date,'5')}${cell(date,'3')}</div>`;
  }).join('');
  return `<h2>생산스케줄</h2>
  <div class="toolbar sched-toolbar">
    <span class="seg"><i class="seg-ind"></i>${[[7,'이번 주'],[14,'2주'],[30,'한 달']].map(([n,t])=>`<button class="${range===n?'active':''}" onclick="state.schedRange=${n};render()">${t}</button>`).join('')}</span>
    <button onclick="state.schedStart=schedDateAdd(state.schedStart,-${range});render()">← 이전</button>
    <button onclick="state.schedStart=schedMonday(today());render()">오늘</button>
    <button onclick="state.schedStart=schedDateAdd(state.schedStart,${range});render()">다음 →</button>
    <button onclick="schedAddBlock()">+ 작업 추가</button>
    <button onclick="schedClearAll()">스케줄 비우기</button>
    <button style="margin-left:auto" onclick="window.print()">인쇄</button>
  </div>
  <div class="sched-wrap">
    <div class="card sched-main">
      <div class="sched-row sched-head"><div>날짜</div><div>출고</div><div>2호기</div><div>5호기</div><div>3호기</div></div>
      ${rows}
    </div>
    <aside class="sched-side">
      <div class="card"><h3>미배정 작업지시</h3>
        ${unassigned.map(o=>{const due=String(o['납품일자']||'').slice(0,10);const col=schedColor(o['번호']);return `<div class="sched-wo ${due&&due<today()?'sched-overdue':''}" draggable="true" ondragstart="schedDragStart(event,'wo','${esc(o['번호'])}')" style="border-left:5px solid ${col[0]};background:${col[1]}"><b>${esc(o['거래처'])} ${esc(o['제품'])} ${esc(o['규격'])}</b><small>${esc(o['번호'])} · 납품 ${due||'ASAP'} · 남은 ${numFmt(o.remain)}M</small></div>`;}).join('')||'<p class="dash-sub">없습니다.</p>'}
      </div>
      <div class="card" ondragover="event.preventDefault()" ondrop="schedDrop(event,'','side')"><h3>옆에 둔 작업</h3>
        <div class="sched-side-blocks">${side.map(schedBlockHtml).join('')||'<p class="dash-sub">없습니다. 네모를 여기로 끌어다 놓을 수 있습니다.</p>'}</div>
      </div>
    </aside>
  </div>`;
}
window.schedDragStart=(e,kind,id)=>{ e.dataTransfer.setData('text/plain',kind+':'+id); e.dataTransfer.effectAllowed='move'; };
window.schedDrop=(e,date,lane)=>{
  e.preventDefault();
  const [kind,id]=String(e.dataTransfer.getData('text/plain')).split(/:(.+)/).filter(Boolean);
  if(kind==='block'){
    const b=schedData.blocks.find(x=>x.id===id); if(!b) return;
    b.lane=lane; if(date) b.date=date;
  }else if(kind==='wo'){
    const o=workOrders.find(x=>x['번호']===id); if(!o||lane==='side'&&!date) { if(!o) return; }
    const remain=Math.max(0,(Number(String(o['계획수량']||'').replace(/,/g,''))||0)-(Number(o['생산수량'])||0));
    if(remain<=0) return;
    let left=remain, n=0;
    const stages=String(o['제품']||'').includes('ALGCPE')?['1','2']:[''];
    while(left>0){ const q=Math.min(1000,left);
      for(const st of stages) schedData.blocks.push({id:'b'+Date.now()+'-'+(n++),date:date||today(),lane,label:String(o['규격']||'').trim(),qty:q,wo:o['번호'],stage:st});
      left-=q; }
  }else return;
  schedSave(); render();
};
window.schedToggleHoliday=date=>{
  const i=schedData.companyHolidays.indexOf(date);
  if(i>=0) schedData.companyHolidays.splice(i,1); else schedData.companyHolidays.push(date);
  schedSave(); render();
};
window.schedEditBlock=id=>{
  const b=schedData.blocks.find(x=>x.id===id); if(!b) return;
  openModal(`<h3>작업 수정</h3><form onsubmit="return schedSubmitBlock(event,'${esc(id)}')">
    <label>작업명</label><input name="label" value="${esc(b.label)}" required>
    <label>수량 (M, 한 칸 최대 1,000)</label><input name="qty" type="number" min="0" max="1000" step="10" value="${esc(b.qty)}" required>
    <label>날짜</label><input name="date" type="date" value="${esc(b.date)}">
    <label>1차·2차</label><select name="stage">${[['','구분 없음'],['1','1차'],['2','2차']].map(([v,t])=>`<option value="${v}" ${String(b.stage||'')===v?'selected':''}>${t}</option>`).join('')}</select>
    <label>호기</label><select name="lane">${[['2','2호기'],['5','5호기'],['3','3호기'],['side','옆에 둔 작업']].map(([v,t])=>`<option value="${v}" ${b.lane===v?'selected':''}>${t}</option>`).join('')}</select>
    <button class="primary" type="submit">저장</button>
    <button class="danger" type="button" onclick="schedDeleteBlock('${esc(id)}')">삭제</button>
    <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.schedSubmitBlock=(e,id)=>{
  e.preventDefault(); const f=formData(e.target); const b=schedData.blocks.find(x=>x.id===id); if(!b) return false;
  b.label=f.label; b.qty=Math.max(0,Math.min(1000,Number(f.qty)||0)); if(f.date) b.date=f.date; b.lane=f.lane; b.stage=f.stage||'';
  closeModal(); schedSave(); render(); return false;
};
window.schedDeleteBlock=id=>{ schedData.blocks=schedData.blocks.filter(x=>x.id!==id); closeModal(); schedSave(); render(); };
window.schedClearAll=()=>{
  openModal(`<h3>스케줄 비우기</h3><p>배치된 칸을 전부 지웁니다. 작업지시는 지워지지 않습니다.</p>
    <button class="danger" onclick="schedData.blocks=[];schedData.companyHolidays=[];closeModal();schedSave();render()">전부 지우기</button>
    <button onclick="closeModal()">취소</button>`);
};
window.schedAddBlock=()=>{
  openModal(`<h3>작업 추가</h3><form onsubmit="return schedSubmitNew(event)">
    <label>작업명</label><input name="label" required placeholder="예: 40*850">
    <label>수량 (M, 한 칸 최대 1,000)</label><input name="qty" type="number" min="0" max="1000" step="10" value="1000" required>
    <label>날짜</label><input name="date" type="date" value="${today()}">
    <label>1차·2차</label><select name="stage"><option value="">구분 없음</option><option value="1">1차</option><option value="2">2차</option></select>
    <label>호기</label><select name="lane"><option value="2">2호기</option><option value="5">5호기</option><option value="3">3호기</option><option value="side">옆에 둔 작업</option></select>
    <button class="primary" type="submit">추가</button><button type="button" onclick="closeModal()">취소</button></form>`);
};
window.schedSubmitNew=e=>{
  e.preventDefault(); const f=formData(e.target);
  schedData.blocks.push({id:'b'+Date.now(),date:f.date||today(),lane:f.lane,label:f.label,qty:Math.max(0,Math.min(1000,Number(f.qty)||0)),wo:'',stage:f.stage||''});
  closeModal(); schedSave(); render(); return false;
};

// ---- 작업지시 ----
let workOrders=[], categories={in:{categories:[],specs:{}},out:{categories:[],specs:{}}}, invItems=[];
const numFmt=v=>{ const n=Number(String(v??'').replace(/,/g,'')); return Number.isFinite(n)?n.toLocaleString('ko-KR'):'0'; };
async function loadWorkOrders(){ try{ workOrders=(await api('/api/workorders')).rows||[]; }catch(e){ workOrders=[]; } return workOrders; }
function syncWoCache(){ apiCache.set('/api/workorders',{t:Date.now(),v:{ok:true,rows:workOrders}}); }
function woStatusLabel(o){ const s=(o&&typeof o==='object')?(o['상태']||'대기'):o; const machines=(o&&typeof o==='object'&&Array.isArray(o['작업호기']))?o['작업호기']:[]; return s==='작업중'&&machines.length?machines.join('·')+' 작업중':(s||'대기'); }
function woBadge(o){ const s=(o&&typeof o==='object')?(o['상태']||'대기'):o; const cls={'작업완료':'st-done','출고완료':'st-shipped','작업중':'st-working','보류':'st-hold'}[s]||''; return `<span class="badge ${cls}">${esc(woStatusLabel(o))}</span>`; }
async function workOrderPage(){
  await loadWorkOrders();
  const filter=state.woFilter||'전체';
  const rows=filter==='전체'?workOrders:workOrders.filter(o=>o['상태']===filter);
  curList={rows, rowHtml:o=>`<tr class="wo-row" onclick="openMachineSelect('${esc(o['번호'])}')"><td><b>${esc(o['번호'])}</b></td><td>${esc(o['거래처'])}</td><td>${esc(o['제품'])}</td><td class="center">${esc(o['규격'])}${o['세분화규격']?' / '+esc(o['세분화규격']):''}</td><td class="num">${numFmt(o['계획수량'])}</td><td class="num">${numFmt(o['생산수량'])}</td><td>${o['납품일자']?esc(String(o['납품일자']).slice(0,10)):'ASAP'}</td><td>${woBadge(o)}</td><td>${esc(o['비고'])}</td><td><span class="row-btns">${['작업완료','출고완료'].includes(o['상태'])?'':`<button onclick="event.stopPropagation();completeWo(${o._sheetRow},'${o._id||''}')">완료</button>`}<button onclick="event.stopPropagation();openWoForm(${o._sheetRow})">수정</button><button onclick="event.stopPropagation();copyWo(${o._sheetRow})">복사</button><button class="danger" onclick="event.stopPropagation();deleteRow('/api/workorders/${o._sheetRow}','${o._id||''}')">삭제</button></span></td></tr>`};
  return `<h2>작업지시</h2>
  <div class="toolbar"><button class="primary" onclick="openWoForm()">+ 작업지시 입력</button>
  <span class="seg"><i class="seg-ind"></i>${['전체','대기','작업중','작업완료','출고완료'].map(f=>`<button class="${filter===f?'active':''}" onclick="segPick(this,'${f}')">${f}</button>`).join('')}</span>
  ${searchBox('검색: 번호, 거래처, 제품, 규격 등')}<label style="cursor:pointer;display:inline-flex;align-items:center;justify-content:center;height:40px;margin-left:auto;padding:0 12px;border:1px solid #d0d7de;border-radius:8px;color:#1971c2" title="발주서 사진">발주서<input type="file" accept="image/*" capture="environment" style="display:none" onchange="readOrder(this)"></label></div>
  <p style="color:#667085">작업지시를 누르면 호기를 골라 생산 입력을 시작합니다.</p>
  <div class="card table-wrap"><table><thead><tr><th>작업번호</th><th>거래처</th><th>제품</th><th class="center">규격</th><th class="num">계획 수량</th><th class="num">생산 수량</th><th>납품일자</th><th>상태</th><th>비고</th><th>관리</th></tr></thead>
  <tbody id="tbody">${rows.map(curList.rowHtml).join('')||'<tr><td>작업지시가 없습니다.</td></tr>'}</tbody></table></div>`;
}
window.completeWo=async(row,id)=>{ const o=workOrders.find(x=>x._sheetRow===row); if(o){o['상태']='작업완료';o['수동완료']='Y';syncWoCache();render();} optimisticSave(()=>api('/api/workorders/'+row+'/complete'+(id?('?id='+encodeURIComponent(id)):''),{method:'POST',body:'{}',keepCache:true}),null,['/api/workorders']); };
window.copyWo=row=>{const o=workOrders.find(x=>x._sheetRow===row);if(!o)return;openWoForm();const f=document.querySelector('.modal form');if(!f)return;f.querySelector('[name="거래처"]').value=o['거래처']||'';f.querySelector('[name="제품"]').value=o['제품']||'';f.querySelector('[name="규격"]').value=o['규격']||'';f.querySelector('[name="세분화규격"]').value=o['세분화규격']||'';f.querySelector('[name="계획수량"]').value=String(o['계획수량']||'').replace(/,/g,'');f.querySelector('[name="납품일자"]').value=String(o['납품일자']||'').slice(0,10);f.querySelector('[name="비고"]').value=o['비고']||'';};
window.openWoForm=row=>{
  const o=row?workOrders.find(x=>x._sheetRow===row)||{}:{};
  openModal(`<h3>작업지시 ${row?'수정':'입력'}</h3><form onsubmit="return submitWo(event,${row||'null'})">
  ${row?`<p style="color:#667085">${esc(o['번호']||'')} · 생산 수량 ${numFmt(o['생산수량'])}M · ${esc(woStatusLabel(o))}</p>`:''}
  ${dl('거래처',lists['거래처']||[],'거래처',o['거래처']||'')}${dl('제품',lists['품목']||[],'제품',o['제품']||'')}${dl('규격',lists['제품규격']||[],'규격',o['규격']||'')}
  <label>세분화 규격 (작업 참고사항)</label><input name="세분화규격" value="${esc(o['세분화규격']||'')}" placeholder="예: 세부 치수·조건 등 작업자가 참고할 내용">
  <label>계획 수량(M)</label><input type="number" name="계획수량" min="0" value="${esc(String(o['계획수량']??'').replace(/,/g,''))}">
  <label>납품일자 (비우면 ASAP)</label><input type="date" name="납품일자" value="${esc(String(o['납품일자']||'').slice(0,10))}">
  ${row?`<label>상태</label><select name="상태">${['대기','작업중','작업완료','보류'].map(x=>`<option${(o['상태']||'대기')===x?' selected':''}>${x}</option>`).join('')}</select><p style="color:#667085;margin:4px 0 0">대기·작업중은 생산량에 따라 자동으로 표시됩니다. 완료를 잘못 눌렀으면 여기서 대기나 작업중으로 바꾸면 됩니다.${o['상태']==='출고완료'?' 출고완료는 출고 기록으로 정해져 여기서 바꿀 수 없습니다.':''}</p>`:`<label>상태</label><select name="상태"><option>대기</option><option>보류</option></select>`}
  <label>비고</label><input name="비고" value="${esc(o['비고']||'')}">
  <button class="primary" type="submit">${row?'수정 저장':'저장 (번호 자동 부여)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
const refreshMaster=()=>{ Promise.all([api('/api/lists?ts='+Date.now()),api('/api/categories?ts='+Date.now())]).then(([l,c])=>{ if(l.lists) lists=l.lists; if(c.in&&c.out) categories={in:c.in,out:c.out}; }).catch(()=>{}); };
window.submitWo=(e,row)=>{ e.preventDefault(); const b=formData(e.target);
  if(!b['거래처']||!b['제품']||!b['규격']){ alert('거래처·제품·규격을 입력하세요.'); return false; }
  if(row){
    const o=workOrders.find(x=>x._sheetRow===row);
    if(o){ Object.assign(o,{거래처:b['거래처'],제품:b['제품'],규격:b['규격'],세분화규격:b['세분화규격']||'',계획수량:b['계획수량']||'',납품일자:b['납품일자']||'',비고:b['비고']||''});
      if(o['상태']!=='출고완료'&&b['상태']){ o['수동완료']=b['상태']==='작업완료'?'Y':''; o['상태']=b['상태']==='작업완료'?'작업완료':b['상태']==='보류'?'보류':(Number(o['생산수량'])>0||(o['작업호기']||[]).length?'작업중':'대기'); } }
    syncWoCache(); closeModal(); render();
    optimisticSave(()=>api('/api/workorders/'+row,{method:'PUT',body:JSON.stringify(b),keepCache:true}),r=>{ if(r&&r.registered&&r.registered.length) refreshMaster(); },['/api/workorders']);
  } else {
    const prefix='WO-'+todayKST().replace(/-/g,'').slice(2)+'-';
    const seq=workOrders.filter(o=>String(o['번호']).startsWith(prefix)).reduce((mx,o)=>Math.max(mx,Number(String(o['번호']).slice(prefix.length))||0),0)+1;
    const o={거래처:b['거래처'],등록일:todayKST(),제품:b['제품'],규격:b['규격'],계획수량:b['계획수량']||'',납품일자:b['납품일자']||'',출고일:'',비고:b['비고']||'',번호:prefix+String(seq).padStart(2,'0'),생산수량:0,상태:b['상태']||'대기',세분화규격:b['세분화규격']||'',_sheetRow:4};
    shiftRows(workOrders,4,1); workOrders.unshift(o); syncWoCache(); closeModal(); render();
    optimisticSave(()=>api('/api/workorders',{method:'POST',body:JSON.stringify(b),keepCache:true}),
      r=>{ if(r['번호']&&r['번호']!==o['번호']){ o['번호']=r['번호']; if(state.page==='wo') render(); } if(r.registered&&r.registered.length) refreshMaster(); },['/api/workorders']);
  }
  return false; };
window.openMachineSelect=number=>{
  const o=workOrders.find(x=>x['번호']===number);
  if(o && ['작업완료','출고완료','보류'].includes(o['상태'])){ alert(o['번호']+'은(는) '+o['상태']+' 상태라 새로 작업할 수 없습니다.'); return; }
  const due=String((o&&o['납품일자'])||'').slice(0,10);
  if(/^\d{4}-\d{2}/.test(due) && due.slice(0,7)>todayKST().slice(0,7)){
    openModal(`<h3>${Number(due.slice(5,7))}월 납품인 작업지시입니다</h3><p>${esc(number)}${o?' · '+esc(o['거래처'])+' '+esc(o['제품'])+' '+esc(o['규격']):''}<br>납품일자: ${due}<br>미리 작업하시겠습니까?</p>
    <div class="machine-pick"><button class="primary" onclick="showMachineSelect('${esc(number)}')">미리 작업하기</button><button onclick="closeModal()">취소</button></div>`);
    return;
  }
  showMachineSelect(number);
};
window.showMachineSelect=number=>{
  const o=workOrders.find(x=>x['번호']===number);
  openModal(`<h3>몇 호기에서 작업하시겠습니까?</h3><p>${esc(number)}${o?' · '+esc(o['거래처'])+' '+esc(o['제품'])+' '+esc(o['규격'])+(o['세분화규격']?' · 세분화 규격: '+esc(o['세분화규격']):'')+(o['비고']?' · 비고: '+esc(o['비고']):''):''}</p>
  <div class="machine-pick">${['2','5','3'].map(m=>`<button class="primary" onclick="startWoProduction('${m}','${esc(number)}')">${m}호기</button>`).join('')}</div>
  <button onclick="closeModal()">취소</button>`);
};
window.startWoProduction=async(m,number)=>{
  closeModal(); state.page=m; state.machine=m; state.tab='prod'; await render();
  const o=workOrders.find(x=>x['번호']===number)||{};
  openProdForm(m,null,false,{작업지시번호:number,거래처:o['거래처'],품목:o['제품'],규격:o['규격'],세분화규격:o['세분화규격']||'',작업지시비고:o['비고']||''});
};
window.openWoPopup=async number=>{
  if(!workOrders.length) await loadWorkOrders();
  const o=workOrders.find(x=>x['번호']===number);
  if(!o){ alert('작업지시 '+number+'을(를) 찾지 못했습니다.'); return; }
  openModal(`<h3>${esc(o['번호'])}</h3>
  <table class="wo-detail"><tr><th>거래처</th><td>${esc(o['거래처'])}</td></tr>
  <tr><th>제품</th><td>${esc(o['제품'])}</td></tr><tr><th>규격</th><td>${esc(o['규격'])}</td></tr>
  ${o['세분화규격']?`<tr><th>세분화 규격</th><td>${esc(o['세분화규격'])}</td></tr>`:''}
  <tr><th>계획 수량</th><td>${numFmt(o['계획수량'])}M</td></tr><tr><th>생산 수량</th><td>${numFmt(o['생산수량'])}M</td></tr>
  <tr><th>납품일자</th><td>${o['납품일자']?esc(String(o['납품일자']).slice(0,10)):'ASAP'}</td></tr>
  <tr><th>상태</th><td>${woBadge(o)}</td></tr>${o['비고']?`<tr><th>비고</th><td>${esc(o['비고'])}</td></tr>`:''}</table>
  <button onclick="closeModal()">닫기</button>`);
};
function woSelectHtml(current, mode){
  // mode: prod=진행 중만, out=작업완료 먼저
  let opts=workOrders.filter(o=>mode==='out' ? o['상태']!=='출고완료' : !['작업완료','출고완료','보류'].includes(o['상태']));
  if(mode==='out') opts.sort((a,b)=>(b['상태']==='작업완료')-(a['상태']==='작업완료'));
  if(current && !opts.find(o=>o['번호']===current)){ const cur=workOrders.find(o=>o['번호']===current); if(cur) opts=[cur,...opts]; }
  return `<label>작업번호</label><select name="작업지시번호" id="wo-select"><option value="">선택 안 함</option>${opts.map(o=>`<option value="${esc(o['번호'])}" ${o['번호']===current?'selected':''}>${esc(o['번호'])} · ${esc(o['거래처'])} ${esc(o['제품'])} ${esc(o['규격'])} (${esc(woStatusLabel(o))})</option>`).join('')}</select>`;
}
// 입력 팝업 자재 재고 표시 (3,000M 미만 재고 부족)
function stockLine(cat,spec){
  if(!spec) return '';
  const x=invItems.find(i=>i.category===cat&&i.spec===spec) || invItems.find(i=>i.spec===spec);
  if(!x) return `<span class="stock-none">재고 목록에 없는 규격입니다.</span>`;
  const low=x.stock<3000;
  return `<span class="${low?'stock-low':''}">현재고 ${numFmt(x.stock)}M${low?' · 재고 부족':''}</span>`;
}
function refreshStockLines(form){
  [['알루미늄','알루미늄규격'],['유리섬유','유리섬유규격'],['필름','필름규격'],['필름','필름1규격'],['필름','필름2규격'],['알루미늄','알루미늄2규격']].forEach(([cat,name])=>{
    const el=form.querySelector('#stock-'+name), input=form.querySelector(`[name="${name}"]`);
    if(el&&input) el.innerHTML=stockLine(cat,input.value.trim());
  });
}

// ---- 라지성적서 ----
let rajiData=null, rajiDraft=null, rajiStep=1, rajiMonth='', rajiSaved=true, rajiSelectedKey='';
function rajiDraftStore(){ try{ return JSON.parse(localStorage.getItem('sjtech-raji-drafts')||'{}'); }catch{ return {}; } }
function hasRajiContent(d){ return !!d&&(((d.lotRanges||[]).some(v=>String(v||'').trim()))||((d.defects||[]).some(x=>x&&(x.내용||x.수량)))||['al','gc','weight'].some(k=>((d.measures||{})[k]||[]).some(v=>String(v??'').trim()!==''))); }
function persistRajiDraft(){ try{ if(!rajiDraft) return; const key=rajiSelectedKey||('draft:'+(rajiDraft.작업지시번호||rajiDraft.규격||'new')); const all=rajiDraftStore(); const entry={draft:rajiDraft,step:rajiStep,saved:rajiSaved,selectedKey:rajiSelectedKey}; all[key]=entry; if(rajiDraft.작업지시번호) all['open:'+rajiDraft.작업지시번호]=entry; if(rajiDraft.id) all['rec:'+rajiDraft.id]=entry; if(rajiDraft.규격) all['spec:'+rajiDraft.규격+'|'+(rajiDraft.출고일||'')]=entry; localStorage.setItem('sjtech-raji-drafts',JSON.stringify(all)); localStorage.setItem('sjtech-raji-draft',JSON.stringify(entry)); }catch{} }
function storedRajiDraft(key,wo,spec,date){ const all=rajiDraftStore(); const keys=[key,wo?'open:'+wo:'',spec?'spec:'+spec+'|'+(date||''):''].filter(Boolean); for(const k of keys){ const x=all[k]; if(x&&x.draft&&!x.saved&&hasRajiContent(x.draft)) return x; } return Object.values(all).find(x=>x&&x.draft&&!x.saved&&hasRajiContent(x.draft)&&((wo&&x.draft.작업지시번호===wo)||(spec&&x.draft.규격===spec&&(!date||x.draft.출고일===date))))||null; }
function restoreRajiDraft(){ try{ const x=JSON.parse(localStorage.getItem('sjtech-raji-draft')||'null'); if(x&&x.draft&&(x.saved||hasRajiContent(x.draft))){ rajiDraft=x.draft; rajiStep=x.step||1; rajiSaved=!!x.saved; rajiSelectedKey=x.selectedKey||''; return true; } }catch{} return false; }
window.addEventListener('beforeunload',persistRajiDraft);
function expandLots(ranges){
  const lots=[];
  (ranges||[]).forEach(rg=>{
    const m=String(rg).trim().match(/^(.*?)([A-Za-z]?)(\d+)\s*~\s*(?:([A-Za-z]?)(\d+))?$/);
    if(!m){ if(String(rg).trim()) lots.push(String(rg).trim()); return; }
    const [,pre,letter,start,,end]=m;
    if(end===undefined){ lots.push(String(rg).trim()); return; }
    const a=Number(start), b=Number(end), w=start.length;
    for(let i=a;i<=b;i++) lots.push(pre+letter+String(i).padStart(w,'0'));
  });
  return lots;
}
function rajiTodayGroups(){
  const groups=new Map();
  (rajiData.today||[]).forEach(r=>{
    const spec=(r['품목']+' '+r['규격']).trim();
    const key=r['작업지시번호']?'wo:'+r['작업지시번호']:'spec:'+spec;
    if(!groups.has(key)) groups.set(key,{key,품목:r['품목'],규격:r['규격'],spec,작업지시번호:r['작업지시번호']||'',생산량:0,hasQty:false,emptyQty:false,count:0});
    const g=groups.get(key), qty=Number(String(r['생산량']??'').replace(/,/g,''))||0;
    g.count++; g.생산량+=qty; if(r['생산량']!==''&&r['생산량']!=null) g.hasQty=true; else g.emptyQty=true;
  });
  return [...groups.values()];
}
function rajiOpenOrders(){
  const rank={'작업완료':0,'작업중':1,'대기':2,'보류':3};
  return (rajiData.orders||[]).filter(o=>o['상태']!=='출고완료')
    .sort((a,b)=>String(a['납품일자']||'9999-99-99').localeCompare(String(b['납품일자']||'9999-99-99'))||String(a['번호']||'').localeCompare(String(b['번호']||'')));
}
function rajiRecordView(r){
  // 작성된 성적서의 생산량·상태는 저장 당시 값이 아니라 작업지시 현재 값으로 보여준다.
  const o=r&&r['작업지시번호']?(rajiData.orders||[]).find(x=>x['번호']===r['작업지시번호']):null;
  if(!o) return r;
  return {...r, 생산량:o['생산수량']??r['생산량'], 상태:o['상태']==='출고완료'?'출고완료':o['상태']==='작업완료'?'생산완료':'생산중'};
}
function rajiItems(){
  // 최근 출고 건: 출고 대기(작업완료·출고 전) 맨 위 + 성적서 기록/라지 출고 + 오늘 생산중
  const items=[], seen=new Set();
  const openWo=new Set(rajiOpenOrders().map(o=>o['번호']));
  (rajiData.records||[]).map(rajiRecordView).forEach(r=>{
    if(r['작업지시번호']&&openWo.has(r['작업지시번호'])&&r['상태']!=='출고완료') return;
    items.push({key:'rec:'+r.id, 날짜:r['출고일'], 규격:r['규격'], 생산량:r['생산량'], 상태:r['상태']||'출고완료', 체크:r['체크리스트작성'], 성적:r['성적서작성'], 작업지시번호:r['작업지시번호'], record:r});
    if(r['작업지시번호']) seen.add(r['작업지시번호']);
  });
  (rajiData.shipments||[]).forEach(s=>{
    const spec=(s['품목']+' '+s['규격']).trim();
    if(items.some(i=>i.날짜===String(s['날짜']).slice(0,10)&&i.규격===spec)) return;
    items.push({key:'ship:'+s._sheetRow, 날짜:String(s['날짜']).slice(0,10), 규격:spec, 생산량:s['수량'], 상태:'출고완료', 체크:false, 성적:false, 작업지시번호:s['작업지시번호'], record:null});
  });

  const waiting=items.filter(i=>i.대기), rest=items.filter(i=>!i.대기).sort((a,b)=>String(b.날짜).localeCompare(String(a.날짜)));
  return [...waiting,...rest];
}
async function rajiPage(){
  rajiData=await api('/api/raji?ts='+Date.now());
  if(!rajiDraft) restoreRajiDraft();
  if(rajiDraft){ const rec=(rajiData.records||[]).find(x=>(rajiDraft.id&&x.id===rajiDraft.id)||(rajiDraft.작업지시번호&&x['작업지시번호']===rajiDraft.작업지시번호)); if(rajiSaved&&rec&&hasRajiContent(rec)&&(!rajiDraft.id||rajiDraft.id===rec.id)){ rajiDraft=JSON.parse(JSON.stringify(rajiRecordView(rec))); rajiSaved=true; rajiSelectedKey='rec:'+rec.id; } }
  if(!rajiDraft){
    const open=rajiOpenOrders()[0], first=rajiItems()[0];
    if(open){
      const rec=(rajiData.records||[]).find(x=>x['작업지시번호']===open['번호']);
      rajiDraft=rec?JSON.parse(JSON.stringify(rajiRecordView(rec))):{...newRajiDraft(),규격:(open['제품']+' '+open['규격']).trim(),작업지시번호:open['번호']||'',생산량:open['생산수량']||'',상태:open['상태']==='작업완료'?'생산완료':'생산중'};
      rajiSelectedKey='open:'+open['번호']; rajiSaved=!!rec;
    } else {
      rajiDraft=first?draftFromItem(first):newRajiDraft(); rajiSelectedKey=first?first.key:'';
      rajiSaved=!!(first&&first.record);
    }
  }
  return `<div class="card raji-panel">
    <div class="raji-head"><h2>라지성적서</h2><span class="raji-head-btns">
    <span class="dash-sub" id="raji-save-state">${rajiSaved?'저장됨':'미저장'}</span>
    <button class="primary" onclick="saveRaji()">저장</button> <button onclick="printRaji()">⎙ 인쇄 / PDF</button></span></div>
    <div class="raji-top"><div><div class="raji-sec"><span class="raji-dot"></span>출고 전 작업지시</div>
    <div class="raji-box">${rajiOpenOrders().length?rajiOpenOrders().map((o,i)=>`<button class="raji-row ${rajiSelectedKey==='open:'+o['번호']?'selected':''}" onclick="selectRajiOrder(${i})"><span class="raji-spec">${esc(o['제품'])} ${esc(String(o['규격']).replace('*','×'))}</span><span>${esc(o['번호']||'')}</span><span>납품일자 ${esc(String(o['납품일자']||'').slice(0,10)||'ASAP')}</span><span class="raji-qty">${numFmt(o['생산수량']||0)}/${numFmt(o['계획수량']||0)}M</span><span class="badge ${o['상태']==='작업완료'?'st-done':o['상태']==='작업중'?'st-working':o['상태']==='보류'?'st-hold':''}">${esc(woStatusLabel(o))}</span></button>`).join(''):'<div class="dash-sub" style="padding:12px 16px">출고 전 라지 작업지시가 없습니다.</div>'}</div>
    </div><div><div class="raji-sec-row"><span class="raji-sec"><span class="raji-dot"></span>최근 출고 건</span>
      <span class="raji-month-wrap"><label>출고월</label><input type="month" id="raji-month" value="${rajiMonth}" onchange="rajiMonth=this.value;render()"> ${rajiMonth?'<button onclick="rajiMonth=\'\';render()">월 지우기</button>':''}
      <button onclick="newRaji()">+ 새 건</button></span></div>
    <div class="raji-list" id="raji-list">${rajiListHtml()}</div></div></div>
    <div class="raji-sec"><span class="raji-dot"></span>작성된 성적서 <span class="raji-note">최근 한 달 · 출고월로 검색</span></div>
    <div class="raji-list" id="raji-saved-list">${rajiSavedListHtml()}</div>
  </div>
  <div class="tabs"><i class="seg-ind"></i><button class="${rajiStep===1?'active':''}" onclick="rajiTabPick(this,1)">체크리스트</button>
  <button class="${rajiStep===2?'active':''}" onclick="rajiTabPick(this,2)">검사성적서</button></div>
  <div id="raji-editor">${rajiStep===1?rajiStep1Html():rajiStep2Html()}</div>`;
}
function rajiListHtml(){
  let items=rajiItems();
  if(rajiMonth) items=items.filter(i=>String(i.날짜).slice(0,7)===rajiMonth);
  else items=[...items.filter(i=>i.대기),...items.filter(i=>!i.대기).slice(0,3)];
  if(!items.length) return '<div class="dash-sub">출고 건이 없습니다.</div>';
  const stCls={'생산중':'st-ing','생산완료':'st-ing','출고완료':'st-done'};
  return items.map(i=>`<button class="raji-row raji-ship ${i.key===rajiSelectedKey?'selected':''}" onclick="selectRajiItem('${esc(i.key)}')">
    <span class="raji-date">${esc(String(i.날짜).slice(0,10))}</span><span class="raji-spec">${esc(String(i.규격).replace('*','×'))}</span><span class="raji-qty">${i.생산량?numFmt(i.생산량)+'M':''}</span>
    <span class="badge ${stCls[i.상태]||'st-shipped'}">${esc(i.상태)}</span>
    <span class="raji-checks"><span class="raji-check-label">체크리스트</span><span class="badge ${i.체크?'st-done':'st-ing'}">${i.체크?'작성됨':'미작성'}</span>
    <span class="raji-check-label">성적서</span><span class="badge ${i.성적?'st-done':'st-ing'}">${i.성적?'작성됨':'미작성'}</span></span></button>`).join('');
}
function rajiSavedListHtml(){
  let records=[...(rajiData.records||[])].map(rajiRecordView).sort((a,b)=>String(b['출고일']||'').localeCompare(String(a['출고일']||''))||String(b.id||'').localeCompare(String(a.id||'')));
  if(rajiMonth) records=records.filter(r=>String(r['출고일']).slice(0,7)===rajiMonth);
  else { const from=new Date(); from.setMonth(from.getMonth()-1); const fromStr=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul'}).format(from); records=records.filter(r=>String(r['출고일']).slice(0,10)>=fromStr); }
  if(!records.length) return '<div class="dash-sub">작성된 성적서가 없습니다.</div>';
  const stCls={'생산중':'st-ing','생산완료':'st-ing','출고완료':'st-done'};
  return records.map(r=>`<button class="raji-row raji-ship ${rajiSelectedKey==='rec:'+r.id?'selected':''}" onclick="selectRajiItem('rec:${esc(r.id)}')">
    <span class="raji-date">${esc(String(r['출고일']).slice(0,10))}</span><span class="raji-spec">${esc(String(r['규격']).replace('*','×'))}</span><span>${esc(r['작업지시번호']||'')}</span><span class="raji-qty">${r['생산량']?numFmt(r['생산량'])+'M':''}</span>
    <span class="badge ${stCls[r['상태']]||'st-shipped'}">${esc(r['상태']||'')}</span>
    <span class="raji-checks"><span class="raji-check-label">체크리스트</span><span class="badge ${r['체크리스트작성']?'st-done':'st-ing'}">${r['체크리스트작성']?'작성됨':'미작성'}</span>
    <span class="raji-check-label">검사성적서</span><span class="badge ${r['성적서작성']?'st-done':'st-ing'}">${r['성적서작성']?'작성됨':'미작성'}</span></span></button>`).join('');
}
function newRajiDraft(){ return {id:'', 출고일:today(), 규격:'612#ALGCPE 40*850', 작업지시번호:'', 상태:'생산완료', 생산량:'', lotRanges:[], defects:[], measures:{al:['','','','',''],gc:['','','','',''],weight:['','','','','']}}; }
function draftFromItem(i){
  if(i.record) return JSON.parse(JSON.stringify(rajiRecordView(i.record)));
  const d=newRajiDraft();
  d.출고일=String(i.날짜).slice(0,10)||today(); d.규격=i.규격; d.생산량=i.생산량||''; d.작업지시번호=i.작업지시번호||'';
  d.상태=i.상태==='생산중'?'생산중':(i.대기?'생산완료':'출고완료');
  return d;
}
window.selectRajiItem=key=>{ if(key===rajiSelectedKey&&rajiDraft&&!rajiSaved){ render(); return; } let i=rajiItems().find(x=>x.key===key);
  if(!i&&key.startsWith('rec:')){ const r=(rajiData.records||[]).find(x=>'rec:'+x.id===key); if(r) i={key,날짜:r['출고일'],규격:r['규격'],생산량:r['생산량'],상태:r['상태'],작업지시번호:r['작업지시번호'],record:r}; }
  if(!i) return; let stored=storedRajiDraft(key,i.작업지시번호,i.규격,String(i.날짜).slice(0,10)); if(i.record&&hasRajiContent(i.record)&&(!stored||!stored.draft.id||stored.draft.id===i.record.id)) stored=null; rajiSelectedKey=key; if(stored){ rajiDraft=stored.draft; rajiSaved=false; rajiStep=stored.step||1; } else { rajiDraft=draftFromItem(i); rajiSaved=!!i.record; rajiStep=1; } persistRajiDraft(); render(); };
window.selectRajiOrder=i=>{ const o=rajiOpenOrders()[i]; if(!o) return; if(rajiSelectedKey==='open:'+o['번호']&&rajiDraft&&!rajiSaved){ render(); return; } rajiSelectedKey='open:'+o['번호']; const d=newRajiDraft();
  d.규격=(o['제품']+' '+o['규격']).trim(); d.작업지시번호=o['번호']||''; d.생산량=o['생산수량']||''; d.상태=o['상태']==='작업완료'?'생산완료':'생산중';
  const rec=(rajiData.records||[]).find(x=>x['작업지시번호']===d.작업지시번호);
  let stored=storedRajiDraft(rajiSelectedKey,d.작업지시번호,d.규격,d.출고일); if(rec&&hasRajiContent(rec)&&(!stored||!stored.draft.id||stored.draft.id===rec.id)) stored=null;
  if(stored){ rajiDraft=stored.draft; rajiSaved=false; rajiStep=stored.step||2; }
  else { rajiDraft=rec?JSON.parse(JSON.stringify(rajiRecordView(rec))):d; rajiSaved=!!rec; rajiStep=2; }
  persistRajiDraft(); render(); };
window.newRaji=()=>{ rajiSelectedKey=''; rajiDraft=newRajiDraft(); rajiSaved=false; rajiStep=1; persistRajiDraft(); render(); };
let rajiAutosaveTimer=null;
function rajiDirty(){ rajiSaved=false; persistRajiDraft(); const el=document.getElementById('raji-save-state'); if(el) el.textContent='작성 중…';
  clearTimeout(rajiAutosaveTimer);
  rajiAutosaveTimer=setTimeout(()=>{ const draft=rajiDraft; if(!draft) return;
    optimisticSave(()=>api('/api/raji',{method:'POST',body:JSON.stringify(draft),keepCache:true}),
      r=>{ draft.id=r.id; if(rajiDraft===draft){ rajiSaved=true; persistRajiDraft(); const e=document.getElementById('raji-save-state'); if(e) e.textContent='저장됨'; } invalidateApiCache('/api/raji'); },['/api/raji']);
  },700);
}
window.rajiField=(k,v)=>{ rajiDraft[k]=v; rajiDirty(); refreshRajiPreview(); };
window.rajiLotRange=(i,v)=>{ rajiDraft.lotRanges[i]=v; rajiDirty(); refreshRajiPreview(); };
window.addLotRange=async()=>{ rajiDraft.lotRanges=rajiDraft.lotRanges||[]; rajiDraft.lotRanges.push(''); rajiSaved=false; persistRajiDraft(); await render(); const inputs=document.querySelectorAll('.lot-range-row input'); const last=inputs[inputs.length-1]; if(last){ last.focus(); last.scrollIntoView({block:'center'}); } };
window.delLotRange=i=>{ rajiDraft.lotRanges.splice(i,1); rajiDirty(); render(); };
window.rajiDefectLot=(lot,k,v)=>{ rajiDraft.defects=rajiDraft.defects||[]; let x=rajiDraft.defects.find(y=>y.lot===lot);
  if(!x){ x={lot,내용:'',수량:''}; rajiDraft.defects.push(x); }
  x[k]=v; if(!x.내용&&!x.수량) rajiDraft.defects=rajiDraft.defects.filter(y=>y!==x);
  rajiDirty(); refreshRajiPreview(); };
window.rajiMeasure=(k,i,v)=>{ rajiDraft.measures[k][i]=v; rajiDirty(); refreshRajiPreview(); };
function refreshRajiPreview(){ const el=document.getElementById('raji-preview'); if(el) el.innerHTML=rajiStep===1?checklistPaper():gapjiPaper(); }
const RAJI_SPECS=['612#ALGCPE 40*850','612#ALGCPE 40*885','612#ALGCPE 40*1020','612#ALGCPE 40*1150','ALPE 100*500','ALPE 100*600','ALPE 100*700','ALPE 200*700','ALPE 200*870'];
window.focusNextRajiInput=el=>{
  const inputs=[...document.querySelectorAll('.raji-grid input.raji-inline')], i=inputs.indexOf(el), next=inputs[i+1];
  if(next){ next.focus(); next.select(); } else el.blur();
};
function rajiStep1Html(){
  const d=rajiDraft, lots=expandLots(d.lotRanges);
  const defectOf=lot=>(d.defects||[]).find(x=>x.lot===lot)||{};
  const specs=RAJI_SPECS.includes(d.규격)?RAJI_SPECS:[d.규격,...RAJI_SPECS];
  return `<div class="raji-grid"><div class="card raji-editor-card">
  <div class="raji-editor-title">${esc(String(d.규격).replace('*','×'))}</div>
  <div class="raji-two">
    <div><label>출고일</label><input type="date" value="${esc(d.출고일)}" onchange="rajiField('출고일',this.value)"></div>
    <div><label>규격</label><select onchange="rajiField('규격',this.value);render()">${specs.map(x=>`<option value="${esc(x)}" ${x===d.규격?'selected':''}>${esc(x)}</option>`).join('')}</select></div>
  </div>
  <div class="raji-sec">Lot 범위</div>
  ${(d.lotRanges||[]).map((rg,i)=>`<div class="lot-range-row"><input class="raji-inline" value="${esc(rg)}" placeholder="예: SJ261209-01~05" oninput="rajiLotRange(${i},this.value)" onchange="render()" onkeydown="if(event.key==='Enter'){event.preventDefault();render();setTimeout(()=>{const n=document.querySelector('.raji-grid input[data-raji-defect]');if(n){n.focus();n.select();}},0);}">
    <button class="lot-del" title="범위 삭제" onclick="delLotRange(${i})">×</button></div>`).join('')}
  <button class="lot-add" onclick="addLotRange()">+ 범위 추가</button>
  <div class="raji-sec">불량</div>
  <div class="defect-table">
    <div class="defect-head"><span>Lot No.</span><span>불량 내용</span><span>수량</span></div>
    <div class="defect-body">${lots.length?lots.map(lot=>{ const x=defectOf(lot); return `<div class="defect-line"><span class="defect-lot">${esc(lot)}</span>
      <input class="raji-inline" data-raji-defect="1" placeholder="—" value="${esc(x.내용||'')}" oninput="rajiDefectLot('${esc(lot)}','내용',this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();focusNextRajiInput(this);}">
      <input class="raji-inline" placeholder="—" value="${esc(x.수량||'')}" oninput="rajiDefectLot('${esc(lot)}','수량',this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();focusNextRajiInput(this);}"></div>`; }).join('')
      :'<div class="dash-sub" style="padding:10px">Lot 범위를 입력하면 Lot별로 불량을 적을 수 있습니다.</div>'}</div>
  </div>
  </div><div><div class="dash-sub" style="margin-bottom:6px">체크리스트 미리보기</div><div id="raji-preview" class="print-area">${checklistPaper()}</div></div></div>`;
}
function checklistPaper(){
  const d=rajiDraft, lots=expandLots(d.lotRanges);
  const defectOf=lot=>(d.defects||[]).find(x=>x.lot===lot)||{};
  const title=String(d.규격).replace('*','x');
  return `<div class="paper checklist-paper"><h3 class="paper-title">${esc(title)} CHECK LIST</h3>
  <div class="paper-date">출고일 : ${esc(d.출고일)}</div>
  <table class="paper-table"><colgroup><col style="width:9%"><col style="width:30%"><col style="width:43%"><col style="width:18%"></colgroup>
  <thead><tr><th>No.</th><th>Lot No.</th><th>불량 내용</th><th>수량</th></tr></thead>
  <tbody>${lots.length?lots.map((lot,i)=>{ const x=defectOf(lot); return `<tr><td>${i+1}</td><td>${esc(lot)}</td><td>${esc(x.내용||'')}</td><td>${esc(x.수량||'')}</td></tr>`; }).join(''):'<tr><td colspan="4">Lot 범위를 입력하세요.</td></tr>'}</tbody></table>
  <div class="paper-foot"><span></span><span>SJ테크</span></div></div>`;
}
function rajiWidth(){ const m=String(rajiDraft.규격).match(/\*(\d+)/); return m?Number(m[1]):850; }
function rajiIsAlpe(){ return /^ALPE/.test(String(rajiDraft.규격)); }
function rajiStep2Html(){
  const d=rajiDraft, alpe=rajiIsAlpe();
  const row=(label,key)=>`<label>${label}</label><div class="measure-row">${[0,1,2,3,4].map(i=>`<input class="raji-inline" placeholder="X${i+1}" value="${esc(d.measures[key][i]||'')}" oninput="rajiMeasure('${key}',${i},this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();focusNextRajiInput(this);}">`).join('')}</div>`;
  return `<div class="raji-grid"><div class="card">
  <p style="color:#667085">외관 판정은 양호로 고정됩니다. Lot번호는 체크리스트에서 연계됩니다. AL폭·GC폭·중량만 입력하세요.</p>
  ${row('AL폭','al')}${alpe?'':row('GC폭','gc')}${row('중량','weight')}
  </div><div><div class="dash-sub" style="margin-bottom:6px">검사성적서 미리보기</div><div id="raji-preview" class="print-area">${gapjiPaper()}</div></div></div>`;
}
/* 검사성적서(갑지): 원본 Google Sheets "라지 성적서" 탭(885-12/15, ALPE는 100*700 탭)의
   값·병합·열 너비(29/32x26/100)·행 높이(21)·배경색·글자 크기/굵기·테두리(점선/실선/굵은실선)를
   effectiveFormat 그대로 옮긴 28x28 격자. 셀 = [colspan,rowspan,내용,서식코드]
   서식코드 = 글자pt + B(굵게) + 가로정렬(l/c/r/n) + 세로정렬(t/m/b) + 배경(-/#ffffcc y/#ffff99 Y)
            + 글자색(-/빨강 r/파랑 u) + 테두리 상우하좌(-/점선 d/실선 s/굵은실선 M) + 글꼴(-/Arial a/돋움 d) */
var CERT_GRID_ALGCPE = [
  [[28,1,"","11nb------d"]],
  [[28,1,"검 사 성 적 서 (갑지)","20Bct-------"]],
  [[23,1,"","12lb-------"],[1,1,"작성일 :","12lb-------"],[1,1,"","12lb-------"],[3,1,"{date}","12lb-------"]],
  [[3,1,"승인항목","11Bcby-MssM-"],[13,1,"■ 외관      □ 기본성능      ■ 치수      □ ES     ■ MS","11Blb--M-ss-"],[3,1,"종합판정","11Bcby-Msss-"],[9,1,"{overall}","11Bcb--MMs--"]],
  [[3,1,"차 종","11Bcby-sssM-"],[3,1,"전 차종","11Bcb--s-s--"],[3,1,"공급자명","11Bcby-ssss-"],[4,1,"SJ테크","11Bcb--sss--"],[3,1,"EO NO","11Bcby-sss--"],[3,1,"-","10Bcb--sss--"],[1,3,"공\n급\n자","11Bcby--sMs-"],[2,1,"작 성","11Bcby-sss--"],[2,1,"검 토","11Bcby-sss--"],[2,1,"승 인","11Bcby-sss--"],[1,3,"수\n요\n자","11Bcby--sMs-"],[1,1,"확 인","11Bcby--Ms--"]],
  [[3,1,"품 번","11Bcby-sssM-"],[5,1,"{partNo}","10Bcb--s-s--"],[3,1,"품 명","11Bcby-ssss-"],[8,1,"{partName}","11Bcb--sss--"],[2,2,"{signWrite}","11cb--ssMs-"],[2,2,"{signReview}","11cb--ssMs-"],[2,2,"{signApprove}","11cb--ssMs-"],[1,2,"","11cb---MMs-"]],
  [[3,1,"검사목적","11Bcby-ssMM-"],[9,1,"납품용","11Bcb--ssM--"],[3,1,"Lot No","11Bcby-ssM--"],[4,1,"","10Bcb-rssM--"]],
  [[1,2,"순\n번","12Bcb----sM-"],[5,2,"검 사 항 목","12Bcm---sss-"],[6,2,"규 격","12Bcm---sss-"],[1,2,"관리\n 구분","11cm-r-sss-"],[5,1,"공 급 자","12Bcm---ss--"],[5,1,"수 요 자","12Bcm---ss--"],[4,1,"CAVITY수 : 1 EA","11lm---sss-"],[1,2,"판정","11cm---Mss-"]],
  [[1,1,"X1","12cm----s--"],[1,1,"X2","12cm----s--"],[1,1,"X3","12cm----s--"],[1,1,"X4","12cm----s--"],[1,1,"X5","12cm---ss--"],[1,1,"X1","12cm----s--"],[1,1,"X2","12cm----s--"],[1,1,"X3","12cm----s--"],[1,1,"X4","12cm----s--"],[1,1,"X5","12cm----s--"],[1,1,"X","11cm--ssssd"],[1,1,"R","12cmY-ssss-"],[1,1,"Cp","12BcmY-ssss-"],[1,1,"확인","12cm--ssss-"]],
  [[1,1,"1","9cm----dM-"],[5,1,"외관","9cm--ssds-"],[6,1,"찢어짐, 박리 등\n 유해한 결함이 없을 것","9cm--ssd--"],[1,1,"I","10cm----d--"],[1,1,"양호","10cm---dds-"],[1,1,"양호","10cm---ddd-"],[1,1,"양호","10cm---ddd-"],[1,1,"양호","10cm---ddd-"],[1,1,"양호","10cm---sdd-"],[1,1,"","10nm---dd--"],[1,1,"","10nm---ddd-"],[1,1,"","10nm---ddd-"],[1,1,"","10nm---ddd-"],[1,1,"","10nm---sdd-"],[1,1,"","10nm---dd--"],[1,1,"","10nm---ddd-"],[1,1,"","10nm---ddd-"],[1,1,"","10nm---sdd-"],[1,1,"","10cm---Md--"]],
  [[1,8,"2","9cm--d-dM-"],[3,8,"재질","9cm--ddds-"],[1,2,"AL","9cm--dddd-"],[1,1,"재질","9cm--d-dd-"],[6,1,"A1235","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[10,8,"해당 없음","10cm--ddd--"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"두께","9cm--d-dd-"],[6,1,"40㎛ ± 3","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,4,"GC","9cm--dddd-"],[1,1,"재질","9cm--d-dd-"],[6,1,"E-GLASS(612)","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"중량","9cm--d-dd-"],[6,1,"97g/㎡ ± 5","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"경사","9cm--d-dd-"],[6,1,"18 ± 1","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"위사","9cm--d-dd-"],[6,1,"18 ± 1","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,2,"PE","9cm--dddd-"],[1,2,"두께","9cm--d-dd-"],[6,1,"20㎛ ± 5%","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[6,1,"40㎛ ± 8%","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,2,"3","9cm--d-dM-"],[3,2,"치수","9cm--ddds-"],[1,1,"AL","9cm--dddd-"],[1,1,"폭","9cm--d-dd-"],[6,1,"{alSpec}","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"{alW0}","10cm--ddds-"],[1,1,"{alW1}","10cm--dddd-"],[1,1,"{alW2}","10cm--dddd-"],[1,1,"{alW3}","10cm--dddd-"],[1,1,"{alW4}","10cm--ddd--"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"GC","9cm--dddd-"],[1,1,"폭","9cm--d-dd-"],[6,1,"{gcSpec}","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"{gcW0}","10cm--ddds-"],[1,1,"{gcW1}","10cm--dddd-"],[1,1,"{gcW2}","10cm--dddd-"],[1,1,"{gcW3}","10cm--dddd-"],[1,1,"{gcW4}","10cm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"4","9cm--d-dM-"],[5,1,"중량","9cm--ddds-"],[6,1,"{wSpec}","9cm--ddds-"],[1,1,"↑","10cm--dsds-"],[1,1,"{weight0}","10cm--ddds-"],[1,1,"{weight1}","10cm--dddd-"],[1,1,"{weight2}","10cm--dddd-"],[1,1,"{weight3}","10cm--dddd-"],[1,1,"{weight4}","10cm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,3,"5","9cm--d-dM-"],[5,1,"","9cm--ddds-"],[6,1,"","9cm--ddds-"],[1,1,"","10cm--dsds-"],[1,1,"","10cm--ddds-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[5,1,"","9cm--ddds-"],[6,1,"","9cm--ddds-"],[1,1,"","10cm--dsds-"],[1,1,"","10cm--ddds-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[5,1,"","9cm--ddds-"],[6,1,"","9cm--ddds-"],[1,1,"","10cm--dsds-"],[1,1,"","10cm--ddds-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddds-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[2,1,"비 고 ","12lm----sM-"],[23,1,"{bigo}","12lb---ss-a"],[2,1,"수량","11Bcmy--sss-"],[1,1,"{qty}","12cm---Ms--"]],
  [[28,1,"※ 관리구분: 특별특성(C), SPC항목(S), 중요관리항목(I).","10lb--sM-M-"]],
  [[28,1,"※확인란은 공급자가 제출한 성적서를 수요자가 검증이 필요한 항목에 대해 확인후 결과를 기록하는 곳임.(실 측정치)`15","10lb---MMM-"]],
  [[5,1,"UF-PJ-00101(갑)-3","12lt-u-----"],[5,1,"","12nt-------"],[11,1,"Copyright ⓒ 2017 Hyundai / Kia","10cb-------"],[4,1,"","12nt-------"],[2,1,"PAGE :","12lt-------"],[1,1,"1/2","12rt-------"]],
];
var CERT_GRID_ALPE = [
  [[28,1,"","11nb------d"]],
  [[28,1,"검 사 성 적 서 (갑지)","20Bct-------"]],
  [[23,1,"","12lb-------"],[1,1,"작성일 :","12lb-------"],[1,1,"","12lb-------"],[3,1,"{date}","12lb-------"]],
  [[3,1,"승인항목","11Bcby-MssM-"],[13,1,"■ 외관      □ 기본성능      ■ 치수      □ ES     ■ MS","11Blb--M-ss-"],[3,1,"종합판정","11Bcby-Msss-"],[9,1,"{overall}","11Bcb--MMs--"]],
  [[3,1,"차 종","11Bcby-sssM-"],[3,1,"전 차종","11Bcb--s-s--"],[3,1,"공급자명","11Bcby-ssss-"],[4,1,"SJ테크","11Bcb--sss--"],[3,1,"EO NO","11Bcby-sss--"],[3,1,"-","10Bcb--sss--"],[1,3,"공\n급\n자","11Bcby--sMs-"],[2,1,"작 성","11Bcby-sss--"],[2,1,"검 토","11Bcby-sss--"],[2,1,"승 인","11Bcby-sss--"],[1,3,"수\n요\n자","11Bcby--sMs-"],[1,1,"확 인","11Bcby--Ms--"]],
  [[3,1,"품 번","11Bcby-sssM-"],[5,1,"{partNo}","10Bcb--s-s--"],[3,1,"품 명","11Bcby-ssss-"],[8,1,"{partName}","11Bcb--sss--"],[2,2,"{signWrite}","11cb--ssMs-"],[2,2,"{signReview}","11cb--ssMs-"],[2,2,"{signApprove}","11cb--ssMs-"],[1,2,"","11cb---MMs-"]],
  [[3,1,"검사목적","11Bcby-ssMM-"],[9,1,"납품용","11Bcb--ssM--"],[3,1,"Lot No","11Bcby-ssM--"],[4,1,"","10Bcb-rssM--"]],
  [[1,2,"순\n번","12Bcm----sM-"],[5,2,"검 사 항 목","12Bcm---sss-"],[6,2,"규 격","12Bcm---sss-"],[1,2,"관리\n 구분","11cm-r-sss-"],[5,1,"공 급 자","12Bcm---ss--"],[5,1,"수 요 자","12Bcm---ss--"],[4,1,"CAVITY수 : 1 EA","11lm---sss-"],[1,2,"판정","11cm---Mss-"]],
  [[1,1,"X1","12cm----s--"],[1,1,"X2","12cm----s--"],[1,1,"X3","12cm----s--"],[1,1,"X4","12cm----s--"],[1,1,"X5","12cm---ss--"],[1,1,"X1","12cm----s--"],[1,1,"X2","12cm----s--"],[1,1,"X3","12cm----s--"],[1,1,"X4","12cm----s--"],[1,1,"X5","12cm----s--"],[1,1,"X","11cm--ssssd"],[1,1,"R","12cmY-ssss-"],[1,1,"Cp","12BcmY-ssss-"],[1,1,"확인","12cm--ssss-"]],
  [[1,1,"1","9cm--ssdM-"],[5,1,"외관","9cm--ssd--"],[6,1,"찢어짐, 박리 등\n 유해한 결함이 없을 것","9cm--ssd--"],[1,1,"I","10cm--ssd--"],[1,1,"양호","10cm--sdd--"],[1,1,"양호","10cm--sddd-"],[1,1,"양호","10cm--sddd-"],[1,1,"양호","10cm--sddd-"],[1,1,"양호","10cm--ssdd-"],[1,1,"","10nm--sdd--"],[1,1,"","10nm--sddd-"],[1,1,"","10nm--sddd-"],[1,1,"","10nm--sddd-"],[1,1,"","10nm--ssdd-"],[1,1,"","10nm--sdd--"],[1,1,"","10nm--sddd-"],[1,1,"","10nm--sddd-"],[1,1,"","10nm--ssdd-"],[1,1,"","10cm--sMd--"]],
  [[1,3,"2","9cm--dsdM-"],[3,3,"재질","9cm--ddd--"],[1,2,"AL","9cm--dddd-"],[1,1,"재질","9cm--dsdd-"],[6,1,"A1235","9cm--dsd--"],[1,1,"↑","10cm--dsd--"],[10,3,"해당 없음","10cm--dsd--"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"두께","9cm--dsdd-"],[6,1,"{alThickSpec}","9cm--dsd--"],[1,1,"↑","10cm--dsd--"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"PE","9cm--dddd-"],[1,1,"두께","9cm--dsdd-"],[6,1,"40㎛ ± 8%","9cm--dsd--"],[1,1,"↑","10cm--dsd--"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"3","9cm--dsdM-"],[5,1,"AL 폭","9cm--dsd--"],[6,1,"{alSpec}","9cm--dsd--"],[1,1,"↑","10cm--dsd--"],[1,1,"{alW0}","10cm--ddd--"],[1,1,"{alW1}","10cm--dddd-"],[1,1,"{alW2}","10cm--dddd-"],[1,1,"{alW3}","10cm--dddd-"],[1,1,"{alW4}","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"4","9cm--dsdM-"],[5,1,"중량","9cm--dsd--"],[6,1,"{wSpec}","9cm--dsd--"],[1,1,"↑","10cm--dsd--"],[1,1,"{weight0}","10cm--ddd--"],[1,1,"{weight1}","10cm--dddd-"],[1,1,"{weight2}","10cm--dddd-"],[1,1,"{weight3}","10cm--dddd-"],[1,1,"{weight4}","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--dsdM-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--dsd--"],[1,1,"","10cm--ddd--"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dddd-"],[1,1,"","10cm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10nm--ddd--"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dddd-"],[1,1,"","10nm--dsdd-"],[1,1,"","10cm--dMd--"]],
  [[1,1,"","9nm--ds-M-"],[5,1,"","9cm--dsd--"],[6,1,"","9cm--dsd--"],[1,1,"","10cm--ds---"],[1,1,"","10cm--dd---"],[1,1,"","10cm--dd-d-"],[1,1,"","10cm--dd-d-"],[1,1,"","10cm--dd-d-"],[1,1,"","10cm--ds-d-"],[1,1,"","10nm--dd---"],[1,1,"","10nm--dd-d-"],[1,1,"","10nm--dd-d-"],[1,1,"","10nm--dd-d-"],[1,1,"","10nm--ds-d-"],[1,1,"","10nm--dd---"],[1,1,"","10nm--dd-d-"],[1,1,"","10nm--dd-d-"],[1,1,"","10nm--ds-d-"],[1,1,"","10cm--dM---"]],
  [[2,1,"비 고  ","12lm--dssM-"],[23,1,"{bigo}","12lm--dss--"],[2,1,"수량","11Bcmy-dsss-"],[1,1,"{qty}","12cm--dMs--"]],
  [[28,1,"※ 관리구분: 특별특성(C), SPC항목(S), 중요관리항목(I).","10lb---M-M-"]],
  [[28,1,"※확인란은 공급자가 제출한 성적서를 수요자가 검증이 필요한 항목에 대해 확인후 결과를 기록하는 곳임.(실 측정치)","10lb---MMM-"]],
  [[5,1,"UF-PJ-00101(갑)-3","12lt-u-----"],[5,1,"","12nt-------"],[11,1,"Copyright ⓒ 2017 Hyundai / Kia","10cb-------"],[4,1,"","12nt-------"],[2,1,"PAGE :","12lt-------"],[1,1,"1/2","12rt-------"]],
];
/* 결재칸 서명 이미지: 작성·검토·승인 (미리보기·인쇄 공통, 비율 유지) */
var SIGNATURES = { write:"/sign-write.png", review:"/sign-review.png", approve:"/sign-approve.png" };
function signHtml(role, label){
  var src = SIGNATURES[role];
  var inner = src
    ? '<img class="sign-img" src="'+esc(src)+'" alt="'+label+' 서명">'
    : '<span class="sign-empty">서명</span>';
  return '<span class="sign-slot'+(src?" has-img":"")+'" title="'+label+' 서명 칸">'+inner+'</span>';
}
/* 서식코드 -> 인라인 스타일 (테두리·배경·글자색·정렬·굵기·글꼴은 원본 셀 서식 그대로) */
function certCellStyle(code){
  var m = code.match(/^(\d+)(B?)([lcrn])([tmb])([-yY])([-ru])([-dsM]{4})([-ad])$/);
  if(!m) return {cls:"", style:""};
  var sides = ["top","right","bottom","left"], style = "";
  style += "font-weight:"+(m[2] ? "700" : "400")+";";
  style += "text-align:"+({l:"left",c:"center",r:"right",n:"left"})[m[3]]+";";
  style += "vertical-align:"+({t:"top",m:"middle",b:"bottom"})[m[4]]+";";
  if(m[5]==="y") style += "background:#ffffcc;";
  if(m[5]==="Y") style += "background:#ffff99;";
  if(m[6]==="r") style += "color:#ff0000;";
  if(m[6]==="u") style += "color:#0000ff;";
  for(var k=0;k<4;k++){
    var b = m[7][k];
    style += "border-"+sides[k]+":"+(b==="-" ? "0" : b==="d" ? "1px dotted #000" : b==="s" ? "1px solid #000" : "2px solid #000")+";";
  }
  if(m[8]==="a") style += 'font-family:Arial,"Malgun Gothic",sans-serif;';
  if(m[8]==="d") style += 'font-family:"돋움",Dotum,monospace;';
  return {cls:"f"+m[1], style:style};
}
function gapjiPaper(){
  const d=rajiDraft, w=rajiWidth(), alpe=rajiIsAlpe();
  const thick=Number(String(d.규격).match(/(\d+)\*/)?.[1]||100);
  const dateStr=(()=>{ const p=String(d.출고일).split('-'); return p.length===3?`${p[0]}년 ${Number(p[1])}월 ${Number(p[2])}일`:d.출고일; })();
  const defs={alW:{spec:w+'mm ± 5',min:w-5,max:w+5},gcW:{spec:(w-5)+'mm ± 5',min:w-10,max:w},
    weight:alpe?(thick>=200?{spec:'580g/㎡ ± 5%',min:551,max:609}:{spec:'300g/㎡ ± 5%',min:285,max:315}):{spec:'250g/㎡ ± 5%',min:237.5,max:262.5}};
  const src={alW:d.measures.al,gcW:d.measures.gc,weight:d.measures.weight};
  let anyFail=false,allPass=true; const ng={};
  const vals={date:esc(dateStr),partNo:esc(alpe?`(${thick}+40) ALPE`:'-'),partName:esc((alpe?'ALPE':'ALGCPE')+'('+w+')'),
    bigo:esc((d.lotRanges||[]).join(', ')),qty:'',alSpec:esc(defs.alW.spec),gcSpec:esc(defs.gcW.spec),wSpec:esc(defs.weight.spec),
    alThickSpec:esc(thick+'㎛ ± 3'),signWrite:signHtml('write','작성'),signReview:signHtml('review','검토'),signApprove:signHtml('approve','승인')};
  ['alW','gcW','weight'].forEach(key=>{ if(alpe&&key==='gcW')return;
    (src[key]||[]).forEach((v,i)=>{ vals[key+i]=esc(v||'');
      if(String(v||'').trim()===''){allPass=false;}
      else if(isNaN(parseFloat(v))||parseFloat(v)<defs[key].min||parseFloat(v)>defs[key].max){anyFail=true;ng[key+i]=true;} }); });
  vals.overall=anyFail?'□ 승인 <span class="overall-fail">■ 기각</span> □ 기타 ( )':(allPass?'■ 승인 □ 기각 □ 기타 ( )':'□ 승인 □ 기각 □ 기타 ( )');
  const gridData=alpe?CERT_GRID_ALPE:CERT_GRID_ALGCPE;
  let colgroup='<colgroup><col style="width:3.018%">';
  for(let c=0;c<26;c++) colgroup+='<col style="width:3.33%">';
  colgroup+='<col style="width:10.406%"></colgroup>';
  const rows=gridData.map(row=>'<tr>'+row.map(cell=>{
    const cs=cell[0],rs=cell[1],text=cell[2],st=certCellStyle(cell[3]);
    let cls=st.cls; const token=text.match(/^\{(\w+)\}$/);
    const html=token?(vals[token[1]]||''):esc(text);
    if(token&&ng[token[1]]) cls+=' ng';
    if(token&&token[1].indexOf('sign')===0) cls+=' sign-cell';
    if(text.indexOf('검 사 성 적 서')===0) cls+=' cert-title';
    if(cell[3].slice(-5,-1)==='----') cls+=' nb-ov';
    return '<td'+(cs>1?' colspan="'+cs+'"':'')+(rs>1?' rowspan="'+rs+'"':'')+' class="'+cls+'" style="'+st.style+'">'+html+'</td>';
  }).join('')+'</tr>').join('');
  return '<div class="paper cert-paper"><div class="cert-sheet"><table class="cert-form">'+colgroup+'<tbody>'+rows+'</tbody></table></div></div>';
}
window.saveRaji=()=>{
  rajiSaved=true; persistRajiDraft(); const el=document.getElementById('raji-save-state'); if(el) el.textContent='저장됨';
  optimisticSave(()=>api('/api/raji',{method:'POST',body:JSON.stringify(rajiDraft),keepCache:true}),
    r=>{ rajiDraft.id=r.id; persistRajiDraft(); invalidateApiCache('/api/raji'); },['/api/raji']);
};
window.printRaji=()=>{ document.body.classList.add('printing'); const st=document.createElement('style'); st.textContent=rajiStep===1?'@page{size:A4 portrait;margin:0}':'@page{size:A4 landscape;margin:0}'; document.head.appendChild(st); if(rajiStep===1) document.body.classList.add('printing-checklist'); const done=()=>{document.body.classList.remove('printing','printing-checklist'); st.remove();}; window.addEventListener('afterprint',done,{once:true}); window.print(); setTimeout(done,30000); };

init();

window.downloadMoveExcel=async type=>{
  const label=type==='in'?'입고':'출고';
  const q=(document.getElementById('search')||{}).value||'';
  const d=await api(`/api/movements?type=${type}&limit=2000${state.month?'&month='+state.month:''}${q.trim()?'&q='+encodeURIComponent(q.trim()):''}`);
  const rows=d.rows||[];
  if(!rows.length){ alert(label+' 데이터가 없습니다.'); return; }
  const cols=type==='out'?['작업지시번호','날짜','거래처','품목','규격','수량','비고']:['날짜','거래처','품목','규격','수량','비고'];
  const head=cols.map(c=>c==='작업지시번호'?'작업번호':c==='수량'?'수량(M)':c);
  const csv='\ufeff'+[head.join(','),...rows.map(r=>cols.map(c=>'"'+String(r[c]??'').replace(/"/g,'""')+'"').join(','))].join('\n');
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
  a.download=label+(state.month?'_'+state.month:'')+'.csv'; a.click(); URL.revokeObjectURL(a.href);
};
window.downloadExcel=async()=>{ const d=await api('/api/export'); const names={prod2:'2호기',work2:'2호기데이터',prod5:'5호기',work5:'5호기데이터',prod3:'3호기',work3:'3호기데이터',moveIn:'입고',moveOut:'출고',workorders:'작업지시',inspections:'설비점검',recipes:'레시피',raji:'성적서'};
  let out='\ufeff'; for(const [k,rows] of Object.entries(d.data)){ if(!rows.length) continue; const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))].filter(x=>!x.startsWith('_'));
    out+='['+(names[k]||k)+']\n'+[keys.join(','),...rows.map(r=>keys.map(x=>'"'+String(r[x]??'').replace(/"/g,'""')+'"').join(','))].join('\n')+'\n\n'; }
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([out],{type:'text/csv'})); a.download='ERP전체.csv'; a.click(); };
window.openRecipeForm=(row,item)=>{ const r=row?recipes.find(x=>x._sheetRow===row)||{}:{품목:item||''}; const f=(n,l)=>`<label>${l}</label><input name="${n}" value="${esc(r[n]||'')}">`;
  openModal(`<h3>레시피 ${row?'수정':'추가'}</h3><form onsubmit="return submitRecipe(event,${row||0})">${f('품목','품목')}${f('제품규격','제품규격')}${f('알루미늄거래처','알루미늄 거래처')}${f('알루미늄규격','알루미늄 규격')}${f('유리섬유거래처','유리섬유 거래처')}${f('유리섬유규격','유리섬유 규격')}${f('필름거래처','필름 거래처')}${f('필름규격','필름 규격')}<div class="modal-btns"><button type="button" onclick="closeModal()">취소</button><button class="primary">저장</button></div></form>`); };
window.submitRecipe=(e,row)=>{ e.preventDefault(); const b=formData(e.target); closeModal();
  if(row){ const r=recipes.find(x=>x._sheetRow===row); if(r) Object.assign(r,b); }
  else recipes.unshift({...b,_sheetRow:2});
  render();
  optimisticSave(()=>api(row?'/api/recipes/'+row:'/api/recipes',{method:row?'PUT':'POST',body:JSON.stringify(b),keepCache:true}),
    async()=>{ const rec=await api('/api/recipes'); recipes=rec.rows||[]; render(); },['/api/recipes']); return false; };
window.editRecipe=row=>openRecipeForm(row);
window.deleteRecipe=row=>{ if(!confirm('레시피를 삭제할까요?')) return; recipes=recipes.filter(x=>x._sheetRow!==row); render();
  optimisticSave(()=>api('/api/recipes/'+row,{method:'DELETE',keepCache:true}),
    async()=>{ const rec=await api('/api/recipes'); recipes=rec.rows||[]; render(); },['/api/recipes']); };
window.addRecipe=item=>openRecipeForm(0,item);

window.segPick=(btn,f)=>{ const seg=btn.parentElement, ind=seg.querySelector('.seg-ind'); ind.style.left=btn.offsetLeft+'px'; ind.style.width=btn.offsetWidth+'px'; seg.querySelectorAll('button').forEach(b=>b.classList.remove('active')); btn.classList.add('active'); state.woFilter=f; setTimeout(render,300); };

window.rajiTabPick=(btn,s)=>{ const t=btn.parentElement, ind=t.querySelector('.seg-ind'); if(ind){ind.style.left=btn.offsetLeft+'px';ind.style.width=btn.offsetWidth+'px';} t.querySelectorAll('button').forEach(b=>b.classList.remove('active')); btn.classList.add('active'); rajiStep=s; persistRajiDraft(); setTimeout(render,300); };

window.segSlide=btn=>{const c=btn.parentElement,i=c.querySelector('.seg-ind');if(i){i.style.left=btn.offsetLeft+'px';i.style.width=btn.offsetWidth+'px';}c.querySelectorAll('button').forEach(b=>b.classList.remove('active'));btn.classList.add('active');};
window.masterPick=(btn,p)=>{segSlide(btn);setTimeout(()=>go(p),300);};

let dragChip=null; window.chipDragStart=e=>{dragChip=e.currentTarget;}; window.chipDrop=e=>{e.preventDefault();const t=e.currentTarget;if(!dragChip||dragChip===t||dragChip.dataset.listKey!==t.dataset.listKey)return;const key=t.dataset.listKey,arr=[...(lists[key]||[])],from=arr.indexOf(dragChip.dataset.listValue),to=arr.indexOf(t.dataset.listValue);arr.splice(from,1);arr.splice(to,0,dragChip.dataset.listValue);lists[key]=arr;patchCache('/api/lists',v=>{v.lists=lists;});render();optimisticSave(()=>api('/api/lists',{method:'PUT',body:JSON.stringify({category:key,values:arr}),keepCache:true}),null,['/api/lists']);};

window.readOrder=input=>{const file=input.files[0];if(!file)return;const img=new Image();img.onload=async()=>{const s=Math.min(1,1600/Math.max(img.width,img.height)),c=document.createElement('canvas');c.width=Math.round(img.width*s);c.height=Math.round(img.height*s);c.getContext('2d').drawImage(img,0,0,c.width,c.height);openModal('<h3>발주서 읽는 중…</h3>');try{const r=await api('/api/invoice-ocr',{method:'POST',body:JSON.stringify({kind:'order',image:c.toDataURL('image/jpeg',0.85)})});const d=r.data||{},rows=d.rows||[];window._orderRows=rows;openModal(`<h3>발주서 확인</h3><label>거래처</label><input id="ord-customer" value="${esc(d['거래처']||'')}">${rows.map((x,i)=>`<div style="display:flex;gap:6px;margin:6px 0"><input id="ord-prod-${i}" value="${esc(x['제품']||'')}" style="flex:1;min-width:90px"><input id="ord-spec-${i}" value="${esc(x['규격']||'')}" style="width:90px"><input id="ord-qty-${i}" type="number" value="${esc(x['계획수량']||'')}" style="width:90px"><input id="ord-due-${i}" type="date" value="${esc(x['납품일자']||'')}"></div>`).join('')||'<p>읽은 항목이 없습니다.</p>'}<button class="primary" onclick="saveOrder()">작업지시 등록</button> <button onclick="closeModal()">취소</button>`);}catch(e){openModal(`<h3>발주서 읽기 실패</h3><p>${esc(e.message)}</p><button onclick="closeModal()">닫기</button>`);}};img.src=URL.createObjectURL(file);};
window.saveOrder=async()=>{const customer=document.querySelector('#ord-customer').value.trim();for(let i=0;i<(window._orderRows||[]).length;i++){await api('/api/workorders',{method:'POST',body:JSON.stringify({'거래처':customer,'제품':document.querySelector('#ord-prod-'+i).value.trim(),'규격':document.querySelector('#ord-spec-'+i).value.trim(),'계획수량':document.querySelector('#ord-qty-'+i).value,'납품일자':document.querySelector('#ord-due-'+i).value,'상태':'대기'})});}closeModal();invalidateApiCache('/api/workorders');render();};
