/* ================= 额度显示 ================= */
function fmtCooldownLeft(sec){
  const s = Math.max(0, Number(sec) || 0);
  if (s < 60) return '<1m';
  const h = Math.floor(s / 3600);
  const m = Math.ceil((s % 3600) / 60);
  return h > 0 ? `${h}h${m}m` : `${m}m`;
}
function videoUsageLine(a){
  if (a.video_24h_count == null) return '';
  const cnt = Number(a.video_24h_count || 0);
  const cls = cnt >= 30 ? 'color:var(--bad)' : cnt >= 20 ? 'color:var(--warn)' : 'color:var(--muted)';
  const nextStr = a.video_next_slot_at ? `\n最早一条将于 ${fmtTime(a.video_next_slot_at)} 滚出24h窗口` : '';
  return `<div class="mono" style="font-size:11px;margin-top:2px;${cls}" title="近24小时滚动视频完成数${nextStr}">24h视频: ${cnt}条</div>`;
}
function quotaBadge(a){
  const q = a.quota;
  const vline = videoUsageLine(a);
  if (!q || !q.found){
    return '<span class="badge mute" title="还没查过。点「操作」里的「额度」实时查询">未查</span>' + vline;
  }
  const pct = (q.weekly_used_pct != null) ? q.weekly_used_pct : null;
  const cls = pct == null ? 'info' : pct < 50 ? 'ok' : pct < 80 ? 'warn' : 'bad';
  const plan = (q.plan || '').replace(/\s*plan\s*$/i, '') || '—';
  let title = `计划：${q.plan || '?'}`;
  if (q.weekly_reset) title += `\n周限额重置：${q.weekly_reset}`;
  if (pct != null) title += `\n周用量：已用 ${pct}%`;
  if (q.extra_left) title += `\n额外代币：剩 ${q.extra_left}（已用 ${q.extra_used_pct ?? '?'}%）`;
  if (q.checked_at) title += `\n查询时间：${fmtTime(q.checked_at)}`;
  if (q.checked_at && Date.now()/1000 - q.checked_at > 3600) title += '\n额度数据已超过 1 小时，需重新查询';
  const main = pct != null ? `${plan} · 已用 ${pct}%` : plan;
  const age = q.checked_at ? `<div class="mono" style="font-size:10px;color:var(--muted);margin-top:2px">查询 ${ago(q.checked_at)}</div>` : '';
  const sub = (q.extra_left ? `<div class="mono" style="font-size:11px;color:var(--muted);margin-top:2px">+${esc(q.extra_left)}</div>` : '') + age;
  return `<span class="badge ${cls}" title="${esc(title)}">${esc(main)}</span>${sub}${vline}`;
}

async function queryQuota(aid, btn){
  if (btn){ btn.disabled = true; btn.textContent = '查询中…'; }
  try{
    const q = await api(`/admin/accounts/${aid}/quota`, {method:'POST'});
    if (q.found){
      const extra = q.extra_left ? `，额外剩 ${q.extra_left}` : '';
      toast(`额度：${q.plan || '?'}，周用量已用 ${q.weekly_used_pct ?? '?'}%${extra}`, 'ok');
    }else{
      toast('设置面板里没有读到额度数据（可能是页面结构变了）', 'warn');
    }
    loadPool();
  }catch(e){
    toast('额度查询失败：' + e.message, 'bad');
    if (btn){ btn.disabled = false; btn.textContent = '额度'; }
  }
}

