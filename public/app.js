/* SJ테크 ERP - 프론트엔드. 저장·로그인은 서버(/api, /auth/google)가 실제로 처리한다.
   Lot No. 생산 Lot 자동기입 없음. 생산량은 팝업이 아니라 목록에서 기록마다 따로 입력·저장한다. */
const $=s=>document.querySelector(s);
let me=null, lists={}, state={page:'dashboard', machine:'2', tab:'prod'};
const M={ '2':{name:'2호기', work:['알루미늄','유리섬유','리와인더']}, '5':{name:'5호기', work:['알루미늄','유리섬유','리와인더','프레스','히터온도','보조온도']}, '3':{name:'3호기', work:['알루미늄','리와인더','리와인더스피드','온도1','온도2']} };
async function api(p, opt){ const r=await fetch(p, {headers:{'Content-Type':'application/json'}, ...opt}); const j=await r.json().catch(()=>({ok:false,error:'서버 응답을 읽지 못했습니다.'})); if(r.status===401 && p!=='/api/me'){ location.href='/auth/google'; throw new Error('로그인 화면으로 이동합니다.'); } if(!r.ok) throw new Error(j.error||('HTTP '+r.status)); return j; }
function esc(s){ return String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function today(){ return new Date().toISOString().slice(0,10); }
if(localStorage.getItem('dark')==='1') document.body.classList.add('dark');
window.toggleDark=()=>{ const on=document.body.classList.toggle('dark'); localStorage.setItem('dark',on?'1':'0'); render(); };
function dl(name, arr, label, val=''){ return `<label>${label}</label><input list="dl-${name}" name="${name}" value="${esc(val)}" placeholder="선택 또는 입력"><datalist id="dl-${name}">${arr.map(v=>`<option value="${esc(v)}">`).join('')}</datalist>`; }
let curRows={}, curList={rows:[], rowHtml:null};
window.downloadExcel=()=>{
  const rows=curList.filtered||curList.rows;
  if(!rows.length){ alert('내려받을 기록이 없습니다.'); return; }
  const keys=Object.keys(rows[0]).filter(k=>!k.startsWith('_'));
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const csv='\ufeff'+[keys.join(','),...rows.map(r=>keys.map(k=>cell(r[k])).join(','))].join('\n');
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  a.download='SJ테크ERP-'+today()+'.csv'; a.click(); URL.revokeObjectURL(a.href);
};
function searchBox(ph){ return `<button onclick="downloadExcel()">엑셀 다운로드</button><span class="search"><input id="search" placeholder="${ph}" oninput="onSearch(this.value)" aria-label="검색"><span id="search-count" style="color:#667085;font-size:14px"></span></span>`; }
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
    <p class="login-copy">© SJ테크. All rights reserved.</p>
    </div></div>`; return; }
  try{ const l=await api('/api/lists'); lists=l.lists; if(l.warning) alert(l.warning); }catch(e){ alert('입력목록을 불러오지 못했습니다: '+e.message); lists={}; }
  render();
}
function menu(){
  const items=[['dashboard','▦','현황판'],['2','⚙','2호기'],['5','⚙','5호기'],['3','⚙','3호기'],['in','↓','입고'],['out','↑','출고'],['inv','▤','재고'],['insp','⚒','설비점검'],['master','≡','기준정보']];
  return `<aside class="sidebar"><h1>SJ테크 ERP</h1><div class="side-sub">생산 · 입출고 · 재고</div>
  ${items.map(([k,icon,v],i)=>`${i===4?'<div class="side-div"></div>':''}<button class="${state.page===k?'active':''}" onclick="go('${k}')"><span class="side-icon">${icon}</span>${v}</button>`).join('')}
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
    else if(state.page==='master'){ main.innerHTML=masterPage(); }
  }catch(e){ main.innerHTML=`<div class="warn">불러오지 못했습니다: ${esc(e.message)}</div>`; }
}
async function dashboard(){
  const base = state.baseDate || today();
  const month = base.slice(0,7);
  const [p2,p5,p3,inv,mi,mo,insp]=await Promise.all([
    api('/api/production?machine=2'),api('/api/production?machine=5'),api('/api/production?machine=3'),
    api('/api/inventory'),api('/api/movements?type=in'),api('/api/movements?type=out'),api('/api/inspection').then(d=>({rows:d.rows||[]})).catch(()=>({rows:[]}))]);
  const neg=inv.items.filter(x=>x.negative);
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
  ${neg.length?`<div class="warn">⚠ 음수 재고 ${neg.length}건&nbsp;&nbsp;${neg.map(x=>esc(x.category+' '+x.spec+' '+fmt(x.stock)+'M')).join(' · ')}&nbsp;&nbsp;<a href="#" onclick="go('inv');return false;">재고에서 확인 →</a></div>`:''}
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
  curList={rows:d.rows, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}">${cols.map(c=>{ const spec=c.endsWith('Lot')?r[c.replace(/Lot$/,'규격')]:''; return `<td>${esc(r[c])}${spec?`<div class="cell-sub">${esc(spec)}</div>`:''}</td>`; }).join('')}<td><span class="qty"><input type="number" min="0" value="${esc(r['생산량'])}" id="qty-${r._sheetRow}" aria-label="생산량"><button onclick="saveQty('${m}',${r._sheetRow})">저장</button></span></td><td>${noteCell('prod',m,r)}</td><td><span class="row-btns"><button onclick="openProdForm('${m}',${r._sheetRow})">수정</button><button onclick="copyProd('${m}',${r._sheetRow})">복사</button><button class="danger" onclick="deleteRow('/api/production/${m}/${r._sheetRow}')">삭제</button></span></td></tr>`};
  return `<h2>${name}</h2><div class="toolbar"><div class="tabs"><button class="active">작업일보</button><button onclick="setTab('work')">작업데이터</button></div><button class="primary" onclick="openProdForm('${m}')">+ ${name} 입력</button>${searchBox('검색: 거래처, 품목, 규격, Lot, 날짜 등')}</div>
  <div class="card table-wrap"><table><thead><tr>${cols.map(c=>`<th>${c}</th>`).join('')}<th>생산량 (즉석 입력)</th><th>비고 (즉석 입력)</th><th>관리</th></tr></thead><tbody id="tbody">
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
  curList={rows:d.rows, rowHtml:r=>`<tr class="${String(r['날짜']).slice(0,10)===today()?'today-row':''}"><td>${esc(r['날짜'])}</td><td>${esc(r['거래처'])}</td><td>${esc(r['품목'])}</td><td>${esc(r['규격'])}</td><td>${esc(r['수량'])}</td><td>${esc(r['비고'])}</td><td><span class="row-btns"><button onclick="openMoveForm('${type}',${r._sheetRow})">수정</button><button onclick="copyMove('${type}',${r._sheetRow})">복사</button><button class="danger" onclick="deleteRow('/api/movements/${type}/${r._sheetRow}')">삭제</button></span></td></tr>`};
  return `<h2>${label}</h2><div class="toolbar"><button class="primary" onclick="openMoveForm('${type}')">+ ${label} 입력</button>${searchBox('검색: 거래처, 품목, 규격, 날짜 등')}</div>
  <div class="card table-wrap"><table><thead><tr><th>날짜</th><th>거래처</th><th>품목</th><th>규격</th><th>수량(M)</th><th>비고</th><th>수정</th></tr></thead><tbody id="tbody">
  ${d.rows.slice(0,100).map(curList.rowHtml).join('')}</tbody></table></div>`;
}
async function inventoryPage(){
  const d=await api('/api/inventory');
  const fmt=v=>{ const n=Number(String(v??'').replace(/,/g,'')); return v===''||v==null||!Number.isFinite(n)?'0':n.toLocaleString('ko-KR'); };
  curRows={}; d.items.forEach(x=>curRows[x.category+'|'+x.spec]=x);
  curList={rows:d.items, rowHtml:x=>`<tr class="${x.negative?'neg-row':''}"><td>${esc(x.category)}</td><td><b>${esc(x.spec)}</b></td><td class="num">${fmt(x.inQty)}</td><td class="num">${fmt(x.outQty)}</td><td class="num">${fmt(x.baseQty)}</td><td class="num">${fmt(x.adjustQty)}</td><td class="num">${fmt(x.bomQty)}</td><td class="num ${x.negative?'neg':''}"><b>${fmt(x.stock)}M</b></td><td><button onclick="openAdjust('${esc(x.category)}','${esc(x.spec).replace(/'/g,"\\'")}')">조정</button></td></tr>`};
  const filter=state.invFilter||'전체';
  const shown=filter==='전체'?d.items:d.items.filter(x=>x.category===filter);
  return `<div class="dash-head"><h2>재고 ${d.negativeCount?`<span class="neg-badge">음수 재고 ${d.negativeCount}건</span>`:''}</h2></div>
  <p style="color:#667085">현재고 = 시트 재고 - 생산에 쓴 자재 차감(BOM)입니다. 생산량을 저장하면 자재 규격 재고에서 자동으로 차감됩니다.</p>
  <div class="toolbar">${['전체','알루미늄','유리섬유','필름'].map(f=>`<button class="pill ${filter===f?'active':''}" onclick="setInvFilter('${f}')">${f}</button>`).join('')}
  <button onclick="downloadExcel()">엑셀 다운로드</button><span class="search"><input id="search" placeholder="검색: 예) 612#1015, 40*850" oninput="onInvSearch(this.value)" aria-label="검색"><span id="search-count" style="color:#667085;font-size:14px"></span></span></div>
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
  return `<h2>기준정보</h2><p style="color:#667085">시트의 입력목록과 같은 목록입니다. 여기서 추가·삭제하면 입력 팝업에 바로 반영됩니다. 알루미늄2 거래처·규격은 알루미늄 목록을 함께 씁니다.</p>
  <div class="master-grid">${secs.map(card).join('')}</div>`;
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
window.openProdForm=(m,row,copy)=>{
  const L=lists, film2 = m==='3', src=row?curRows[row]||{}:{}, r=copy?{...src,'날짜':today()}:src, edit=!!row&&!copy;
  const filmName = film2?'필름1':'필름';
  openModal(`<h3>${M[m].name} 작업일보 ${edit?'수정':'입력'}</h3><form id="f" onsubmit="return submitProd(event,'${m}',${edit?row:'null'})">
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', L['거래처']||[], '거래처', r['거래처'])}${dl('품목', L['품목']||[], '품목', r['품목'])}${dl('규격', L['제품규격']||[], '제품 규격', r['규격'])}
  ${dl('알루미늄거래처', L['알루미늄거래처']||[], '알루미늄 거래처', r['알루미늄거래처'])}${dl('알루미늄규격', L['알루미늄규격']||[], '알루미늄 규격', r['알루미늄규격'])}<label>알루미늄 Lot</label><input name="알루미늄Lot" value="${esc(r['알루미늄Lot'])}">
  ${dl('유리섬유거래처', L['유리섬유거래처']||[], '유리섬유 거래처', r['유리섬유거래처'])}${dl('유리섬유규격', L['유리섬유규격']||[], '유리섬유 규격', r['유리섬유규격'])}<label>유리섬유 Lot</label><input name="유리섬유Lot" value="${esc(r['유리섬유Lot'])}">
  ${dl(filmName+'거래처', L['필름거래처']||[], filmName+' 거래처', r[filmName+'거래처'])}${dl(filmName+'규격', L['필름규격']||[], filmName+' 규격', r[filmName+'규격'])}<label>${filmName} Lot</label><input name="${filmName}Lot" value="${esc(r[filmName+'Lot'])}">
  ${film2?`${dl('필름2거래처', L['필름2거래처']||[], '필름2 거래처', r['필름2거래처'])}${dl('필름2규격', L['필름2규격']||[], '필름2 규격', r['필름2규격'])}<label>필름2 Lot</label><input name="필름2Lot" value="${esc(r['필름2Lot'])}">${dl('알루미늄2거래처', L['알루미늄거래처']||[], '알루미늄2 거래처', r['알루미늄2거래처'])}${dl('알루미늄2규격', L['알루미늄규격']||[], '알루미늄2 규격', r['알루미늄2규격'])}<label>알루미늄2 Lot</label><input name="알루미늄2Lot" value="${esc(r['알루미늄2Lot'])}">`:''}
  <p style="color:#667085">생산량과 비고는 이 팝업에서 입력하지 않습니다. 목록에서 즉석으로 입력하세요.</p>
  <button class="primary" type="submit">${edit?'수정 저장':'저장 (맨 위에 추가)'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitProd=async(e,m,row)=>{ e.preventDefault(); const b={machine:m, ...formData(e.target)}; try{ if(row) await api(`/api/production/${m}/${row}`,{method:'PUT', body:JSON.stringify(b)}); else await api('/api/production',{method:'POST', body:JSON.stringify(b)}); closeModal(); render(); }catch(err){ alert(err.message); } return false; };
window.saveQty=async(m,row)=>{ const v=document.getElementById('qty-'+row).value; try{ const r=await api(`/api/production/${m}/${row}/qty`,{method:'PATCH', body:JSON.stringify({qty:v})}); alert(r.bom&&r.bom.length?'생산량을 저장하고 자재 재고에서 차감했습니다: '+r.bom.map(x=>x.category+' '+x.spec+' '+x.qty+'M').join(', '):'생산량을 저장했습니다. (자재 규격이 없어 차감 없음)'); }catch(err){ alert(err.message); } };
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
  openModal(`<h3>${label} ${edit?'수정':'입력'}</h3><form onsubmit="return submitMove(event,'${t}',${edit?row:'null'})">
  <label>날짜</label><input type="date" name="날짜" value="${esc((r['날짜']||today()).slice(0,10))}" required>
  ${dl('거래처', lists['거래처']||[], '거래처', r['거래처'])}${dl('품목', lists['품목']||[], '품목', r['품목'])}${dl('규격', lists['제품규격']||[], '규격', r['규격'])}
  <label>수량(M)</label><input type="number" name="수량" value="${esc(r['수량'])}" required><label>비고</label><input name="비고" value="${esc(r['비고'])}">
  <button class="primary" type="submit">${edit?'수정 저장':'저장'}</button> <button type="button" onclick="closeModal()">취소</button></form>`);
};
window.submitMove=async(e,t,row)=>{ e.preventDefault(); const b={type:t, ...formData(e.target)}; try{ if(row) await api(`/api/movements/${t}/${row}`,{method:'PUT',body:JSON.stringify(b)}); else await api('/api/movements',{method:'POST',body:JSON.stringify(b)}); closeModal(); render(); }catch(err){ alert(err.message); } return false; };
window.copyProd=(m,row)=>openProdForm(m,row,true);
window.copyMove=(t,row)=>openMoveForm(t,row,true);
window.deleteRow=async path=>{
  if(!confirm('이 기록을 삭제할까요? 시트에서도 지워집니다.')) return;
  try{ await api(path,{method:'DELETE'}); render(); }catch(err){ alert(err.message); }
};
init();
