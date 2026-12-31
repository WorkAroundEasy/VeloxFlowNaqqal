import { i18n } from "./locales.js";
import { escapeHtml, formatBytes, formatClock, formatTime } from "./utils.js";
import { buildSpeedSvgChart } from "./pulse.js";

const HTML_REPORT_MAX_ITEMS = 3000;

export function generateHtmlReport({ lang, lastRunItems, lastRunStats, errorLogs, conflictLogs }) {
  const dict = i18n[lang] || i18n.ar;
  const isRtl = dict.dir === "rtl";
  const nowStr = new Date().toLocaleString(dict.locale || "en-GB");

  const errRows = errorLogs.length
    ? errorLogs.map(e => `<tr>
        <td class="nw">${escapeHtml(formatClock(e.timestamp_ms, lang))}</td>
        <td class="fname"><strong>${escapeHtml(e.file_name)}</strong></td>
        <td class="nw">${escapeHtml(formatBytes(e.size))}</td>
        <td class="path" dir="ltr">${escapeHtml(e.src_path)}</td>
        <td class="path" dir="ltr">${escapeHtml(e.dst_path)}</td>
        <td class="reason">${escapeHtml(e.error_msg)}</td>
      </tr>`).join("")
    : `<tr><td colspan="6" style="text-align:center;color:#8496ab;padding:18px;">${escapeHtml(dict.noErrors)}</td></tr>`;

  const confRows = conflictLogs.length
    ? conflictLogs.map(c => `<tr>
        <td class="nw">${escapeHtml(formatClock(c.timestamp_ms, lang))}</td>
        <td class="fname">${c.is_dir ? "📁" : "📄"} <strong>${escapeHtml(c.file_name)}</strong></td>
        <td class="nw">${(c.is_dir && !c.size) ? "—" : escapeHtml(formatBytes(c.size))}</td>
        <td class="nw"><span class="pill p-${escapeHtml(c.action)}">${escapeHtml(c.action)}</span></td>
        <td class="path" dir="ltr">${escapeHtml(c.src_path)}</td>
        <td class="path" dir="ltr">${escapeHtml(c.dst_path)}</td>
      </tr>`).join("")
    : `<tr><td colspan="6" style="text-align:center;color:#8496ab;padding:18px;">${escapeHtml(dict.noConflicts)}</td></tr>`;

  // الحد الذكي لتقرير HTML: نعرض الأخطاء والتعارضات كاملة + أول 3,000 عنصر منقول حتى لا يتجمد المتصفح مع القوائم الضخمة
  const isCapped = lastRunItems.length > HTML_REPORT_MAX_ITEMS;
  const embeddedItems = isCapped ? lastRunItems.slice(0, HTML_REPORT_MAX_ITEMS) : lastRunItems;
  const capBannerHtml = isCapped
    ? `<div style="margin-bottom:8px;padding:7px 10px;border-radius:7px;background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.38);color:#fbbf24;font-size:12px;">
         ${escapeHtml(isRtl
           ? `تم تضمين أول ${HTML_REPORT_MAX_ITEMS.toLocaleString()} عنصر من أصل ${lastRunItems.length.toLocaleString()} للحفاظ على سرعة المتصفح — استخدم تصدير CSV للحصول على القائمة الكاملة.`
           : `Showing first ${HTML_REPORT_MAX_ITEMS.toLocaleString()} of ${lastRunItems.length.toLocaleString()} items for browser performance — export CSV for the complete list.`)}
       </div>`
    : "";

  const safeItemsJson = JSON.stringify(embeddedItems).replace(/</g, "\\u003c");
  const safeLabelsJson = JSON.stringify({
    done: dict.statusDone,
    skipped: dict.statusSkipped,
    error: dict.statusError,
    pending: dict.statusPending,
    empty: dict.noTransferred,
    loadMore: isRtl ? "عرض المزيد" : "Load More",
    showing: isRtl ? "عرض" : "Showing",
    of: isRtl ? "من" : "of"
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}" dir="${isRtl ? "rtl" : "ltr"}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Velox Flow Report — ${escapeHtml(nowStr)}</title>
<style>
  *{box-sizing:border-box;}
  body{margin:0;background:#050c17;color:#eef5ff;font-family:'Segoe UI',system-ui,sans-serif;padding:20px;}
  .wrap{max-width:1280px;margin:auto;display:flex;flex-direction:column;gap:16px;}
  .hdr{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #1a3150;padding-bottom:12px;flex-wrap:wrap;gap:8px;}
  .hdr h1{margin:0;color:#22d3ee;font-size:20px;}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;}
  .card{background:#0b1627;border:1px solid #1a3150;border-radius:10px;padding:12px;text-align:center;}
  .card span{display:block;color:#84a0c2;font-size:12px;margin-bottom:4px;}
  .card strong{font-size:18px;}
  .box{background:#0b1627;border:1px solid #1a3150;border-radius:10px;padding:14px;}
  .box-hdr{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;}
  .box h2{margin:0;font-size:15px;color:#22d3ee;}
  .controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
  input.q, select.s{padding:6px 10px;border-radius:6px;border:1px solid #1a3150;background:#102036;color:#eef5ff;outline:none;font-size:12.5px;}
  input.q{width:240px;max-width:100%;}
  .chk-pill{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:6px;border:1px solid #1a3150;background:#102036;font-size:12.5px;cursor:pointer;}
  .btn-more{margin-top:10px;padding:6px 16px;border-radius:6px;border:1px solid #0ea9d6;background:rgba(48,111,236,.18);color:#22d3ee;cursor:pointer;font-weight:600;}
  .tbl-wrap{width:100%;overflow-x:auto;border:1px solid #1a3150;border-radius:8px;max-height:520px;overflow-y:auto;}
  table{width:100%;min-width:760px;border-collapse:collapse;font-size:12.5px;}
  th,td{padding:7px 10px;border-bottom:1px solid #142640;text-align:start;vertical-align:middle;}
  th{position:sticky;top:0;background:#102036;color:#84a0c2;white-space:nowrap;font-weight:600;z-index:2;}
  td.nw{white-space:nowrap;}
  td.fname{min-width:180px;max-width:300px;overflow-wrap:anywhere;}
  td.path{min-width:200px;max-width:340px;overflow-wrap:anywhere;color:#cbd5e1;font-size:12px;}
  td.reason{min-width:180px;overflow-wrap:anywhere;color:#f87171;}
  tr.f-row{background:rgba(255,255,255,.03);font-weight:600;}
  .chev{background:transparent;border:none;color:#8496ab;cursor:pointer;padding:0 4px;font-size:11px;}
  .pill{display:inline-block;padding:2px 9px;border-radius:6px;font-weight:700;font-size:11px;white-space:nowrap;}
  .p-overwrite,.p-done{background:rgba(16,185,129,.2);color:#10b981;}
  .p-rename{background:rgba(34,211,238,.2);color:#22d3ee;}
  .p-skip,.p-skipped{background:rgba(245,158,11,.2);color:#f59e0b;}
  .p-error{background:rgba(239,68,68,.2);color:#ef4444;}
  .p-pending{background:rgba(132,150,171,.2);color:#94a3b8;}
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr"><h1>نَقَّال — Velox Flow Report</h1><span style="color:#8496ab;font-size:13px;">${escapeHtml(nowStr)}</span></div>
  <div class="cards">
    <div class="card"><span>${escapeHtml(dict.doneFiles)}</span><strong>${lastRunStats.completed}</strong></div>
    <div class="card"><span>${escapeHtml(dict.colSize)}</span><strong>${escapeHtml(formatBytes(lastRunStats.totalBytes))}</strong></div>
    <div class="card"><span>${escapeHtml(dict.avgSpeed)}</span><strong style="color:#2dd4bf;">${escapeHtml(formatBytes(lastRunStats.avgSpeed))}/s</strong></div>
    <div class="card"><span>${escapeHtml(dict.elapsed)}</span><strong>${escapeHtml(formatTime(lastRunStats.elapsed))}</strong></div>
    <div class="card"><span>${escapeHtml(dict.tabConflicts)}</span><strong style="color:#f59e0b;">${conflictLogs.length}</strong></div>
    <div class="card"><span>${escapeHtml(dict.tabErrors)}</span><strong style="color:#ef4444;">${errorLogs.length}</strong></div>
  </div>
  <div class="box"><div class="box-hdr"><h2>${isRtl ? "هيستوري السرعة (0% — 100%)" : "Speed History (0% — 100%)"}</h2></div>${buildSpeedSvgChart(lang)}</div>
  <div class="box">
    <div class="box-hdr">
      <h2>${escapeHtml(dict.tabTransferred)} (${lastRunItems.length})</h2>
      <div class="controls">
        <input class="q" id="trQ" placeholder="${escapeHtml(dict.searchPlaceholder)}" oninput="trPage=1;renderTr()" />
        <select class="s" id="trSt" onchange="trPage=1;renderTr()">
          <option value="all">${escapeHtml(dict.filterAll)}</option>
          <option value="done">${escapeHtml(dict.statusDone)}</option>
          <option value="skipped">${escapeHtml(dict.statusSkipped)}</option>
          <option value="error">${escapeHtml(dict.statusError)}</option>
        </select>
        <label class="chk-pill"><input type="checkbox" id="trTree" checked onchange="trPage=1;renderTr()" /> ${escapeHtml(dict.treeMode)}</label>
      </div>
    </div>
    ${capBannerHtml}
    <div class="tbl-wrap">
      <table><thead><tr><th>${escapeHtml(dict.colName)}</th><th>${escapeHtml(dict.colSource)}</th><th>${escapeHtml(dict.colDest)}</th><th>${escapeHtml(dict.colSize)}</th><th>${escapeHtml(dict.colStatus)}</th></tr></thead><tbody id="trBody"></tbody></table>
    </div>
    <div id="trFoot" style="display:flex;align-items:center;gap:10px;"></div>
  </div>
  <div class="box">
    <div class="box-hdr">
      <h2>${escapeHtml(dict.tabErrors)} (${errorLogs.length})</h2>
      <input class="q" placeholder="${escapeHtml(dict.searchPlaceholder)}" oninput="filterTbl(this.value)" />
    </div>
    <div class="tbl-wrap">
      <table><thead><tr><th>${escapeHtml(dict.colTime)}</th><th>${escapeHtml(dict.colName)}</th><th>${escapeHtml(dict.colSize)}</th><th>${escapeHtml(dict.colSource)}</th><th>${escapeHtml(dict.colDest)}</th><th>${escapeHtml(dict.errorReason)}</th></tr></thead><tbody class="flt">${errRows}</tbody></table>
    </div>
  </div>
  <div class="box">
    <div class="box-hdr"><h2>${escapeHtml(dict.tabConflicts)} (${conflictLogs.length})</h2></div>
    <div class="tbl-wrap">
      <table><thead><tr><th>${escapeHtml(dict.colTime)}</th><th>${escapeHtml(dict.colName)}</th><th>${escapeHtml(dict.colSize)}</th><th>${escapeHtml(dict.colDecision)}</th><th>${escapeHtml(dict.colSource)}</th><th>${escapeHtml(dict.colDest)}</th></tr></thead><tbody class="flt">${confRows}</tbody></table>
    </div>
  </div>
</div>
<script id="vf-items-json" type="application/json">${safeItemsJson}</script>
<script id="vf-labels-json" type="application/json">${safeLabelsJson}</script>
<script>
const ITEMS = JSON.parse(document.getElementById('vf-items-json').textContent || '[]');
const LBL = JSON.parse(document.getElementById('vf-labels-json').textContent || '{}');
const collapsed = new Set();
let trPage = 1;
const PAGE_SIZE = 250;
function esc(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function fmtB(b){if(!b)return '0 B';const u=['B','KB','MB','GB','TB'];const i=Math.floor(Math.log(b)/Math.log(1024));return (b/Math.pow(1024,i)).toFixed(i>1?2:1)+' '+u[i];}
document.getElementById('trBody').addEventListener('click',function(e){
  const btn=e.target.closest('button[data-dir]');
  if(!btn)return;
  const p=btn.getAttribute('data-dir');
  if(collapsed.has(p))collapsed.delete(p);else collapsed.add(p);
  renderTr();
});
function renderTr(){
  const q=(document.getElementById('trQ').value||'').trim().toLowerCase();
  const st=document.getElementById('trSt').value;
  const treeOn=document.getElementById('trTree').checked;
  const filtered=ITEMS.filter(i=>{
    if(st!=='all'&&i.status!==st)return false;
    if(q&&!(i.name.toLowerCase().includes(q)||i.src_path.toLowerCase().includes(q)||i.dest_path.toLowerCase().includes(q)))return false;
    return true;
  });
  const rows=[];
  if(!treeOn){
    for(const it of filtered) rows.push({t:'f',it,d:0});
  } else {
    const root={ch:new Map(),fs:[]};
    for(const it of filtered){
      const parts=(it.rel_path||it.name).split('/');
      let cur=root, acc='';
      for(let i=0;i<parts.length-1;i++){
        const p=parts[i]; acc=acc?acc+'/'+p:p;
        if(!cur.ch.has(p)) cur.ch.set(p,{name:p,path:acc,ch:new Map(),fs:[],sz:0,cnt:0});
        cur=cur.ch.get(p); cur.sz+=(it.size||0); cur.cnt++;
      }
      cur.fs.push(it);
    }
    (function walk(n,d){
      for(const f of n.ch.values()){
        const isC=!q&&collapsed.has(f.path);
        rows.push({t:'d',f,d,isC});
        if(!isC) walk(f,d+1);
      }
      for(const it of n.fs) rows.push({t:'f',it,d});
    })(root,0);
  }
  const body=document.getElementById('trBody');
  const foot=document.getElementById('trFoot');
  if(!rows.length){body.innerHTML='<tr><td colspan="5" style="text-align:center;color:#8496ab;padding:18px;">'+esc(LBL.empty)+'</td></tr>';foot.innerHTML='';return;}
  const lim=trPage*PAGE_SIZE;
  const slice=rows.slice(0,lim);
  body.innerHTML=slice.map(r=>{
    if(r.t==='d'){
      return '<tr class="f-row"><td class="fname"><span style="padding-inline-start:'+(r.d*16)+'px;"><button class="chev" data-dir="'+esc(r.f.path)+'">'+(r.isC?'▸':'▾')+'</button> 📁 '+esc(r.f.name)+' <span style="color:#8496ab;font-size:11px;">('+r.f.cnt+')</span></span></td><td class="path" dir="ltr">—</td><td class="path" dir="ltr">—</td><td class="nw">'+fmtB(r.f.sz)+'</td><td class="nw">—</td></tr>';
    }
    const it=r.it;
    return '<tr><td class="fname"><span style="padding-inline-start:'+(r.d*16+16)+'px;">'+(it.is_dir?'📁':'📄')+' '+esc(it.name)+'</span></td><td class="path" dir="ltr">'+esc(it.src_path)+'</td><td class="path" dir="ltr">'+esc(it.dest_path)+'</td><td class="nw">'+(it.is_dir?'—':fmtB(it.size))+'</td><td class="nw"><span class="pill p-'+esc(it.status)+'">'+esc(LBL[it.status]||it.status)+'</span></td></tr>';
  }).join('');
  foot.innerHTML = rows.length>lim
    ? '<button class="btn-more" onclick="trPage++;renderTr()">'+esc(LBL.loadMore)+' ('+slice.length+' '+esc(LBL.of)+' '+rows.length+')</button>'
    : '<span style="color:#8496ab;font-size:12px;margin-top:8px;">'+esc(LBL.showing)+' '+rows.length+'</span>';
}
function filterTbl(q){q=q.toLowerCase();document.querySelectorAll('tbody.flt tr').forEach(r=>{r.style.display=r.textContent.toLowerCase().includes(q)?'':'none';});}
renderTr();
</script>
</body></html>`;
}

export function generateCsvReport({ lang, lastRunItems, errorLogs, conflictLogs }) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = ["Type,Time,File,Size,StatusOrDecision,Source,Destination"];
  lastRunItems.forEach(it => lines.push([esc("ITEM"), esc("—"), esc(it.name), esc(it.is_dir ? "0 B" : formatBytes(it.size)), esc(it.status), esc(it.src_path), esc(it.dest_path)].join(",")));
  errorLogs.forEach(e => lines.push([esc("ERROR"), esc(formatClock(e.timestamp_ms, lang)), esc(e.file_name), esc(formatBytes(e.size)), esc(e.error_msg), esc(e.src_path), esc(e.dst_path)].join(",")));
  conflictLogs.forEach(c => lines.push([esc(c.is_dir ? "FOLDER_CONFLICT" : "CONFLICT"), esc(formatClock(c.timestamp_ms, lang)), esc(c.file_name), esc(formatBytes(c.size)), esc(c.action), esc(c.src_path), esc(c.dst_path)].join(",")));
  return "\uFEFF" + lines.join("\r\n");
}