/* ================= 有效期显示 ================= */
function expiryBadge(a){
  const ts = a && a.expires_at;
  if (!ts) return '<span class="badge mute" title="未记录有效期">未知</span>';
  const nowSec = Math.floor(Date.now() / 1000);
  const est = a.expires_estimated
    ? '（按 hatch_vml 约 2 天寿命推算，未取到精确 expires）'
    : '（VM 租约 / 登录会话实测最早到期时间）';
  let tip = `当前租约到期：${fmtTime(ts)}${est}`;
  if (a.sess_expires_at) tip += `\n登录会话 (hatch_sess)：${fmtTime(a.sess_expires_at)}`;
  if (a.onetap_expires_at) tip += `\n免密续签令牌 (One-Tap)：${fmtTime(a.onetap_expires_at)}`;
  else if (a.one_tap_ready) tip += `\n免密续签令牌 (One-Tap)：已就绪`;
  const left = ts - nowSec;
  if (left <= 0) return `<span class="badge bad" title="${esc(tip)}">已过期</span>`;
  const days = left / 86400;
  const txt = days >= 1
    ? `剩 ${days >= 10 ? Math.round(days) : days.toFixed(1)} 天`
    : `剩 ${Math.max(1, Math.floor(left / 3600))} 小时`;
  const cls = days < 1 ? 'bad' : (days < 1.5 && !a.one_tap_ready) ? 'warn' : 'ok';
  let sub = '';
  if (a.sess_expires_at){
    const sDays = Math.max(0, Math.round((a.sess_expires_at - nowSec) / 86400));
    const ot = a.one_tap_ready ? ' · 免密✓' : '';
    sub = `<div class="mono" style="font-size:10px;color:var(--muted);margin-top:2px">会话 ${sDays}d${ot}</div>`;
  }
  return `<span class="badge ${cls}" title="${esc(tip)}">${txt}</span>${sub}`;
}

/* ================= 账号池 ================= */
let accounts = [];

/* ================= Danh sách tài khoản: lọc / sắp xếp / hạn mức ================= */
const VQ_STATUS = {
  ready: {name:'Sẵn sàng',       cls:'ok',   rank:0},
  cool:  {name:'Video đang chờ', cls:'warn', rank:1},
  week:  {name:'Hết limit tuần', cls:'bad',  rank:2},
  err:   {name:'Lỗi phiên',      cls:'bad',  rank:3},
  off:   {name:'Đã tắt',         cls:'mute', rank:4},
};
const vq = (() => {
  let v = {};
  try{ v = JSON.parse(localStorage.getItem('vqState') || '{}'); }catch(e){}
  return {filter: v.filter || 'all', sort: v.sort || 'status', q: ''};
})();
function vqSet(k, val){
  vq[k] = val;
  try{ localStorage.setItem('vqState', JSON.stringify({filter: vq.filter, sort: vq.sort})); }catch(e){}
  renderPool();
}

const MONTHS = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
// "Dec 21" → thời điểm reset (giây); năm suy ra từ lúc tra cứu
function resetTs(q){
  const m = /([A-Za-z]{3})\w*\s+(\d{1,2})/.exec(q?.weekly_reset || '');
  if (!m || MONTHS[m[1].toLowerCase()] == null) return null;
  const base = new Date((q.checked_at || Date.now()/1000) * 1000);
  let d = new Date(base.getFullYear(), MONTHS[m[1].toLowerCase()], Number(m[2]));
  if (d.getTime() < base.getTime() - 86400e3) d = new Date(base.getFullYear() + 1, d.getMonth(), d.getDate());
  return Math.floor(d.getTime() / 1000);
}
function weekInfo(a){
  const q = a.quota;
  if (!q || !q.found || q.weekly_used_pct == null) return {known:false, left:-1};
  const used = Math.max(0, Math.min(100, Number(q.weekly_used_pct)));
  const rts = resetTs(q);
  const passed = rts != null && Date.now()/1000 >= rts;   // đã qua ngày reset → số cũ không còn đúng
  return {known:true, used, left: passed ? 100 : 100 - used, rts, passed, checked: q.checked_at};
}
function statusOf(a){
  const now = Date.now()/1000;
  if (!a.enabled) return 'off';
  if (a.ok === false || !a.essential_ok || (a.expires_at && a.expires_at <= now)) return 'err';
  const w = weekInfo(a);
  if (w.known && !w.passed && w.used >= 100) return 'week';
  if (a.video_cooldown_left > 0) return 'cool';
  return 'ready';
}

// Số ảnh hoàn thành trong 24h mỗi tài khoản, đếm từ lịch sử tác vụ (cache 60 giây)
let imgCount = {}, imgCountAt = 0;
async function loadImageCounts(force){
  if (!force && Date.now() - imgCountAt < 60e3) return;
  imgCountAt = Date.now();
  try{
    const d = await api('/admin/tasks?limit=1000');
    const since = Date.now()/1000 - 86400, c = {};
    for (const t of (d.tasks || [])){
      if (t.kind === 'image' && t.status === 'completed' && t.account && (t.updated_at || t.created_at) >= since)
        c[t.account] = (c[t.account] || 0) + 1;
    }
    imgCount = c;
  }catch(e){}
}

