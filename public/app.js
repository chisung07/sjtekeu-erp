/* SJ테크 ERP - 프론트엔드. 저장·로그인은 서버(/api, /auth/google)가 실제로 처리한다.
   Lot No. 생산 Lot 자동기입 없음. 생산량은 팝업이 아니라 목록에서 기록마다 따로 입력·저장한다. */
const $=s=>document.querySelector(s);
let me=null, lists={}, recipes=[], state={page:'dashboard', machine:'2', tab:'prod'};
const M={ '2':{name:'2호기', work:['알루미늄','유리섬유','리와인더']}, '5':{name:'5호기', work:['알루미늄','유리섬유','리와인더','프레스','히터온도','보조온도']}, '3':{name:'3호기', work:['알루미늄','리와인더','리와인더스피드','온도1','온도2']} };
const apiCache=new Map(); const API_TTL=30000;
async function api(p, opt){
  const method=(opt&&opt.method)||'GET';
  if(method==='GET'&&p!=='/api/me'){ const hit=apiCache.get(p); if(hit&&Date.now()-hit.t<API_TTL) return hit.v; }
  const r=await fetch(p, {headers:{'Content-Type':'application/json'}, ...opt});
  const j=await r.json().catch(()=>({ok:false,error:'서버 응답을 읽지 못했습니다.'}));
  if(r.status===401 && p!=='/api/me'){ location.href='/auth/google'; throw new Error('로그인 화면으로 이동합니다.'); }
  if(!r.ok) throw new Error(j.error||('HTTP '+r.status));
  if(method==='GET'&&p!=='/api/me') apiCache.set(p,{t:Date.now(),v:j}); else apiCache.clear(); // 저장 후에는 새로 읽음
  return j;
}
function esc(s){ return String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function today(){ return new Date().toISOString().slice(0,10); }
if(localStorage.getItem('dark')==='1') document.body.classList.add('dark');
window.toggleDark=()=>{ const on=document.body.classList.toggle('dark'); localStorage.setItem('dark',on?'1':'0'); render(); };
function dl(name, arr, label, val=''){ return `<label>${label}</label><input list="dl-${name}" name="${name}" value="${esc(val)}" placeholder="선택 또는 입력"><datalist id="dl-${name}">${arr.map(v=>`<option value="${esc(v)}">`).join('')}</datalist>`; }
let curRows={}, curList={rows:[], rowHtml:null};
function searchBox(ph){ return `<span class="search"><input id="search" placeholder="${ph}" oninput="onSearch(this.value)" aria-label="검색"><span id="search-count" style="color:#667085;font-size:14px"></span></span>`; }
window.onSearch=q=>{
  q=String(q||'').trim().toLowerCase();
  const rows=q?curList.rows.filter(r=>Object.values(r).join(' ').toLowerCase().includes(q)):curList.rows;
  curList.filtered=rows;
  const tb=document.getElementById('tbody'); if(tb) tb.innerHTML=rows.slice(0,100).map(curList.rowHtml).join('')||'<tr><td>검색 결과가 없습니다.</td></tr>';
  const c=document.getElementById('search-count'); if(c) c.textContent=q?rows.length+'건':'';
};
function noteCell(kind,m,r){ return `<span class="qty"><input value="${esc(r['비고'])}" id="note-${kind}-${r._sheetRow}" aria-label="비고" style="width:180px"><button onclick="saveNote('${kind}','${m}',${r._sheetRow})">저장</button></span>`; }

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
    api('/api/categories').catch(()=>null),
    api('/api/workorders').catch(()=>({rows:[]})),
    api('/api/inventory').catch(()=>({items:[]}))]);
  lists=l.lists||{}; if(l.warning) alert(l.warning);
  recipes=rec.rows||[]; if(cat) categories=cat; workOrders=wo.rows||[]; invItems=inv.items||[];
  render();
}
function menu(){
  const items=[['dashboard','▦','현황판'],['sec','작업계획'],['wo','▤','작업지시'],['sec','작업일보'],['2','⚙','2호기'],['5','⚙','5호기'],['3','⚙','3호기'],['sec','자재'],['in','↓','입고'],['out','↑','출고'],['inv','▤','재고'],['sec','관리'],['insp','⚒','설비점검'],['sec','출고성적서'],['raji','▦','라지성적서'],['sec','설정'],['master','≡','기준정보']];
  const low=invItems.filter(x=>x.stock<3000).length;
  return `<aside class="sidebar"><h1>SJ테크 ERP</h1><div class="side-sub">생산 · 입출고 · 재고</div>
  ${items.map(([k,icon,v])=>k==='sec'?`<div class="side-section">${icon}</div>`:`<button class="${state.page===k?'active':''}" onclick="go('${k}')"><span class="side-icon">${icon}</span>${v}${k==='inv'&&low?` <span class="side-badge">부족 ${low}</span>`:''}</button>`).join('')}
  <div class="side-user"><div>${esc(me.name||me.email)}</div><div class="side-email">${esc(me.email)}</div>
  <button onclick="toggleDark()">${document.body.classList.contains('dark')?'☀ 밝은 모드':'☾ 다크 모드'}</button>
  <a href="/auth/logout"><button>로그아웃</button></a></div></aside>`;
}
function go(p){ state.page=p; if(['2','5','3'].includes(p)){ state.machine=p; state.tab='prod'; } render(); }
window.go=go;
async function render(){
  const app=$('#app'); app.innerHTML=`<div class="layout">${menu()}<main class="main" id="main"><p>불러오는 중…</p></main></div>`;
  const main=$('#main');
  try{
    if(state.page==='dashboard'){ main.innerHTML=await dashboard(); }
    else if(['2','5','3'].includes(state.page)){ main.innerHTML=await machinePage(); }
    else if(state.page==='in'||state.page==='out'){ main.innerHTML=await movementsPage(state.page); }
    else if(state.page==='inv'){ main.innerHTML=await inventoryPage(); }
    else if(state.page==='insp'){ main.innerHTML=await inspectionPage(); }
    else if(state.page==='wo'){ main.innerHTML=await workOrderPage(); }
    else if(state.page==='raji'){ main.innerHTML=await rajiPage(); }
    else if(state.page==='master'){ main.innerHTML=masterPage(); }
  }catch(e){ main.innerHTML=`<div class="warn">불러오지 못했습니다: ${esc(e.message)}</div>`; }
}
async function dashboard(){
  const base = state.baseDate || today();
  const month = base.slice(0,7);
  const [p2,p5,p3,inv,mi,mo,insp]=await Promise.all([
    api('/api/production?machine=2&limit=100'),api('/api/production?machine=5&limit=100'),api('/api/production?machine=3&limit=100'),
    api('/api/inventory'),api('/api/movements?type=in'),api('/api/movements?type=out'),api('/api/inspection').then(d=>({rows:d.rows||[]})).catch(()=>({rows:[]}))]);
  invItems=inv.items; const neg=inv.items.filter(x=>x.stock<3000);
  const num=v=>Number(String(v??'').replace(/,/g,''))||0;
  const fmt=v=>num(v).toLocaleString('ko-KR');
  const machines=[['2','2호기',p2.rows],['3','3호기',p3.rows],['5','5호기',p5.rows]];
  const card=([m,name,rows])=>{
    const todayRows=rows.filter(r=>(r['날짜']||'').slice(0,10)===base);
    const last=rows[0]?rows[0]['날짜'].slice(0,10):'—';
    return `<div class="dash-card"><div class="dash-row"><span class="dash-label">${name}</span><span class="dash-sub">마지막 기록 ${esc(last)}</span></div>
      ${todayRows.length?`<table class="dash-table"><tr><th>거래처</th><th>제품명</th><th>규격</th><th>생산량</th></tr>
      ${todayRows.map(r=>`<tr><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td><td>${r['생산량']?fmt(r['생산량'])+'M':'미입력'}</td></tr>`).join('')}</table>`
      :'<div class="dash-sub" style="margin:14px 0">오늘 작업 기록이 없습니다.</div>'}
      <a href="#" onclick="go('${m}');return false;" class="dash-link">${name} 작업일보 →</a></div>`;
  };
  const moveCard=(label,rows,page)=>{
    const todayRows=rows.filter(r=>(r['날짜']||'').slice(0,10)===base);
    const monthQty=rows.filter(r=>(r['날짜']||'').slice(0,7)===month).reduce((a,r)=>a+num(r['수량']),0);
    return `<div class="dash-card"><div class="dash-row"><span class="dash-label">${label==='입고'?'↓':'↑'} 오늘 ${label}</span><span class="dash-sub">이번 달 ${fmt(monthQty)}M</span></div>
      ${todayRows.length?todayRows.map(r=>`<div class="dash-line">${esc(r['거래처'])} · ${esc(r['품목'])} ${esc(r['규격'])} · ${fmt(r['수량'])}M</div>`).join(''):`<div class="dash-sub" style="margin:14px 0">${label} 기록이 없습니다.</div>`}
      <a href="#" onclick="go('${page}');return false;" class="dash-link">${label} 등록·조회 →</a></div>`;
  };
  return `<div class="dash-head"><h2>현황판</h2><label class="dash-date">기준일 <input type="date" value="${base}" onchange="state.baseDate=this.value;render()"></label></div>
  ${neg.length?`<div class="warn">⚠ 재고 부족 ${neg.length}건 (3,000M 미만)&nbsp;&nbsp;<a href="#" onclick="go('inv');return false;">재고에서 확인 →</a></div>`:''}
  <h3 class="dash-sec">오늘 생산 현황</h3>
  <div class="dash-grid3">${machines.map(card).join('')}</div>
  <div class="dash-grid2">${moveCard('입고',mi.rows,'in')}${moveCard('출고',mo.rows,'out')}</div>
  <div class="dash-card" style="margin-top:16px"><div class="dash-row"><h3 class="dash-sec" style="margin:0">최근 설비점검</h3><a href="#" onclick="go('insp');return false;" class="dash-link" style="margin:0">전체 보기 →</a></div>
  ${insp.rows.length?insp.rows.slice(0,5).map(r=>`<div class="dash-line">${esc(r['날짜'].slice(0,10))}&nbsp;&nbsp;<b>${esc(r['설비'])}</b>&nbsp;&nbsp;${esc(r['점검항목'])}&nbsp;&nbsp;<span class="badge">${esc(r['상태'])}</span>${r['비고']?' · '+esc(r['비고']):''}</div>`).join(''):'<div class="dash-sub" style="margin-top:12px">설비점검 기록이 없습니다.</div>'}
  </div>`;
}
window.state=state;
async function machinePage(){
  const m=state.machine, name=M[m].name;
  if(state.tab==='work') return workPage(m);
  const d=await api(`/api/production?machine=${m}`);
  const cols = m==='3' ? ['날짜','거래처','품목','규격','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름1거래처','필름1Lot','필름2거래처','필름2Lot','알루미늄2거래처','알루미늄2Lot'] : ['날짜','거래처','품목','규격','알루미늄거래처','알루미늄Lot','유리섬유거래처','유리섬유Lot','필름거래처','필름Lot'];
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}"><td>${r['작업지시번호']?`<button class="wo-link" onclick="openWoPopup('${esc(r['작업지시번호'])}')">${esc(r['작업지시번호'])}</button>`:''}</td>${cols.map(c=>{ const spec=c.endsWith('Lot')?r[c.replace(/Lot$/,'규격')]:''; return `<td>${esc(r[c])}${spec?`<div class="cell-sub">${esc(spec)}</div>`:''}</td>`; }).join('')}<td><span class="qty"><input type="number" min="0" value="${esc(r['생산량'])}" id="qty-${r._sheetRow}" aria-label="생산량"><button onclick="saveQty('${m}',${r._sheetRow})">저장</button></span></td><td>${noteCell('prod',m,r)}</td><td><span class="row-btns"><button onclick="openProdForm('${m}',${r._sheetRow})">수정</button><button onclick="copyProd('${m}',${r._sheetRow})">복사</button><button class="danger" onclick="deleteRow('/api/production/${m}/${r._sheetRow}')">삭제</button></span></td></tr>`};
  return `<h2>${name}</h2><div class="toolbar"><div class="tabs"><button class="active">작업일보</button><button onclick="setTab('work')">작업데이터</button></div><button class="primary" onclick="openProdForm('${m}')">+ ${name} 입력</button>${searchBox('검색: 거래처, 품목, 규격, Lot, 날짜 등')}</div>
  <div class="card table-wrap"><table><thead><tr><th>작업지시번호</th>${cols.map(c=>`<th>${c}</th>`).join('')}<th>생산량 (즉석 입력)</th><th>비고 (즉석 입력)</th><th>관리</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')}</tbody></table>
  <p>최근 100건만 표시합니다. 검색하면 전체 기록에서 찾습니다.</p></div>`;
}
window.setTab=t=>{ state.tab=t; render(); };
async function workPage(m){
  const name=M[m].name, d=await api(`/api/workdata?machine=${m}`);
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}"><td>${esc(r['날짜'])}</td><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td>${M[m].work.map(f=>`<td>${esc(r[f])}</td>`).join('')}<td>${noteCell('work',m,r)}</td><td><span class="row-btns"><button onclick="openWorkForm('${m}',null,${r._sheetRow})">수정</button><button class="danger" onclick="deleteRow('/api/workdata/${m}/${r._sheetRow}')">삭제</button></span></td></tr>`};
  return `<h2>${name}</h2><div class="toolbar"><div class="tabs"><button onclick="setTab('prod')">작업일보</button><button class="active">작업데이터</button></div><button class="primary" onclick="openWorkForm('${m}')">+ ${name} 작업데이터 입력</button>${searchBox('검색: 거래처, 품목, 규격, 날짜 등')}</div>
  <div class="card table-wrap"><table><thead><tr><th>날짜</th><th>거래처</th><th>품목</th><th>규격</th>${M[m].work.map(f=>`<th>${f}</th>`).join('')}<th>비고 (즉석 입력)</th><th>수정</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')}</tbody></table></div>`;
}
async function movementsPage(type){
  const d=await api(`/api/movements?type=${type}`);
  const label=type==='in'?'입고':'출고';
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}">${type==='out'?`<td>${r['작업지시번호']?`<button class="wo-link" onclick="openWoPopup('${esc(r['작업지시번호'])}')">${esc(r['작업지시번호'])}</button>`:''}</td>`:''}<td>${esc(r['날짜'])}</td><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td><td>${esc(r['수량'])}</td><td>${esc(r['비고'])}</td><td><span class="row-btns"><button onclick="openMoveForm('${type}',${r._sheetRow})">수정</button><button onclick="copyMove('${type}',${r._sheetRow})">복사</button><button class="danger" onclick="deleteRow('/api/movements/${type}/${r._sheetRow}')">삭제</button></span></td></tr>`};
  return `<h2>${label}</h2><div class="toolbar"><button class="primary" onclick="openMoveForm('${type}')">+ ${label} 입력</button>${searchBox('검색: 거래처, 품목, 규격, 날짜 등')}</div>
  <div class="card table-wrap"><table><thead><tr>${type==='out'?'<th>작업지시번호</th>':''}<th>날짜</th><th>거래처</th><th>품목</th><th>규격</th><th>수량(M)</th><th>비고</th><th>수정</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')}</tbody></table></div>`;
}
async function inventoryPage(){
  const d=await api('/api/inventory'); invItems=d.items;
  const fmt=v=>{ const n=Number(String(v??'').replace(/,/g,'')); return v===''||v==null||!Number.isFinite(n)?'0':n.toLocaleString('ko-KR'); };
  curRows={}; d.items.forEach(x=>curRows[x.category+'|'+x.spec]=x);
  curList={rows:d.items, rowHtml:x=>`<tr class="${x.stock<3000?'neg-row':''}"><td>${esc(x.category)}</td><td><b>${esc(x.spec)}</b></td><td class="num">${fmt(x.inQty)}</td><td class="num">${fmt(x.outQty)}</td><td class="num">${fmt(x.baseQty)}</td><td class="num">${fmt(x.adjustQty)}</td><td class="num">${fmt(x.bomQty)}</td><td class="num ${x.stock<3000?'neg':''}"><b>${fmt(x.stock)}M</b>${x.stock<3000?' <span class="badge st-hold">재고 부족</span>':''}</td><td><button onclick="openAdjust('${esc(x.category)}','${esc(x.spec).replace(/'/g,"\\'")}')">조정</button></td></tr>`};
  const filter=state.invFilter||'전체';
  const shown=filter==='전체'?d.items:d.items.filter(x=>x.category===filter);
  return `<div class="dash-head"><h2>재고 ${d.lowCount?`<span class="neg-badge">재고 부족 ${d.lowCount}건</span>`:''}</h2></div>
  <p style="color:#667085">현재고 = 시트 재고 - 생산에 쓴 자재 차감(BOM)입니다. 생산량을 저장하면 자재 규격 재고에서 자동으로 차감됩니다.</p>
  <div class="toolbar">${['전체','알루미늄','유리섬유','필름'].map(f=>`<button class="pill ${filter===f?'active':''}" onclick="setInvFilter('${f}')">${f}</button>`).join('')}
  <span class="search"><input id="search" placeholder="검색: 예) 612#1015, 40*850" oninput="onInvSearch(this.value)" aria-label="검색"><span id="search-count" style="color:#667085;font-size:14px"></span></span></div>
  <div class="card table-wrap"><table><thead><tr><th>구분</th><th>규격</th><th class="num">입고량</th><th class="num">출고량(사용)</th><th class="num">자재재고</th><th class="num">조정값</th><th class="num">BOM차감</th><th class="num">현재고</th><th>관리</th></tr></thead><tbody id="tbody">
  ${shown.map(curList.rowHtml).join('')}</tbody></table></div>`;
}
window.setInvFilter=f=>{ state.invFilter=f; render(); };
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
  openModal(`<h3>재고 조정</h3><p>${esc(category)} · <b>${esc(spec)}</b> · 현재고 ${esc(x.stock)}M</p>
  <form onsubmit="return submitAdjust(event,'${esc(category)}',${x._sheetRow})">
  <label>조정값 (시트 재고 탭 조정값)</label><input type="number" name="adjust" value="${esc(x.adjustQty)}">
  <p style="color:#667085">조정값을 바꾸면 시트 재고와 현재고가 함께 바뀝니다.</p>
  <button class="primary" type="submit">저장</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitAdjust=async(e,category,row)=>{ e.preventDefault(); const b=formData(e.target); try{ await api('/api/inventory/adjust',{method:'PATCH',body:JSON.stringify({category,row,adjust:b.adjust})}); closeModal(); render(); }catch(err){ alert(err.message); } return false; };
async function inspectionPage(){
  const d=await api('/api/inspection'); d.rows=d.rows||[];
  curRows={}; d.rows.forEach(r=>curRows[r._sheetRow]=r);
  curList={rows:d.rows, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}"><td>${esc(r['날짜'].slice(0,10))}</td><td>${esc(r['설비'])}</td><td>${esc(r['점검항목'])}</td><td><span class="badge">${esc(r['상태'])}</span></td><td>${esc(r['비고'])}</td><td><span class="row-btns"><button onclick="openInspForm(${r._sheetRow})">수정</button><button class="danger" onclick="deleteRow('/api/inspection/${r._sheetRow}')">삭제</button></span></td></tr>`};
  return `<h2>설비점검</h2><div class="toolbar"><button class="primary" onclick="openInspForm()">+ 설비점검 입력</button>${searchBox('검색: 설비, 점검항목, 상태, 날짜 등')}</div>
  <div class="card table-wrap"><table><thead><tr><th>날짜</th><th>설비</th><th>점검항목</th><th>상태</th><th>비고</th><th>수정</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')||'<tr><td>기록이 없습니다.</td></tr>'}</tbody></table></div>`;
}
window.openInspForm=row=>{
  const r=row?curRows[row]||{}:{}, edit=!!row;
  const statuses=['정상','점검','정비','수리','교체','점검필요'];
  openModal(`<h3>설비점검 ${edit?'수정':'입력'}</h3><form onsubmit="return submitInsp(event,${row||'null'})">
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('설비',['2호기','3호기','5호기'],'설비',r['설비'])}
  <label>점검항목</label><input name="점검항목" value="${esc(r['점검항목'])}" placeholder="예: 테프론 교체" required>
  <label>상태</label><select name="상태">${statuses.map(s=>`<option ${r['상태']===s?'selected':''}>${s}</option>`).join('')}</select>
  <label>비고</label><input name="비고" value="${esc(r['비고'])}">
  <button class="primary" type="submit">${edit?'수정 저장':'저장 (맨 위에 추가)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitInsp=async(e,row)=>{ e.preventDefault(); const b=formData(e.target); try{ if(row) await api(`/api/inspection/${row}`,{method:'PUT',body:JSON.stringify(b)}); else await api('/api/inspection',{method:'POST',body:JSON.stringify(b)}); closeModal(); render(); }catch(err){ alert(err.message); } return false; };
function masterPage(){
  const secs=[['거래처','거래처'],['품목','품목'],['제품 규격','제품규격'],['알루미늄 거래처','알루미늄거래처'],['유리섬유 거래처','유리섬유거래처'],['필름 거래처','필름거래처'],['필름2 거래처','필름2거래처'],['알루미늄 규격','알루미늄규격'],['유리섬유 규격','유리섬유규격'],['필름 규격','필름규격'],['필름2 규격','필름2규격']];
  const card=([title,key])=>{ const arr=lists[key]||[]; return `<div class="dash-card master-card"><div class="dash-label">${title} <span class="dash-sub">${arr.length}개</span></div>
    <div class="chips">${arr.map(v=>`<span class="chip">${esc(v)}<button class="chip-x" title="삭제" onclick="deleteListItem('${key}','${esc(v).replace(/'/g,"\\'")}')">×</button></span>`).join('')||'<span class="dash-sub">항목이 없습니다.</span>'}</div>
    <div class="master-add"><input id="add-${key}" placeholder="새 항목 입력" onkeydown="if(event.key==='Enter')addListItem('${key}')"><button onclick="addListItem('${key}')">추가</button></div></div>`; };
  const recipeRows=recipes.map(r=>`<tr><td>${esc(r['품목'])}</td><td>${esc(r['제품규격'])}</td><td>${esc(r['알루미늄규격'])}</td><td>${esc(r['유리섬유규격'])}</td><td>${esc(r['필름규격'])}</td></tr>`).join('');
  const catCard=(title,data)=>`<div class="dash-card master-card"><div class="dash-label">${title} <span class="dash-sub">${(data.categories||[]).length}개</span></div>
    <div class="chips">${(data.categories||[]).map(v=>`<span class="chip">${esc(v)}</span>`).join('')}</div>
    <p class="dash-sub">추가·삭제는 작업일보 시트의 ${title} 탭에서 하세요.</p></div>`;
  return `<h2>기준정보</h2><div class="master-grid" style="margin-bottom:16px">${catCard('입고구분',categories.in)}${catCard('출고구분',categories.out)}</div><p style="color:#667085">시트의 입력목록과 같은 목록입니다. 여기서 추가·삭제하면 입력 팝업에 바로 반영됩니다. 알루미늄2 거래처·규격은 알루미늄 목록을 함께 씁니다.</p>
  <div class="master-grid">${secs.map(card).join('')}</div>
  <h3 style="margin-top:28px">자재 레시피 (품목+제품규격 기준 자동 채우기)</h3>
  <p style="color:#667085">작업일보 입력에서 품목과 제품 규격을 고르면 아래 자재 규격이 자동으로 채워집니다. 레시피 추가·수정·삭제는 작업일보 시트의 레시피 탭에서 하세요.</p>
  <div class="card table-wrap"><table><thead><tr><th>품목</th><th>제품규격</th><th>알루미늄 규격</th><th>유리섬유 규격</th><th>필름 규격</th></tr></thead><tbody>${recipeRows||'<tr><td>레시피가 없습니다.</td></tr>'}</tbody></table></div>`;
}
async function reloadLists(){ try{ const l=await api('/api/lists'); lists=l.lists; }catch(e){} render(); }
window.addListItem=async key=>{
  const input=document.getElementById('add-'+key), value=input.value.trim();
  if(!value){ alert('새 항목을 입력하세요.'); return; }
  try{ await api('/api/lists',{method:'POST',body:JSON.stringify({category:key,value})}); await reloadLists(); }catch(err){ alert(err.message); }
};
window.deleteListItem=async (key,value)=>{
  if(!confirm(value+' 항목을 삭제할까요?')) return;
  try{ await api('/api/lists',{method:'DELETE',body:JSON.stringify({category:key,value})}); await reloadLists(); }catch(err){ alert(err.message); }
};
// ---- 폼 ----
function openModal(html){ $('#modal').innerHTML=`<div class="modal"><div class="box">${html}</div></div>`; }
function closeModal(){ $('#modal').innerHTML=''; }
window.closeModal=closeModal;
function formData(form){ const o={}; new FormData(form).forEach((v,k)=>o[k]=String(v).trim()); return o; }
window.openProdForm=(m,row,copy,preset)=>{
  const L=lists, film2 = m==='3', src=row?curRows[row]||{}:{}, r=copy?{...src,'날짜':today()}:(preset?{...preset}:src), edit=!!row&&!copy;
  const filmName = film2?'필름1':'필름';
  openModal(`<h3>${M[m].name} 작업일보 ${edit?'수정':'입력'}</h3><form id="f" onsubmit="return submitProd(event,'${m}',${edit?row:'null'})">
  ${woSelectHtml(r['작업지시번호'],'prod')}
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', L['거래처']||[], '거래처', r['거래처'])}${dl('품목', L['품목']||[], '품목', r['품목'])}${dl('규격', L['제품규격']||[], '제품 규격', r['규격'])}
  ${dl('알루미늄거래처', L['알루미늄거래처']||[], '알루미늄 거래처', r['알루미늄거래처'])}${dl('알루미늄규격', L['알루미늄규격']||[], '알루미늄 규격', r['알루미늄규격'])}<div class="stock-line" id="stock-알루미늄규격"></div><label>알루미늄 Lot</label><input name="알루미늄Lot" value="${esc(r['알루미늄Lot'])}">
  ${dl('유리섬유거래처', L['유리섬유거래처']||[], '유리섬유 거래처', r['유리섬유거래처'])}${dl('유리섬유규격', L['유리섬유규격']||[], '유리섬유 규격', r['유리섬유규격'])}<div class="stock-line" id="stock-유리섬유규격"></div><label>유리섬유 Lot</label><input name="유리섬유Lot" value="${esc(r['유리섬유Lot'])}">
  ${dl(filmName+'거래처', L['필름거래처']||[], filmName+' 거래처', r[filmName+'거래처'])}${dl(filmName+'규격', L['필름규격']||[], filmName+' 규격', r[filmName+'규격'])}<div class="stock-line" id="stock-${filmName}규격"></div><label>${filmName} Lot</label><input name="${filmName}Lot" value="${esc(r[filmName+'Lot'])}">
  ${film2?`${dl('필름2거래처', L['필름2거래처']||[], '필름2 거래처', r['필름2거래처'])}${dl('필름2규격', L['필름2규격']||[], '필름2 규격', r['필름2규격'])}<div class="stock-line" id="stock-필름2규격"></div><label>필름2 Lot</label><input name="필름2Lot" value="${esc(r['필름2Lot'])}">${dl('알루미늄2거래처', L['알루미늄거래처']||[], '알루미늄2 거래처', r['알루미늄2거래처'])}${dl('알루미늄2규격', L['알루미늄규격']||[], '알루미늄2 규격', r['알루미늄2규격'])}<div class="stock-line" id="stock-알루미늄2규격"></div><label>알루미늄2 Lot</label><input name="알루미늄2Lot" value="${esc(r['알루미늄2Lot'])}">`:''}
  <p style="color:#667085">생산량과 비고는 이 팝업에서 입력하지 않습니다. 목록에서 즉석으로 입력하세요.</p>
  <button class="primary" type="submit">${edit?'수정 저장':'저장 (맨 위에 추가)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
  const form=document.querySelector('#modal form');
  const applyRecipe=()=>{
    const item=form.querySelector('[name="품목"]').value.trim(), spec=form.querySelector('[name="규격"]').value.trim();
    const rec=recipes.find(r=>r['품목']===item && r['제품규격']===spec);
    if(!rec) return;
    const set=(name,val)=>{ const el=form.querySelector(`[name="${name}"]`); if(el && val) el.value=val; };
    set('알루미늄규격', rec['알루미늄규격']); set('유리섬유규격', rec['유리섬유규격']);
    set('필름규격', rec['필름규격']); set('필름1규격', rec['필름규격']);
    refreshStockLines(form);
  };
  form.querySelector('[name="품목"]').addEventListener('change', applyRecipe);
  form.querySelector('[name="규격"]').addEventListener('change', applyRecipe);
  const woSel=form.querySelector('#wo-select');
  if(woSel) woSel.addEventListener('change',()=>{
    const o=workOrders.find(x=>x['번호']===woSel.value); if(!o) return;
    form.querySelector('[name="거래처"]').value=o['거래처'];
    form.querySelector('[name="품목"]').value=o['제품'];
    form.querySelector('[name="규격"]').value=o['규격'];
    applyRecipe(); refreshStockLines(form);
  });
  form.querySelectorAll('input').forEach(el=>el.addEventListener('change',()=>refreshStockLines(form)));
  if(r['품목']&&r['규격']) applyRecipe();
  refreshStockLines(form);
};
window.submitProd=async(e,m,row)=>{ e.preventDefault(); const b={machine:m, ...formData(e.target)};
  const rec=recipes.find(r=>r['품목']===b['품목'] && r['제품규격']===b['규격']);
  if(rec && !row){
    const film=b['필름규격']||b['필름1규격']||'';
    const diff=[['알루미늄',rec['알루미늄규격'],b['알루미늄규격']],['유리섬유',rec['유리섬유규격'],b['유리섬유규격']],['필름',rec['필름규격'],film]]
      .filter(([,a,c])=>a && a!==c).map(([n,a,c])=>`${n}: 평소 ${a} → 입력 ${c||'(빈칸)'}`);
    if(diff.length && !confirm('평소와 다른 규격입니다.\n'+diff.join('\n')+'\n\n이대로 저장할까요?')) return false;
  } try{ if(row) await api(`/api/production/${m}/${row}`,{method:'PUT', body:JSON.stringify(b)}); else await api('/api/production',{method:'POST', body:JSON.stringify(b)}); closeModal(); await loadWorkOrders(); render(); }catch(err){ alert(err.message); } return false; };
window.saveQty=async(m,row)=>{ const v=document.getElementById('qty-'+row).value; try{ const r=await api(`/api/production/${m}/${row}/qty`,{method:'PATCH', body:JSON.stringify({qty:v})}); await loadWorkOrders(); alert(r.bom&&r.bom.length?'생산량을 저장하고 자재 재고에서 차감했습니다: '+r.bom.map(x=>x.category+' '+x.spec+' '+x.qty+'M').join(', '):'생산량을 저장했습니다. (자재 규격이 없어 차감 없음)'); }catch(err){ alert(err.message); } };
window.saveNote=async(kind,m,row)=>{ const v=document.getElementById('note-'+kind+'-'+row).value; const path=kind==='prod'?`/api/production/${m}/${row}/note`:`/api/workdata/${m}/${row}/note`; try{ await api(path,{method:'PATCH', body:JSON.stringify({note:v})}); alert('비고를 저장했습니다.'); }catch(err){ alert(err.message); } };
window.openWorkForm=(m, pre, row)=>{
  const r=row?curRows[row]||{}:(pre||{}), edit=!!row;
  openModal(`<h3>${M[m].name} 작업데이터 ${edit?'수정':'입력'}</h3><form onsubmit="return submitWork(event,'${m}',${row||'null'})">
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', lists['거래처']||[], '거래처', r['거래처'])}${dl('품목', lists['품목']||[], '품목', r['품목'])}${dl('규격', lists['제품규격']||[], '제품 규격', r['규격'])}
  ${M[m].work.map(f=>`<label>${f}</label><input name="${f}" value="${esc(r[f])}">`).join('')}
  <p style="color:#667085">비고는 목록에서 즉석으로 입력하세요.</p>
  <button class="primary" type="submit">${edit?'수정 저장':'저장 (맨 위에 추가)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitWork=async(e,m,row)=>{ e.preventDefault(); const b={machine:m, ...formData(e.target)}; try{ if(row) await api(`/api/workdata/${m}/${row}`,{method:'PUT', body:JSON.stringify(b)}); else await api('/api/workdata',{method:'POST', body:JSON.stringify(b)}); closeModal(); render(); }catch(err){ alert(err.message); } return false; };
window.openMoveForm=(t,row,copy)=>{
  const label=t==='in'?'입고':'출고', src=row?curRows[row]||{}:{}, r=copy?{...src,'날짜':today()}:src, edit=!!row&&!copy;
  const cat=categories[t]||{categories:[],specs:{}};
  const itemOpts=cat.categories.length?cat.categories:(lists['품목']||[]);
  const specOpts=(cat.specs&&cat.specs[r['품목']])||lists['제품규격']||[];
  openModal(`<h3>${label} ${edit?'수정':'입력'}</h3><form id="move-form" onsubmit="return submitMove(event,'${t}',${edit?row:'null'})">
  ${t==='out'?woSelectHtml(r['작업지시번호'],'out'):''}
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', lists['거래처']||[], '거래처', r['거래처'])}${dl('품목', itemOpts, '품목', r['품목'])}${dl('규격', specOpts, '규격', r['규격'])}
  <label>수량(M)</label><input type="number" name="수량" value="${esc(r['수량'])}" required><label>비고</label><input name="비고" value="${esc(r['비고'])}">
  <button class="primary" type="submit">${edit?'수정 저장':'저장'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
  const form=document.querySelector('#move-form');
  const itemInput=form.querySelector('[name="품목"]');
  itemInput.addEventListener('change',()=>{
    const specs=(cat.specs&&cat.specs[itemInput.value.trim()])||[];
    const dlEl=document.getElementById('dl-규격');
    if(dlEl) dlEl.innerHTML=specs.map(v=>`<option value="${esc(v)}">`).join('');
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
window.submitMove=async(e,t,row)=>{ e.preventDefault(); const b={type:t, ...formData(e.target)}; try{ if(row) await api(`/api/movements/${t}/${row}`,{method:'PUT',body:JSON.stringify(b)}); else await api('/api/movements',{method:'POST',body:JSON.stringify(b)}); closeModal(); await loadWorkOrders(); render(); }catch(err){ alert(err.message); } return false; };
window.copyProd=(m,row)=>openProdForm(m,row,true);
window.copyMove=(t,row)=>openMoveForm(t,row,true);
window.deleteRow=async path=>{
  if(!confirm('이 기록을 삭제할까요? 시트에서도 지워집니다.')) return;
  try{ await api(path,{method:'DELETE'}); render(); }catch(err){ alert(err.message); }
};

// ---- 작업지시 ----
let workOrders=[], categories={in:{categories:[],specs:{}},out:{categories:[],specs:{}}}, invItems=[];
const numFmt=v=>{ const n=Number(String(v??'').replace(/,/g,'')); return Number.isFinite(n)?n.toLocaleString('ko-KR'):'0'; };
async function loadWorkOrders(){ try{ workOrders=(await api('/api/workorders')).rows||[]; }catch(e){ workOrders=[]; } return workOrders; }
function woBadge(s){ const cls={'작업완료':'st-done','출고완료':'st-shipped','작업중':'st-ing','보류':'st-hold'}[s]||''; return `<span class="badge ${cls}">${esc(s||'대기')}</span>`; }
async function workOrderPage(){
  await loadWorkOrders();
  const filter=state.woFilter||'전체';
  const rows=filter==='전체'?workOrders:workOrders.filter(o=>o['상태']===filter);
  curList={rows, rowHtml:o=>`<tr class="wo-row" onclick="openMachineSelect('${esc(o['번호'])}')"><td><b>${esc(o['번호'])}</b></td><td>${esc(o['거래처'])}</td><td>${esc(o['제품'])}</td><td>${esc(o['규격'])}</td><td class="num">${numFmt(o['계획수량'])}</td><td class="num">${numFmt(o['생산수량'])}</td><td>${o['납품일자']?esc(String(o['납품일자']).slice(0,10)):'<b>ASAP</b>'}</td><td>${woBadge(o['상태'])}</td></tr>`};
  return `<h2>작업지시</h2>
  <div class="toolbar"><button class="primary" onclick="openWoForm()">+ 작업지시 입력</button>
  ${['전체','대기','작업중','작업완료','출고완료','보류'].map(f=>`<button class="pill ${filter===f?'active':''}" onclick="state.woFilter='${f}';render()">${f}</button>`).join('')}
  ${searchBox('검색: 번호, 거래처, 제품, 규격 등')}</div>
  <p style="color:#667085">작업지시를 누르면 호기를 골라 생산 입력을 시작합니다.</p>
  <div class="card table-wrap"><table><thead><tr><th>번호</th><th>거래처</th><th>제품</th><th>규격</th><th class="num">계획 수량</th><th class="num">생산 수량</th><th>납품일자</th><th>상태</th></tr></thead>
  <tbody id="tbody">${rows.map(curList.rowHtml).join('')||'<tr><td>작업지시가 없습니다.</td></tr>'}</tbody></table></div>`;
}
window.openWoForm=()=>{
  openModal(`<h3>작업지시 입력</h3><form onsubmit="return submitWo(event)">
  ${dl('거래처',lists['거래처']||[],'거래처')}${dl('제품',lists['품목']||[],'제품')}${dl('규격',lists['제품규격']||[],'규격')}
  <label>계획 수량(M)</label><input type="number" name="계획수량" min="0">
  <label>납품일자 (비우면 ASAP)</label><input type="date" name="납품일자">
  <label>상태</label><select name="상태"><option>대기</option><option>보류</option></select>
  <label>비고</label><input name="비고">
  <button class="primary" type="submit">저장 (번호 자동 부여)</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitWo=async e=>{ e.preventDefault(); const b=formData(e.target);
  if(!b['거래처']||!b['제품']||!b['규격']){ alert('거래처·제품·규격을 입력하세요.'); return false; }
  try{ const r=await api('/api/workorders',{method:'POST',body:JSON.stringify(b)}); closeModal(); alert('작업지시 '+r['번호']+' 발행됐습니다.'); render(); }catch(err){ alert(err.message); } return false; };
window.openMachineSelect=number=>{
  const o=workOrders.find(x=>x['번호']===number);
  if(o && ['작업완료','출고완료','보류'].includes(o['상태'])){ alert(o['번호']+'은(는) '+o['상태']+' 상태라 새로 작업할 수 없습니다.'); return; }
  openModal(`<h3>몇 호기에서 작업하시겠습니까?</h3><p>${esc(number)}${o?' · '+esc(o['거래처'])+' '+esc(o['제품'])+' '+esc(o['규격']):''}</p>
  <div class="machine-pick">${['2','5','3'].map(m=>`<button class="primary" onclick="startWoProduction('${m}','${esc(number)}')">${m}호기</button>`).join('')}</div>
  <button onclick="closeModal()">취소</button>`);
};
window.startWoProduction=async(m,number)=>{
  closeModal(); state.page=m; state.machine=m; state.tab='prod'; await render();
  const o=workOrders.find(x=>x['번호']===number)||{};
  openProdForm(m,null,false,{작업지시번호:number,거래처:o['거래처'],품목:o['제품'],규격:o['규격']});
};
window.openWoPopup=async number=>{
  if(!workOrders.length) await loadWorkOrders();
  const o=workOrders.find(x=>x['번호']===number);
  if(!o){ alert('작업지시 '+number+'을(를) 찾지 못했습니다.'); return; }
  openModal(`<h3>${esc(o['번호'])}</h3>
  <table class="wo-detail"><tr><th>거래처</th><td>${esc(o['거래처'])}</td></tr>
  <tr><th>제품</th><td>${esc(o['제품'])}</td></tr><tr><th>규격</th><td>${esc(o['규격'])}</td></tr>
  <tr><th>계획 수량</th><td>${numFmt(o['계획수량'])}M</td></tr><tr><th>생산 수량</th><td>${numFmt(o['생산수량'])}M</td></tr>
  <tr><th>납품일자</th><td>${o['납품일자']?esc(String(o['납품일자']).slice(0,10)):'ASAP'}</td></tr>
  <tr><th>상태</th><td>${woBadge(o['상태'])}</td></tr>${o['비고']?`<tr><th>비고</th><td>${esc(o['비고'])}</td></tr>`:''}</table>
  <button onclick="closeModal()">닫기</button>`);
};
function woSelectHtml(current, mode){
  // mode: prod=진행 중만, out=작업완료 먼저
  let opts=workOrders.filter(o=>mode==='out' ? o['상태']!=='출고완료' : !['작업완료','출고완료','보류'].includes(o['상태']));
  if(mode==='out') opts.sort((a,b)=>(b['상태']==='작업완료')-(a['상태']==='작업완료'));
  if(current && !opts.find(o=>o['번호']===current)){ const cur=workOrders.find(o=>o['번호']===current); if(cur) opts=[cur,...opts]; }
  return `<label>작업지시</label><select name="작업지시번호" id="wo-select"><option value="">선택 안 함</option>${opts.map(o=>`<option value="${esc(o['번호'])}" ${o['번호']===current?'selected':''}>${esc(o['번호'])} · ${esc(o['거래처'])} ${esc(o['제품'])} ${esc(o['규격'])} (${esc(o['상태'])})</option>`).join('')}</select>`;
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
let rajiData=null, rajiDraft=null, rajiStep=1, rajiMonth='', rajiSaved=true;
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
function rajiItems(){
  // 최근 출고 건: 출고 대기(작업완료·출고 전) 맨 위 + 성적서 기록/라지 출고 + 오늘 생산중
  const items=[], seen=new Set();
  (rajiData.orders||[]).filter(o=>o['상태']==='작업완료').forEach(o=>{
    items.push({key:'wo:'+o['번호'], 날짜:o['등록일']||today(), 규격:(o['제품']+' '+o['규격']).trim(), 생산량:o['생산수량']||o['계획수량'], 상태:'생산완료', 대기:true, 작업지시번호:o['번호'], record:null});
    seen.add(o['번호']);
  });
  (rajiData.records||[]).forEach(r=>{
    items.push({key:'rec:'+r.id, 날짜:r['출고일'], 규격:r['규격'], 생산량:r['생산량'], 상태:r['상태']||'출고완료', 체크:r['체크리스트작성'], 성적:r['성적서작성'], 작업지시번호:r['작업지시번호'], record:r});
    if(r['작업지시번호']) seen.add(r['작업지시번호']);
  });
  (rajiData.shipments||[]).forEach(s=>{
    const spec=(s['품목']+' '+s['규격']).trim();
    if(items.some(i=>i.날짜===String(s['날짜']).slice(0,10)&&i.규격===spec)) return;
    items.push({key:'ship:'+s._sheetRow, 날짜:String(s['날짜']).slice(0,10), 규격:spec, 생산량:s['수량'], 상태:'출고완료', 체크:false, 성적:false, 작업지시번호:s['작업지시번호'], record:null});
  });
  const todayRows=rajiData.today||[];
  if(todayRows.length){
    const spec=(todayRows[0]['품목']+' '+todayRows[0]['규격']).trim();
    if(!items.some(i=>i.규격===spec&&i.상태==='생산중'))
      items.push({key:'today', 날짜:today(), 규격:spec, 생산량:todayRows.reduce((a,r)=>a+(Number(String(r['생산량']).replace(/,/g,''))||0),0), 상태:'생산중', 체크:false, 성적:false, 작업지시번호:todayRows[0]['작업지시번호']||'', record:null});
  }
  const waiting=items.filter(i=>i.대기), rest=items.filter(i=>!i.대기).sort((a,b)=>String(b.날짜).localeCompare(String(a.날짜)));
  return [...waiting,...rest];
}
async function rajiPage(){
  rajiData=await api('/api/raji');
  if(!rajiDraft){
    const first=rajiItems()[0];
    rajiDraft=first?draftFromItem(first):newRajiDraft();
    rajiSaved=!!(first&&first.record);
  }
  return `<div class="dash-head"><h2>라지성적서</h2><span>
    <span class="dash-sub" id="raji-save-state">${rajiSaved?'저장됨':'미저장'}</span>
    <button class="primary" onclick="saveRaji()">저장</button> <button onclick="printRaji()">인쇄</button></span></div>
  <div class="card raji-panel">
    <div class="raji-sec">오늘 생산 중</div>
    ${(rajiData.today||[]).length?rajiData.today.map((r,i)=>`<button class="raji-row" onclick="selectTodayRaji(${i})"><span>${esc(r['품목'])} ${esc(r['규격'])}</span><span>${esc(r['작업지시번호']||'')}</span><span>${r['생산량']?numFmt(r['생산량'])+'M':'미입력'}</span></button>`).join(''):'<div class="dash-sub">오늘 라지 2차 생산 기록이 없습니다.</div>'}
    <div class="raji-sec-row"><span class="raji-sec">최근 출고 건</span>
      <span><input type="month" id="raji-month" value="${rajiMonth}" onchange="rajiMonth=this.value;render()"> ${rajiMonth?'<button onclick="rajiMonth=\'\';render()">월 지우기</button>':''}
      <button onclick="newRaji()">+ 새 건</button></span></div>
    <div class="raji-list" id="raji-list">${rajiListHtml()}</div>
  </div>
  <div class="tabs"><button class="${rajiStep===1?'active':''}" onclick="rajiStep=1;render()">1단계 체크리스트</button>
  <button class="${rajiStep===2?'active':''}" onclick="rajiStep=2;render()">2단계 성적서</button></div>
  <div id="raji-editor">${rajiStep===1?rajiStep1Html():rajiStep2Html()}</div>`;
}
function rajiListHtml(){
  let items=rajiItems();
  if(rajiMonth) items=items.filter(i=>String(i.날짜).slice(0,7)===rajiMonth);
  else items=[...items.filter(i=>i.대기),...items.filter(i=>!i.대기).slice(0,3)];
  if(!items.length) return '<div class="dash-sub">출고 건이 없습니다.</div>';
  return items.map(i=>`<button class="raji-row" onclick="selectRajiItem('${esc(i.key)}')">
    <span>${esc(String(i.날짜).slice(0,10))}</span><span>${esc(i.규격)}</span><span>${i.생산량?numFmt(i.생산량)+'M':''}</span>
    <span>${i.대기?'<span class="badge st-hold">출고 대기</span> ':''}${woBadge(i.상태==='생산중'?'작업중':i.상태).replace('작업중','생산중')}</span>
    <span class="dash-sub">체크리스트 ${i.체크?'작성됨':'미작성'} · 성적서 ${i.성적?'작성됨':'미작성'}</span></button>`).join('');
}
function newRajiDraft(){ return {id:'', 출고일:today(), 규격:'612#ALGCPE 40*850', 작업지시번호:'', 상태:'생산완료', 생산량:'', lotRanges:[], defects:[], measures:{al:['','','','',''],gc:['','','','',''],weight:['','','','','']}}; }
function draftFromItem(i){
  if(i.record) return JSON.parse(JSON.stringify(i.record));
  const d=newRajiDraft();
  d.출고일=String(i.날짜).slice(0,10)||today(); d.규격=i.규격; d.생산량=i.생산량||''; d.작업지시번호=i.작업지시번호||'';
  d.상태=i.상태==='생산중'?'생산중':(i.대기?'생산완료':'출고완료');
  return d;
}
window.selectRajiItem=key=>{ const i=rajiItems().find(x=>x.key===key); if(!i) return; rajiDraft=draftFromItem(i); rajiSaved=!!i.record; rajiStep=1; render(); };
window.selectTodayRaji=i=>{ const r=rajiData.today[i]; const d=newRajiDraft();
  d.규격=(r['품목']+' '+r['규격']).trim(); d.작업지시번호=r['작업지시번호']||''; d.생산량=r['생산량']||''; d.상태='생산중';
  const rec=(rajiData.records||[]).find(x=>x['규격']===d.규격&&x['출고일']===today());
  rajiDraft=rec?JSON.parse(JSON.stringify(rec)):d; rajiSaved=!!rec; rajiStep=2; render(); };
window.newRaji=()=>{ rajiDraft=newRajiDraft(); rajiSaved=false; rajiStep=1; render(); };
function rajiDirty(){ rajiSaved=false; const el=document.getElementById('raji-save-state'); if(el) el.textContent='미저장'; }
window.rajiField=(k,v)=>{ rajiDraft[k]=v; rajiDirty(); refreshRajiPreview(); };
window.rajiLotRanges=v=>{ rajiDraft.lotRanges=v.split('\n').map(s=>s.trim()).filter(Boolean); rajiDirty(); refreshRajiPreview(); };
window.rajiDefect=(i,k,v)=>{ rajiDraft.defects[i]=rajiDraft.defects[i]||{lot:'',내용:'',수량:''}; rajiDraft.defects[i][k]=v; rajiDirty(); refreshRajiPreview(); };
window.addDefect=()=>{ rajiDraft.defects.push({lot:'',내용:'',수량:''}); rajiDirty(); render(); };
window.delDefect=i=>{ rajiDraft.defects.splice(i,1); rajiDirty(); render(); };
window.rajiMeasure=(k,i,v)=>{ rajiDraft.measures[k][i]=v; rajiDirty(); refreshRajiPreview(); };
function refreshRajiPreview(){ const el=document.getElementById('raji-preview'); if(el) el.innerHTML=rajiStep===1?checklistPaper():gapjiPaper(); }
const RAJI_SPECS=['612#ALGCPE 40*850','612#ALGCPE 40*885','612#ALGCPE 40*1020','612#ALGCPE 40*1150','ALPE 100*500','ALPE 100*600','ALPE 100*700','ALPE 200*700','ALPE 200*870'];
function rajiStep1Html(){
  const d=rajiDraft;
  return `<div class="raji-grid"><div class="card">
  <label>출고일</label><input type="date" value="${esc(d.출고일)}" onchange="rajiField('출고일',this.value)">
  ${dl('raji-spec',RAJI_SPECS,'규격',d.규격).replace('name="raji-spec"','name="raji-spec" onchange="rajiField(\'규격\',this.value)"')}
  <label>Lot 범위 (한 줄에 하나, 예: SJ261209-01~05)</label>
  <textarea rows="4" oninput="rajiLotRanges(this.value)">${esc((d.lotRanges||[]).join('\n'))}</textarea>
  <label>불량</label>
  ${(d.defects||[]).map((x,i)=>`<div class="defect-row"><input placeholder="Lot No." value="${esc(x.lot)}" oninput="rajiDefect(${i},'lot',this.value)">
    <input placeholder="불량 내용" value="${esc(x.내용)}" oninput="rajiDefect(${i},'내용',this.value)">
    <input placeholder="수량" value="${esc(x.수량)}" oninput="rajiDefect(${i},'수량',this.value)">
    <button onclick="delDefect(${i})">×</button></div>`).join('')}
  <button onclick="addDefect()">+ 불량 추가</button>
  </div><div><div class="dash-sub" style="margin-bottom:6px">체크리스트 미리보기</div><div id="raji-preview" class="print-area">${checklistPaper()}</div></div></div>`;
}
function checklistPaper(){
  const d=rajiDraft, lots=expandLots(d.lotRanges);
  const defectOf=lot=>(d.defects||[]).find(x=>x.lot===lot)||{};
  const title=String(d.규격).replace('*','x');
  return `<div class="paper"><h3 class="paper-title">${esc(title)} CHECK LIST</h3>
  <div class="paper-date">출고일 : ${esc(d.출고일)}</div>
  <table class="paper-table"><thead><tr><th>No.</th><th>Lot No.</th><th>불량 내용</th><th>수량</th></tr></thead>
  <tbody>${lots.length?lots.map((lot,i)=>{ const x=defectOf(lot); return `<tr><td>${i+1}</td><td>${esc(lot)}</td><td>${esc(x.내용||'')}</td><td>${esc(x.수량||'')}</td></tr>`; }).join(''):'<tr><td colspan="4">Lot 범위를 입력하세요.</td></tr>'}</tbody></table>
  <div class="paper-foot"><span></span><span>SJ테크</span></div></div>`;
}
function rajiWidth(){ const m=String(rajiDraft.규격).match(/\*(\d+)/); return m?Number(m[1]):850; }
function rajiIsAlpe(){ return /^ALPE/.test(String(rajiDraft.규격)); }
function rajiStep2Html(){
  const d=rajiDraft, alpe=rajiIsAlpe();
  const row=(label,key)=>`<label>${label}</label><div class="measure-row">${[0,1,2,3,4].map(i=>`<input placeholder="X${i+1}" value="${esc(d.measures[key][i]||'')}" oninput="rajiMeasure('${key}',${i},this.value)">`).join('')}</div>`;
  return `<div class="raji-grid"><div class="card">
  <p style="color:#667085">외관 판정은 양호로 고정됩니다. Lot번호는 체크리스트에서 연계됩니다. AL폭·GC폭·중량만 입력하세요.</p>
  ${row('AL폭','al')}${alpe?'':row('GC폭','gc')}${row('중량','weight')}
  </div><div><div class="dash-sub" style="margin-bottom:6px">검사성적서 미리보기</div><div id="raji-preview" class="print-area">${gapjiPaper()}</div></div></div>`;
}
function gapjiPaper(){
  const d=rajiDraft, w=rajiWidth(), alpe=rajiIsAlpe();
  const dateStr=(()=>{ const p=String(d.출고일).split('-'); return p.length===3?`${p[0]}년 ${Number(p[1])}월 ${Number(p[2])}일`:d.출고일; })();
  const xs=arr=>[0,1,2,3,4].map(i=>`<td>${esc(arr[i]||'')}</td>`).join('');
  const blank5='<td></td>'.repeat(5);
  const materialRows=alpe?`
    <tr><td rowspan="2">2</td><td rowspan="2">재질</td><td>AL</td><td>재질</td><td>A1235</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td>해당 없음</td></tr>
    <tr><td></td><td>두께</td><td>${String(d.규격).match(/(\d+)\*/)?.[1]||100}㎛ ± 3</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td>3</td><td>AL 폭</td><td></td><td>${w}mm ± 5</td><td>↑</td>${xs(d.measures.al)}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td>4</td><td>중량</td><td></td><td>300g/㎡ ± 5%(285~315g/㎡)</td><td>↑</td>${xs(d.measures.weight)}${blank5}<td></td><td></td><td></td><td></td></tr>`
  :`
    <tr><td rowspan="8">2</td><td rowspan="8">재질</td><td>AL</td><td>재질</td><td>A1235</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td>해당 없음</td></tr>
    <tr><td></td><td>두께</td><td>40㎛ ± 3</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td>GC</td><td>재질</td><td>E-GLASS(612)</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td></td><td>중량</td><td>97g/㎡ ± 5</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td></td><td>경사</td><td>18 ± 1</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td></td><td>위사</td><td>18 ± 1</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td>PE</td><td>두께</td><td>20㎛ ± 5%</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td></td><td></td><td>40㎛ ± 8%</td><td>↑</td>${blank5}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td rowspan="2">3</td><td rowspan="2">치수</td><td>AL</td><td>폭</td><td>${w}mm ± 5</td><td>↑</td>${xs(d.measures.al)}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td>GC</td><td>폭</td><td>${w-5}mm ± 5</td><td>↑</td>${xs(d.measures.gc)}${blank5}<td></td><td></td><td></td><td></td></tr>
    <tr><td>4</td><td>중량</td><td></td><td>250g/㎡ ± 5%</td><td>↑</td>${xs(d.measures.weight)}${blank5}<td></td><td></td><td></td><td></td></tr>`;
  return `<div class="paper gapji"><div class="gapji-scroll"><table class="gapji-table">
  <tr><td colspan="20" class="gapji-title">검 사 성 적 서 (갑지)</td></tr>
  <tr><td colspan="14"></td><td colspan="2" class="yl">작성일 :</td><td colspan="4">${esc(dateStr)}</td></tr>
  <tr><td class="yl">승인항목</td><td colspan="9">■ 외관&nbsp;&nbsp;□ 기본성능&nbsp;&nbsp;■ 치수&nbsp;&nbsp;□ ES&nbsp;&nbsp;■ MS</td><td colspan="2" class="yl">종합판정</td><td colspan="8">■ 승인 □ 기각 □ 기타 ( )</td></tr>
  <tr><td class="yl">차 종</td><td colspan="3">전 차종</td><td class="yl">공급자명</td><td colspan="3">SJ테크</td><td class="yl">EO NO</td><td>-</td>
    <td rowspan="3" class="yl">공<br>급<br>자</td><td class="yl">작 성</td><td class="yl">검 토</td><td class="yl">승 인</td>
    <td rowspan="3" class="yl">수<br>요<br>자</td><td colspan="5" class="yl">확 인</td></tr>
  <tr><td class="yl">품 번</td><td colspan="3">${alpe?esc('('+String(d.규격).match(/(\d+)\*/)?.[1]+'+40) ALPE'):'-'}</td><td class="yl">품 명</td><td colspan="4">${esc((alpe?'ALPE':'ALGCPE')+'('+w+')')}</td>
    <td class="sign-cell"><img src="/sign-write.png" alt="작성 서명"></td><td class="sign-cell"><img src="/sign-review.png" alt="검토 서명"></td><td class="sign-cell"><img src="/sign-approve.png" alt="승인 서명"></td>
    <td colspan="5" rowspan="2"></td></tr>
  <tr><td class="yl">검사목적</td><td colspan="3">납품용</td><td class="yl">Lot No</td><td colspan="4"></td><td></td><td></td><td></td></tr>
  <tr><th rowspan="2">순<br>번</th><th colspan="2" rowspan="2">검 사 항 목</th><th colspan="2" rowspan="2">규 격</th><th rowspan="2">관리<br>구분</th>
    <th colspan="5">공 급 자</th><th colspan="5">수 요 자</th><th colspan="3">CAVITY수 : 1 EA</th><th rowspan="2">판정</th></tr>
  <tr><th>X1</th><th>X2</th><th>X3</th><th>X4</th><th>X5</th><th>X1</th><th>X2</th><th>X3</th><th>X4</th><th>X5</th><th>X</th><th>R</th><th>Cp</th></tr>
  <tr><td>1</td><td colspan="2">외관</td><td colspan="2">찢어짐, 박리 등 유해한 결함이 없을 것</td><td class="red">I</td>
    <td>양호</td><td>양호</td><td>양호</td><td>양호</td><td>양호</td>${blank5}<td></td><td></td><td></td><td></td></tr>
  ${materialRows}
  <tr><td>5</td><td colspan="19"></td></tr>
  <tr><td class="yl">비 고</td><td colspan="15">${esc((d.lotRanges||[]).join(', '))}</td><td class="yl">수량</td><td colspan="3"></td></tr>
  <tr><td colspan="20" class="gapji-note">※ 관리구분: 특별특성(C), SPC항목(S), 중요관리항목(I).</td></tr>
  <tr><td colspan="20" class="gapji-note">※확인란은 공급자가 제출한 성적서를 수요자가 검증이 필요한 항목에 대해 확인후 결과를 기록하는 곳임.(실 측정치)</td></tr>
  <tr><td colspan="6" class="gapji-uf">UF-PJ-00101(갑)-3</td><td colspan="10">Copyright ⓒ 2017 Hyundai / Kia</td><td colspan="2">PAGE :</td><td colspan="2">1/2</td></tr>
  </table></div></div>`;
}
window.saveRaji=async()=>{
  try{ const r=await api('/api/raji',{method:'POST',body:JSON.stringify(rajiDraft)});
    rajiDraft.id=r.id; rajiSaved=true; alert('성적서를 저장했습니다. (작업일보 시트 · 성적서 탭)'); render();
  }catch(err){ alert(err.message); }
};
window.printRaji=()=>{ document.body.classList.add('printing'); window.print(); setTimeout(()=>document.body.classList.remove('printing'),500); };

init();