function fmtDay(ts){
  const d = new Date(ts * 1000);
  return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0');
}
function untilText(ts){
  const s = ts - Date.now()/1000;
  if (s <= 0) return 'hôm nay';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  return d > 0 ? `còn ${d} ngày ${h}h` : `còn ${Math.max(1, h)}h`;
}
function weekCell(a){
  const w = weekInfo(a);
  if (!w.known) return `<div class="vq-week"><span class="badge mute">Chưa tải</span>
    <button class="ghost mini" onclick="queryQuota('${a.id}', this)">Tải</button></div>`;
  const left = w.left;
  const tone = left <= 0 ? 'bad' : left < 25 ? 'warn' : 'ok';
  const reset = w.rts
    ? (w.passed ? 'Đã tới ngày reset, bấm tải lại' : `Reset ${fmtDay(w.rts)} · ${untilText(w.rts)}`)
    : (a.quota.weekly_reset || '');
  const stale = w.checked && Date.now()/1000 - w.checked > 6 * 3600;
  const title = `Đã dùng ${w.used}% limit tuần (video + ảnh)\nReset: ${a.quota.weekly_reset || '?'}\nTải lúc: ${w.checked ? fmtTime(w.checked) : '?'}`
              + (a.quota.extra_left ? `\nToken chat phụ: ${a.quota.extra_left}` : '');
  return `<div class="vq-week" title="${esc(title)}">
    <div class="vq-week-top"><b class="vq-${tone}">${w.passed ? '≈100' : left}%</b><span>còn lại</span></div>
    <div class="vq-bar"><i class="vq-bg-${tone}" style="width:${left > 0 ? Math.max(left, 3) : 0}%"></i></div>
    <div class="vq-sub">${esc(reset)}${(stale || w.passed) && w.checked ? ` <span class="vq-stale">· số liệu ${ago(w.checked)}</span>` : ''}</div>
  </div>`;
}
function videoCell(a){
  const cnt = Number(a.video_24h_count || 0);
  let sub = '';
  if (a.video_cooldown_left > 0) sub = `<div class="vq-sub vq-warn">⏳ chờ ${fmtCooldownLeft(a.video_cooldown_left)}</div>`;
  const title = a.video_cooldown_left > 0
    ? `Tạm ngưng gửi video tới ${fmtTime(a.video_cooldown_until)}\nLý do: ${a.video_cooldown_reason || ''}`
    : 'Số video hoàn thành trong 24h gần nhất' + (a.video_next_slot_at ? `\nVideo cũ nhất ra khỏi cửa sổ 24h lúc ${fmtTime(a.video_next_slot_at)}` : '');
  return `<div title="${esc(title)}"><span class="vq-num">🎬 ${cnt}</span>${sub}</div>`;
}
function imageCell(a){
  const cnt = imgCount[a.id] || 0;
  return `<div title="Số ảnh hoàn thành trong 24h (theo lịch sử tác vụ)"><span class="vq-num">🖼️ ${cnt}</span></div>`;
}
function sessionCell(a){
  const now = Date.now()/1000;
  if (!a.expires_at) return '<span class="badge mute">?</span>';
  const left = a.expires_at - now;
  const tip = `Hết hạn: ${fmtTime(a.expires_at)}`
    + (a.sess_expires_at ? `\nPhiên đăng nhập: ${fmtTime(a.sess_expires_at)}` : '')
    + (a.one_tap_ready ? '\n♻ Tự gia hạn: có' : '');
  const txt = left <= 0 ? 'Hết hạn'
    : left >= 86400 ? `${(left / 86400).toFixed(left >= 864000 ? 0 : 1)} ngày`
    : `${Math.max(1, Math.floor(left / 3600))}h`;
  const cls = left <= 0 ? 'bad' : (left < 86400 && !a.one_tap_ready) ? 'warn' : 'ok';
  return `<span class="badge ${cls}" title="${esc(tip)}">${txt}${a.one_tap_ready ? ' ♻' : ''}</span>`;
}

function renderPool(){
  if (!accounts.length){
    $('vqChips').innerHTML = '';
    $('poolBody').innerHTML = '<tr><td colspan="8" class="empty">Chưa có tài khoản. Bấm “➕ Thêm tài khoản” để thêm.</td></tr>';
    return;
  }
  const rows = accounts.map(a => ({a, st: statusOf(a), w: weekInfo(a)}));
  const counts = {all: rows.length};
  rows.forEach(r => counts[r.st] = (counts[r.st] || 0) + 1);
  const chips = [['all', 'Tất cả', 'info'], ...Object.entries(VQ_STATUS).map(([k, v]) => [k, v.name, v.cls])];
  $('vqChips').innerHTML = chips.map(([k, name, cls]) =>
    `<button type="button" class="vq-chip vq-chip-${cls} ${vq.filter === k ? 'on' : ''}" onclick="vqSet('filter','${k}')">${name} <b>${counts[k] || 0}</b></button>`).join('');
  if ($('vqSort').value !== vq.sort) $('vqSort').value = vq.sort;

  const q = vq.q.trim().toLowerCase();
  const list = rows.filter(r => (vq.filter === 'all' || r.st === vq.filter)
    && (!q || (r.a.label || '').toLowerCase().includes(q) || r.a.id.includes(q)));
  const byName = (x, y) => (x.a.label || '').localeCompare(y.a.label || '', undefined, {numeric: true});
  const sorters = {
    status: (x, y) => VQ_STATUS[x.st].rank - VQ_STATUS[y.st].rank || y.w.left - x.w.left || byName(x, y),
    left:   (x, y) => y.w.left - x.w.left || byName(x, y),
    reset:  (x, y) => (x.w.rts || 9e12) - (y.w.rts || 9e12) || byName(x, y),
    video:  (x, y) => (y.a.video_24h_count || 0) - (x.a.video_24h_count || 0) || byName(x, y),
    image:  (x, y) => (imgCount[y.a.id] || 0) - (imgCount[x.a.id] || 0) || byName(x, y),
    name:   byName,
  };
  list.sort(sorters[vq.sort] || sorters.status);
  if (!list.length){
    $('poolBody').innerHTML = '<tr><td colspan="8" class="empty">Không có tài khoản nào khớp bộ lọc</td></tr>';
    return;
  }
  $('poolBody').innerHTML = list.map(({a, st}) => {
    const S = VQ_STATUS[st];
    const tip = 'Dùng lần cuối: ' + (a.last_used ? fmtTime(a.last_used) : '—') + (a.note ? `\nGhi chú: ${a.note}` : '');
    const miss = a.essential_ok ? '' : ' <span class="badge bad">thiếu cookie</span>';
    return `<tr class="vq-row vq-st-${st}">
      <td><b>${esc(a.label)}</b><div class="mono vq-sub">${esc(a.id)}${a.proxy?.server ? ' · proxy' : ''}</div></td>
      <td><span class="badge ${S.cls}" title="${esc(tip)}">● ${S.name}</span>${miss}</td>
      <td>${weekCell(a)}</td>
      <td>${videoCell(a)}</td>
      <td>${imageCell(a)}</td>
      <td>${sessionCell(a)}</td>
      <td><label class="switch" title="${a.enabled ? 'Bấm để tắt' : 'Bấm để bật'}"><input type="checkbox" ${a.enabled ? 'checked' : ''} onchange="toggleAcc('${a.id}', this.checked)"><span class="slider"></span></label></td>
      <td><div class="acts">
        <button class="ghost mini act-btn" onclick="queryQuota('${a.id}', this)" title="Tải lại hạn mức tài khoản này"><span>🔄 Hạn mức</span></button>
        <button class="ghost mini act-btn" onclick="testAcc('${a.id}')"><span>Kiểm tra</span></button>
        <div class="more-wrap">
          <button class="ghost mini more-trigger" type="button" aria-label="Thêm" aria-expanded="false" onclick="toggleRowMenu(event, this)">···</button>
          <div class="more-menu" role="menu">
            <button type="button" role="menuitem" onclick="closeRowMenus();keepaliveOne('${a.id}')">Gia hạn phiên</button>
            <button type="button" role="menuitem" onclick="closeRowMenus();openProxy('${a.id}')">Proxy</button>
            <button type="button" role="menuitem" onclick="closeRowMenus();renameAcc('${a.id}','${esc(a.label)}')">Đổi tên</button>
            <button type="button" role="menuitem" onclick="closeRowMenus();updateCookies('${a.id}')">Cập nhật cookie</button>${a.video_cooldown_left > 0 ? `
            <button type="button" role="menuitem" onclick="closeRowMenus();clearCooldown('${a.id}')">Bỏ chờ video</button>` : ''}
            <div class="menu-sep"></div>
            <button type="button" role="menuitem" class="danger-item" onclick="closeRowMenus();delAcc('${a.id}','${esc(a.label)}')">Xoá</button>
          </div>
        </div>
      </div></td>
    </tr>`;
  }).join('');
}

function proxyStatus(account){
  if (!account.proxy) return '';
  const status = account.proxy_status;
  const label = !status?.checked_at ? '代理未测试'
    : status.proxy_reachable === true ? '代理已连通'
    : status.proxy_reachable === false ? '代理未通过' : '代理未确认';
  const title = status?.checked_at ? fmtTime(status.checked_at) : '';
  return '<div class="proxy-summary" title="' + esc(title) + '">' + esc(t(label)) + '</div>';
}

async function loadPool(){
  try{
    const [d] = await Promise.all([api('/admin/accounts'), loadImageCounts()]);
    accounts = d.accounts || [];
    const st = d.stats || {};
    $('sTotal').textContent = st.total ?? accounts.length;
    $('sOk').textContent    = st.healthy ?? 0;
    $('sBad').textContent   = st.error ?? 0;
    $('sDis').textContent   = st.disabled ?? 0;
    $('poolCount').textContent = accounts.length;
    $('pAcc').className = 'pill ' + (accounts.length ? 'on' : 'off');
    $('pAcc').innerHTML = `<span class="led"></span>账号 <b>${accounts.length}</b>`;

    // 快过期 / 已过期提醒。hatch_vml 只有约 2 天寿命，且不会因为使用而延长，
    // 所以这里是刚需提醒，不是锦上添花。
    const now = Math.floor(Date.now() / 1000);
    const soon = accounts.filter(a => a.enabled && a.expires_at &&
                                      a.expires_at - now < 12 * 3600);
    const bar = $('expWarn');
    if (soon.length){
      const dead = soon.filter(a => a.expires_at <= now).length;
      const names = soon.slice(0, 4).map(a => esc(a.label)).join('、') +
                    (soon.length > 4 ? ` 等 ${soon.length} 个` : '');
      $('expWarnText').innerHTML = dead
        ? `⚠️ <b>${dead} 个账号已过期</b>，${soon.length - dead ? `另有 ${soon.length - dead} 个即将过期（${names}）` : names}。` +
          `过期的账号无法生成，请重新登录一次（约 30 秒）。`
        : `⏳ <b>${names}</b> 的有效期不足 12 小时。muse.ai 的会话约 2 天到期且不会因使用而延长，` +
          `建议现在重新登录一次，避免生成时突然失败。`;
      bar.style.display = '';
    }else{
      bar.style.display = 'none';
    }

    renderPool();
  }catch(e){
    $('poolBody').innerHTML = authOK === false
      ? '<tr><td colspan="8" class="empty">🔑 请先在右上角填入 API Key 并点「保存」</td></tr>'
      : `<tr><td colspan="8" class="empty">加载失败：${esc(e.message)}</td></tr>`;
  }
}

async function clearCooldown(aid){
  try{
    await api(`/admin/accounts/${aid}/clear-cooldown`, {method:'POST'});
    toast('已解除该账号的视频冷却', 'ok');
    loadPool();
  }catch(e){
    toast('解除冷却失败：' + e.message, 'bad');
  }
}
function closeRowMenus(){
  document.querySelectorAll('.more-menu.open').forEach(m => m.classList.remove('open'));
  document.querySelectorAll('.more-trigger[aria-expanded="true"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
}
function toggleRowMenu(ev, btn){
  ev.stopPropagation();
  const menu = btn.nextElementSibling;
  const wasOpen = menu.classList.contains('open');
  closeRowMenus();
  if (wasOpen) return;
  menu.classList.add('open');
  btn.setAttribute('aria-expanded', 'true');
  const r = btn.getBoundingClientRect();
  const mw = menu.offsetWidth || 142;
  const mh = menu.offsetHeight || 160;
  let left = r.right - mw;
  if (left < 8) left = 8;
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}
document.addEventListener('click', closeRowMenus);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeRowMenus(); });
window.addEventListener('scroll', closeRowMenus, true);

function openAddAcc(){
  const d = $('vnAddDlg');
  if (!d) return;
  if (!d.open) d.showModal();
  setTimeout(() => $('vnCookie').focus(), 0);
}

async function addAccount(fromManual){
  const vi = fromManual === 'vn';
  const labelEl = $(vi ? 'vnLabel' : fromManual ? 'mLabel' : 'newLabel');
  const ckEl    = $(vi ? 'vnCookie' : fromManual ? 'mCookie' : 'newCookie');
  const label = labelEl.value.trim();
  const raw = ckEl.value.trim();
  if (!raw) return toast(vi ? 'Hãy dán cookie hoặc curl trước' : '请先粘贴 Cookie', 'warn');
  const lines = raw.split('\n').map(s => s.trim()).filter(Boolean);
  // 「复制为 cURL」(bash/cmd) 整段交给服务端解析，可一次粘贴多条
  const isCurl = /^\s*curl(\.exe)?\s/im.test(raw);
  const body = (isCurl || lines.length <= 1) ? {label: label, cookie_header: raw} : {batch: raw};
  const btn = vi ? $('vnAddSubmit') : null;
  if (btn) btn.disabled = true;
  let r;
  try{
    r = await api('/admin/accounts', {method:'POST', body: JSON.stringify(body)});
    if (r.warning) toast(r.warning, 'warn');
    else toast(vi ? `Đã thêm ${r.count} tài khoản, đang kiểm tra hạn mức…` : `成功导入 ${r.count} 个账号，正在读取额度…`, 'ok');
    ckEl.value = ''; labelEl.value = '';
    if (vi) $('vnAddDlg').close();
    loadPool();
  }catch(e){
    if (btn) btn.disabled = false;
    return toast((vi ? 'Thêm thất bại: ' : '导入失败：') + e.message, 'bad');
  }
  if (btn) btn.disabled = false;
  // 导入后逐个刷新额度（串行，避免同时开多个浏览器页）
  for (const a of (r.added || [])){
    try{
      const q = await api(`/admin/accounts/${a.id}/quota`, {method:'POST'});
      toast(vi ? `${a.label || a.id}: tuần này đã dùng ${q.weekly_used_pct ?? '?'}%, ${q.extra_left || ''}`
               : `${a.label || a.id}：本周已用 ${q.weekly_used_pct ?? '?'}%，${q.extra_left || ''}`, 'ok');
    }catch(e){ toast(`${a.label || a.id} ${vi ? 'không đọc được hạn mức: ' : '额度读取失败：'}${e.message}`, 'warn'); }
  }
  if ((r.added || []).length) loadPool();
}

async function testAcc(id){
  toast('正在真实打开 muse.ai 校验会话…');
  try{
    const r = await api(`/admin/accounts/${id}/test`, {method:'POST'});
    const quotaStatus = r.quota_error ? `；额度读取失败：${r.quota_error}` : r.quota ? `；额度已刷新：${r.quota.weekly_used_pct ?? '?'}%` : '';
    toast((r.ok ? '✓ ' : '✗ ') + r.message + quotaStatus, r.ok && !r.quota_error ? 'ok' : 'warn');
    loadPool();
  }catch(e){ toast('测试失败：' + e.message, 'bad'); }
}

let proxyAccountId = null;
let proxyBusy = false;
function updateProxyMode(){
  const enabled = $('proxyMode').value === 'proxy';
  $('proxyFields').hidden = !enabled;
  for (const id of ['proxyServer', 'proxyUsername', 'proxyPassword']) $(id).disabled = !enabled || proxyBusy;
  $('proxyServer').required = enabled;
  $('proxyMode').disabled = proxyBusy;
  $('proxySave').disabled = proxyBusy;
  const saved = accounts.find(a => a.id === proxyAccountId)?.proxy;
  $('proxyRemove').disabled = proxyBusy || !saved;
  $('proxyTest').disabled = proxyBusy || !enabled || !$('proxyServer').value.trim();
}
function proxyHasChanges(){
  const saved = accounts.find(a => a.id === proxyAccountId)?.proxy;
  if ($('proxyMode').value !== (saved ? 'proxy' : 'default')) return true;
  return !!saved && ($('proxyServer').value.trim() !== saved.server
    || $('proxyUsername').value !== (saved.username || '') || !!$('proxyPassword').value);
}
function openProxy(id){
  const account = accounts.find(a => a.id === id);
  if (!account) return;
  proxyAccountId = id;
  proxyBusy = false;
  $('proxyForm').reset();
  $('proxyMode').value = account.proxy ? 'proxy' : 'default';
  $('proxyServer').value = account.proxy?.server || '';
  $('proxyUsername').value = account.proxy?.username || '';
  $('proxyError').textContent = '';
  $('proxyResult').textContent = '';
  updateProxyMode();
  $('proxyDialog').showModal();
  $(account.proxy ? 'proxyServer' : 'proxyMode').focus();
}
$('proxyDialog').addEventListener('close', () => {
  $('proxyForm').reset();
  proxyAccountId = null;
  proxyBusy = false;
});
$('proxyMode').addEventListener('change', updateProxyMode);
$('proxyForm').addEventListener('input', () => {
  $('proxyResult').textContent = '';
  $('proxyError').textContent = '';
  updateProxyMode();
});
async function saveProxy(remove){
  const id = proxyAccountId;
  if (!id || proxyBusy) return;
  let proxy = null;
  if (!remove && $('proxyMode').value === 'proxy'){
    proxy = {server: $('proxyServer').value.trim(), username: $('proxyUsername').value};
    if ($('proxyPassword').value) proxy.password = $('proxyPassword').value;
  }
  proxyBusy = true;
  updateProxyMode();
  $('proxyError').textContent = '';
  $('proxyResult').textContent = '';
  try{
    await api('/admin/accounts/' + encodeURIComponent(id), {method:'PATCH', body:JSON.stringify({proxy})});
    if (proxyAccountId === id) $('proxyDialog').close();
    toast(proxy ? '代理已保存，下次请求生效' : '代理已移除，恢复默认网络', 'ok');
    await loadPool();
  }catch(e){
    if (proxyAccountId === id) $('proxyError').textContent = e.message;
  }finally{
    if (proxyAccountId === id) { proxyBusy = false; updateProxyMode(); }
  }
}
async function testProxy(){
  const id = proxyAccountId;
  if (!id || proxyBusy) return;
  $('proxyError').textContent = '';
  if (!$('proxyServer').value.trim()) {
    $('proxyError').textContent = '请输入代理链接';
    return;
  }
  const proxy = {server: $('proxyServer').value.trim(), username: $('proxyUsername').value};
  if ($('proxyPassword').value) proxy.password = $('proxyPassword').value;
  proxyBusy = true;
  updateProxyMode();
  $('proxyResult').textContent = '正在通过当前输入的代理检测出口与 Muse 会话…';
  try{
    const r = await api('/admin/accounts/' + encodeURIComponent(id) + '/proxy/test', {method:'POST', body:JSON.stringify({proxy})});
    const label = value => value === true ? '已确认' : value === false ? '未通过' : '未确认';
    const lines = ['代理连通：' + label(r.proxy_reachable)];
    if (r.exit_ip) lines.push('出口 IP：' + r.exit_ip);
    if ('session_ok' in r) lines.push('Muse 会话：' + label(r.session_ok));
    if (r.workspace_status) lines.push('工作区状态：' + r.workspace_status);
    if (r.message) lines.push(r.message);
    if (proxyAccountId === id) {
      $('proxyResult').textContent = lines.join('\n');
      $('proxyResult').style.color = r.ok ? 'var(--ok)' : 'var(--warn)';
    }
    await loadPool();
  }catch(e){
    if (proxyAccountId === id) {
      $('proxyResult').textContent = '';
      $('proxyError').textContent = e.message;
    }
  }finally{
    if (proxyAccountId === id) { proxyBusy = false; updateProxyMode(); }
  }
}
$('proxyForm').addEventListener('submit', event => { event.preventDefault(); saveProxy(false); });
$('proxyRemove').addEventListener('click', () => saveProxy(true));
$('proxyTest').addEventListener('click', testProxy);

async function keepaliveOne(id){
  toast('正在为该账号执行会话静默续期…');
  try{
    const r = await api(`/admin/accounts/${id}/keepalive`, {method:'POST'});
    toast(r.ok ? `✓ 账号保活成功，新到期时间已更新` : `✗ 保活失败: ${r.error||'未知错误'}`, r.ok ? 'ok' : 'bad');
    loadPool();
  }catch(e){ toast('保活失败：' + e.message, 'bad'); }
}

async function keepaliveAll(){
  const btn = $('btnKeepaliveAll');
  if (btn) { btn.disabled = true; btn.innerText = '保活执行中…'; }
  toast('正在唤醒无头浏览器，为账号池执行静默续期与保活…', 'warn');
  try{
    const r = await api('/admin/accounts/keepalive?force=true', {method:'POST'});
    if (r.status === 'busy') {
      toast('保活任务正在后台运行中，请稍候查看', 'warn');
    } else {
      toast(`✓ 成功保活 ${r.refreshed_count || 0} 个账号，跳过 ${r.skipped_count || 0} 个`, 'ok');
    }
    loadPool();
  }catch(e){ toast('保活执行失败：' + e.message, 'bad'); }
  finally{
    if (btn) { btn.disabled = false; btn.innerText = '⚡ 一键保活所有账号'; }
  }
}

// 串行刷新所有账号额度（每次只开一个浏览器页）；运行中再点一次即停止
let quotaAllRunning = false, quotaAllStop = false;
async function refreshAllQuota(){
  const btn = $('btnQuotaAll');
  const label = '🔄 Tải lại hạn mức tất cả';
  if (quotaAllRunning){ quotaAllStop = true; if (btn) btn.innerText = 'Đang dừng…'; return; }
  const list = accounts.filter(a => a.cookie_count !== 0);
  if (!list.length) return toast('Chưa có tài khoản nào', 'warn');
  quotaAllRunning = true; quotaAllStop = false;
  const failed = [];
  let done = 0;
  try{
    for (const a of list){
      if (quotaAllStop) break;
      done++;
      if (btn) btn.innerText = `⏹ Đang tải ${done}/${list.length}… (bấm để dừng)`;
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++){
        try{ await api(`/admin/accounts/${a.id}/quota`, {method:'POST'}); ok = true; }
        catch(e){ if (attempt === 1) failed.push(`${a.label || a.id}: ${e.message}`); }
      }
      loadPool();
    }
    const n = quotaAllStop ? done : list.length;
    if (failed.length) toast(`Đã tải ${n - failed.length}/${n} tài khoản. Lỗi: ${failed.join('; ')}`, 'warn');
    else toast(quotaAllStop ? `Đã dừng sau ${done}/${list.length} tài khoản` : `✓ Đã tải lại hạn mức ${list.length} tài khoản`, 'ok');
  } finally {
    quotaAllRunning = false; quotaAllStop = false;
    if (btn) btn.innerText = label;
    loadPool();
  }
}

async function toggleAcc(id, enabled){
  try{
    await api(`/admin/accounts/${id}`, {method:'PATCH', body: JSON.stringify({enabled})});
    toast(enabled ? '已启用' : '已禁用', 'ok'); loadPool();
  }catch(e){ toast('操作失败：' + e.message, 'bad'); }
}

async function renameAcc(id, old){
  const label = prompt('新的账号标签：', old);
  if (label === null || !label.trim()) return;
  try{
    await api(`/admin/accounts/${id}`, {method:'PATCH', body: JSON.stringify({label: label.trim()})});
    toast('标签已更新', 'ok'); loadPool();
  }catch(e){ toast('改名失败：' + e.message, 'bad'); }
}

async function updateCookies(id){
  const v = prompt('粘贴该账号最新的 Cookie 字符串：');
  if (!v || !v.trim()) return;
  try{
    const r = await api(`/admin/accounts/${id}/cookies`, {method:'POST', body: JSON.stringify({cookie_header: v.trim()})});
    toast(`Cookie 已更新（${r.cookie_count} 条）`, 'ok'); loadPool();
  }catch(e){ toast('更新失败：' + e.message, 'bad'); }
}

async function delAcc(id, label){
  if (!confirm(`确定删除账号「${label}」？此操作不可撤销。`)) return;
  try{
    await api(`/admin/accounts/${id}`, {method:'DELETE'});
    toast('已删除', 'ok'); loadPool();
  }catch(e){ toast('删除失败：' + e.message, 'bad'); }
}

