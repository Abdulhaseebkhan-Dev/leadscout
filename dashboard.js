/* LeadScout dashboard: overview, scraper controls, data table, exports, license gate. */
(function () {
  const C = LSCommon;
  const L = LSLicense;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

  const S = {
    records: [], job: null, history: [], license: null, prefs: {},
    selected: new Set(), sort: { key: 'scrapedAt', dir: -1 }, page: 0, pageSize: 50, view: 'overview',
  };

  /* ------------------------------------------------------------ helpers */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeHref = (u) => (/^https?:\/\//i.test(u || '') ? u : '');
  const fmtDate = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmtNum = (n) => Number(n).toLocaleString();
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  function licenseState() { return L.check(S.license); }
  function requireLicense() {
    const st = licenseState();
    if (!st.valid) { showGate(st.reason); return false; }
    return true;
  }

  /* ------------------------------------------------------------ storage */
  async function load() {
    const d = await chrome.storage.local.get(['records', 'job', 'history', 'license', 'prefs']);
    S.records = d.records || [];
    S.job = d.job || null;
    S.history = d.history || [];
    S.license = d.license || null;
    S.prefs = d.prefs || {};
  }

  let rerenderTimer;
  function scheduleRender() {
    clearTimeout(rerenderTimer);
    rerenderTimer = setTimeout(renderAll, 250);
  }

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.records) {
      S.records = ch.records.newValue || [];
      const ids = new Set(S.records.map((r) => r.id));
      S.selected.forEach((id) => { if (!ids.has(id)) S.selected.delete(id); });
    }
    if (ch.job) S.job = ch.job.newValue || null;
    if (ch.history) S.history = ch.history.newValue || [];
    if (ch.license) { S.license = ch.license.newValue || null; applyLicense(); }
    scheduleRender();
  });

  /* ------------------------------------------------------------ navigation */
  function show(view) {
    S.view = view;
    $$('.view').forEach((v) => v.classList.toggle('hidden', v.id !== 'view-' + view));
    $$('.nav').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
    renderAll();
  }
  $$('.nav').forEach((n) => n.addEventListener('click', () => show(n.dataset.view)));

  /* ------------------------------------------------------------ license */
  function showGate(msg) {
    $('#gate').classList.remove('hidden');
    const e = $('#gate-error');
    if (msg) { e.textContent = msg; e.classList.remove('hidden'); } else e.classList.add('hidden');
    $('#gate-key').focus();
  }
  function applyLicense() {
    const st = licenseState();
    if (st.valid) $('#gate').classList.add('hidden');
    else showGate(S.license ? st.reason : '');
    $('#side-license').textContent = st.valid
      ? st.license.plan + (st.license.expiresAt ? ' · until ' + new Date(st.license.expiresAt).toLocaleDateString() : ' · lifetime')
      : 'Not activated';
  }
  $('#gate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = L.activate($('#gate-key').value, Date.now());
    if (!r.ok) { showGate(r.error); return; }
    S.license = r.license;
    await chrome.storage.local.set({ license: r.license });
    $('#gate-key').value = '';
    applyLicense();
    toast('License activated — ' + r.license.plan);
    renderAll();
  });

  function renderLicense() {
    const st = licenseState();
    const lic = S.license;
    $('#license-card').innerHTML = st.valid
      ? '<dl class="kv"><dt>Status</dt><dd style="color:var(--ok)">Active</dd><dt>Plan</dt><dd>' + esc(lic.plan) +
        '</dd><dt>Key</dt><dd>' + esc(L.maskKey(lic.key)) + '</dd><dt>Activated</dt><dd>' + new Date(lic.activatedAt).toLocaleDateString() +
        '</dd><dt>Expires</dt><dd>' + (lic.expiresAt ? new Date(lic.expiresAt).toLocaleDateString() : 'Never') + '</dd></dl>' +
        '<button class="btn danger-ghost" id="btn-deact">Deactivate this key</button>'
      : '<p class="error">' + esc(st.reason) + '</p><button class="btn primary" id="btn-enter">Enter a license key</button>';
    const d = $('#btn-deact');
    if (d) d.onclick = async () => {
      if (!confirm('Deactivate the license on this browser? Your data stays saved.')) return;
      await chrome.storage.local.remove('license');
    };
    const en = $('#btn-enter');
    if (en) en.onclick = () => showGate('');
  }

  /* ------------------------------------------------------------ overview */
  function renderOverview() {
    const R = S.records;
    const by = { yelp: 0, maps: 0, site: 0 };
    let withPhone = 0, withSite = 0, today = 0;
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    R.forEach((r) => {
      by[r.source] = (by[r.source] || 0) + 1;
      if (r.phone) withPhone++;
      if (r.siteLink) withSite++;
      if (Date.parse(r.scrapedAt) >= startOfDay.getTime()) today++;
    });
    $('#stats').innerHTML = [
      ['Total leads', fmtNum(R.length), 'stored locally'],
      ['Added today', fmtNum(today), ''],
      ['With phone', pct(withPhone, R.length) + '%', fmtNum(withPhone) + ' leads'],
      ['With website', pct(withSite, R.length) + '%', fmtNum(withSite) + ' leads'],
      ['Yelp', fmtNum(by.yelp), ''],
      ['Google Maps', fmtNum(by.maps), ''],
      ['Websites', fmtNum(by.site), ''],
    ].map(([l, v, s]) => '<div class="stat"><div class="l">' + l + '</div><div class="v">' + v + '</div><div class="s">' + s + '</div></div>').join('');

    // last 14 days
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      days.push({ t: d.getTime(), n: 0, label: d.getDate() });
    }
    R.forEach((r) => {
      const t = Date.parse(r.scrapedAt);
      for (let i = days.length - 1; i >= 0; i--) if (t >= days[i].t) { days[i].n++; break; }
    });
    const max = Math.max(1, ...days.map((d) => d.n));
    const W = 560, H = 150, bw = W / days.length;
    $('#chart-days').innerHTML = '<svg class="days" viewBox="0 0 ' + W + ' ' + (H + 22) + '" width="100%" role="img" aria-label="Leads per day">' +
      '<line x1="0" x2="' + W + '" y1="' + H + '" y2="' + H + '"/>' +
      days.map((d, i) => {
        const h = Math.round((d.n / max) * (H - 18));
        return '<rect class="bar" x="' + (i * bw + 6) + '" y="' + (H - h) + '" width="' + (bw - 12) + '" height="' + h + '" rx="3"><title>' + d.n + ' leads</title></rect>' +
          (d.n ? '<text x="' + (i * bw + bw / 2) + '" y="' + (H - h - 4) + '" text-anchor="middle">' + d.n + '</text>' : '') +
          '<text x="' + (i * bw + bw / 2) + '" y="' + (H + 14) + '" text-anchor="middle">' + d.label + '</text>';
      }).join('') + '</svg>';

    // by source
    const colors = { yelp: 'var(--yelp)', maps: 'var(--maps)', site: 'var(--site)' };
    const smax = Math.max(1, ...Object.values(by));
    $('#chart-source').innerHTML = ['yelp', 'maps', 'site'].map((k) =>
      '<div class="bar-row"><span>' + C.SOURCE_LABEL[k] + '</span><div class="bar-track"><div class="bar-fill" style="width:' + (by[k] / smax) * 100 + '%;background:' + colors[k] + '"></div></div><span class="n">' + fmtNum(by[k]) + '</span></div>'
    ).join('');

    // categories
    const cats = {};
    R.forEach((r) => {
      if (!r.category) return;
      r.category.split(',').slice(0, 1).forEach((c) => { c = c.trim(); if (c) cats[c] = (cats[c] || 0) + 1; });
    });
    const top = Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 7);
    const cmax = top.length ? top[0][1] : 1;
    $('#top-cats').innerHTML = top.length
      ? top.map(([c, n]) => '<div class="bar-row"><span title="' + esc(c) + '" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(c) + '</span><div class="bar-track"><div class="bar-fill" style="width:' + (n / cmax) * 100 + '%"></div></div><span class="n">' + n + '</span></div>').join('')
      : '<p class="muted">Nothing yet.</p>';

    // history
    $('#recent-jobs').innerHTML = S.history.length
      ? '<table class="mini"><thead><tr><th>When</th><th>Target</th><th>Sources</th><th>New</th></tr></thead><tbody>' +
        S.history.slice(0, 6).map((h) =>
          '<tr><td>' + fmtDate(h.startedAt) + '</td><td>' + esc([h.keyword, h.location].filter(Boolean).join(' · ') || 'URL list') + '</td><td>' +
          esc((h.sources || []).map((s) => C.SOURCE_LABEL[s]).join(', ')) + '</td><td>' + fmtNum(h.added) + (h.status === 'stopped' ? ' <span class="muted">(stopped)</span>' : '') + '</td></tr>'
        ).join('') + '</tbody></table>'
      : '<p class="muted">No jobs yet.</p>';
  }

  /* ------------------------------------------------------------ job / progress */
  function renderJob() {
    const j = S.job;
    const running = !!(j && j.running);
    $('#side-job').classList.toggle('hidden', !running);
    $('#btn-start').classList.toggle('hidden', running);
    $('#btn-stop').classList.toggle('hidden', !running);
    const banner = $('#job-banner');
    banner.classList.toggle('hidden', !running);
    if (running) {
      const total = Object.values(j.sources).reduce((a, s) => a + (s.added || 0), 0);
      banner.innerHTML = '<span class="dot"></span>Scraping in progress — ' + fmtNum(total) + ' new leads so far. <button class="btn" id="b-view">View progress</button>';
      $('#b-view').onclick = () => show('scraper');
    }
    const box = $('#progress');
    if (!j || !j.sources) { box.innerHTML = '<p class="muted">No job running.</p>'; $('#log').innerHTML = ''; return; }
    box.innerHTML = Object.entries(j.sources).map(([k, s]) => {
      const total = s.total || 0;
      const done = s.done || 0;
      const w = total ? Math.min(100, (done / total) * 100) : (s.status === 'done' ? 100 : 0);
      return '<div class="prog"><div class="prog-head"><span>' + C.SOURCE_LABEL[k] + ' <span class="tag ' + s.status + '">' + s.status + '</span></span><small>' +
        'found ' + fmtNum(s.found || 0) + ' · saved ' + fmtNum(s.added || 0) + '</small></div><div class="bar-track"><div class="bar-fill" style="width:' + w + '%"></div></div></div>';
    }).join('');
    const logEl = $('#log');
    const atBottom = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 20;
    logEl.innerHTML = (j.log || []).map((l) =>
      '<div class="' + esc(l.level) + '"><time>' + new Date(l.t).toLocaleTimeString() + '</time>' + esc(l.msg) + '</div>').join('');
    if (atBottom) logEl.scrollTop = logEl.scrollHeight;
  }

  /* ------------------------------------------------------------ scraper form */
  function readPrefs() {
    const p = S.prefs;
    if (p.keyword != null) $('#in-keyword').value = p.keyword;
    if (p.location != null) $('#in-location').value = p.location;
    if (p.max) $('#in-max').value = p.max;
    if (p.deep != null) $('#in-deep').checked = p.deep;
    if (p.sources) $$('input[name=src]').forEach((c) => { c.checked = p.sources.includes(c.value); });
    if (p.extra != null) $('#x-extra').checked = p.extra;
  }
  function savePrefs() {
    S.prefs = {
      keyword: $('#in-keyword').value, location: $('#in-location').value,
      max: parseInt($('#in-max').value, 10) || 40, deep: $('#in-deep').checked,
      sources: $$('input[name=src]:checked').map((c) => c.value), extra: $('#x-extra').checked,
    };
    chrome.storage.local.set({ prefs: S.prefs });
  }
  ['#in-keyword', '#in-location', '#in-max', '#in-deep', '#x-extra'].forEach((s) => $(s).addEventListener('change', savePrefs));
  $$('input[name=src]').forEach((c) => c.addEventListener('change', () => { savePrefs(); syncUrlsBox(); }));
  function syncUrlsBox() {
    $('#urls-wrap').style.opacity = $('input[name=src][value=site]').checked ? 1 : .45;
  }

  $('#btn-start').addEventListener('click', async () => {
    const msg = $('#start-msg');
    msg.classList.add('hidden');
    if (!requireLicense()) return;
    savePrefs();
    const params = {
      sources: S.prefs.sources, keyword: S.prefs.keyword, location: S.prefs.location,
      max: S.prefs.max, deep: S.prefs.deep,
      urls: $('#in-urls').value.split(/\s+/).filter(Boolean),
    };
    const res = await chrome.runtime.sendMessage({ type: 'start', params });
    if (!res || !res.ok) {
      msg.textContent = (res && res.error) || 'Could not start the job.';
      msg.classList.remove('hidden');
    } else toast('Scraping started');
  });
  $('#btn-stop').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'stop' });
    toast('Stopping… saving what was collected');
  });

  /* ------------------------------------------------------------ data table */
  function filtered() {
    const q = $('#q').value.trim().toLowerCase();
    const src = $('#f-source').value;
    let list = S.records.filter((r) => {
      if (src && r.source !== src) return false;
      if (!q) return true;
      return [r.name, r.phone, r.category, r.address, r.bizLink, r.siteLink, r.keyword, r.location].some((v) => String(v || '').toLowerCase().includes(q));
    });
    const { key, dir } = S.sort;
    list = list.slice().sort((a, b) => String(a[key] || '').localeCompare(String(b[key] || ''), undefined, { numeric: true, sensitivity: 'base' }) * dir);
    return list;
  }

  function linkCell(u) {
    const h = safeHref(u);
    if (!h) return '';
    let label = h.replace(/^https?:\/\/(www\.)?/, '');
    if (label.length > 38) label = label.slice(0, 36) + '…';
    return '<a href="' + esc(h) + '" target="_blank" rel="noopener noreferrer" title="' + esc(h) + '">' + esc(label) + '</a>';
  }

  function renderTable() {
    const list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / S.pageSize));
    if (S.page >= pages) S.page = pages - 1;
    const rows = list.slice(S.page * S.pageSize, (S.page + 1) * S.pageSize);
    $('#tbody').innerHTML = rows.map((r) =>
      '<tr data-id="' + esc(r.id) + '"><td><input type="checkbox" class="row-sel" ' + (S.selected.has(r.id) ? 'checked' : '') + '></td>' +
      '<td title="' + esc(r.name) + '"><b>' + esc(r.name) + '</b></td>' +
      '<td class="nowrap">' + esc(r.phone) + '</td>' +
      '<td title="' + esc(r.category) + '">' + esc(r.category) + '</td>' +
      '<td>' + linkCell(r.bizLink) + '</td>' +
      '<td title="' + esc(r.address) + '">' + esc(r.address) + '</td>' +
      '<td>' + linkCell(r.siteLink) + '</td>' +
      '<td><span class="src ' + esc(r.source) + '">' + esc(C.SOURCE_LABEL[r.source] || r.source) + '</span></td></tr>'
    ).join('');
    $('#empty').classList.toggle('hidden', S.records.length > 0);
    $('#tbl').classList.toggle('hidden', S.records.length === 0);
    $('#pg-info').textContent = 'Page ' + (S.page + 1) + ' of ' + pages + ' · ' + fmtNum(list.length) + ' rows';
    $('#pg-prev').disabled = S.page === 0;
    $('#pg-next').disabled = S.page >= pages - 1;
    $('#data-sub').textContent = fmtNum(S.records.length) + ' leads stored locally' + (S.selected.size ? ' · ' + S.selected.size + ' selected' : '');
    $('#sel-all').checked = list.length > 0 && list.every((r) => S.selected.has(r.id));
    $$('#tbl th[data-sort]').forEach((th) => {
      const on = th.dataset.sort === S.sort.key;
      th.classList.toggle('sorted', on);
      th.dataset.dir = on ? (S.sort.dir === 1 ? '▲' : '▼') : '';
    });
    const n = S.selected.size || list.length;
    ['#btn-copy', '#btn-csv', '#btn-xlsx'].forEach((s) => { $(s).disabled = n === 0; });
    $('#btn-del').disabled = S.selected.size === 0;
    $('#btn-clear').disabled = S.records.length === 0;
    $('#btn-copy').title = 'Copy ' + n + ' row(s) as tab-separated text (paste into Excel / Sheets)';
    $('#btn-csv').title = 'Download ' + n + ' row(s) as CSV';
    $('#btn-xlsx').title = 'Download ' + n + ' row(s) as XLSX';
  }

  $('#tbody').addEventListener('change', (e) => {
    if (!e.target.classList.contains('row-sel')) return;
    const id = e.target.closest('tr').dataset.id;
    e.target.checked ? S.selected.add(id) : S.selected.delete(id);
    renderTable();
  });
  $('#sel-all').addEventListener('change', (e) => {
    const list = filtered();
    list.forEach((r) => (e.target.checked ? S.selected.add(r.id) : S.selected.delete(r.id)));
    renderTable();
  });
  $$('#tbl th[data-sort]').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.sort;
    S.sort = S.sort.key === k ? { key: k, dir: -S.sort.dir } : { key: k, dir: 1 };
    renderTable();
  }));
  $('#q').addEventListener('input', () => { S.page = 0; renderTable(); });
  $('#f-source').addEventListener('change', () => { S.page = 0; renderTable(); });
  $('#pg-prev').addEventListener('click', () => { S.page--; renderTable(); });
  $('#pg-next').addEventListener('click', () => { S.page++; renderTable(); });

  $('#btn-del').addEventListener('click', async () => {
    if (!S.selected.size || !confirm('Delete ' + S.selected.size + ' selected lead(s)?')) return;
    const keep = S.records.filter((r) => !S.selected.has(r.id));
    S.selected.clear();
    await chrome.storage.local.set({ records: keep });
    toast('Deleted');
  });
  $('#btn-clear').addEventListener('click', async () => {
    if (!confirm('Delete ALL ' + S.records.length + ' stored leads? This cannot be undone.')) return;
    S.selected.clear();
    await chrome.storage.local.set({ records: [] });
    toast('All data cleared');
  });

  /* ------------------------------------------------------------ export */
  function exportList() {
    const list = filtered();
    return S.selected.size ? list.filter((r) => S.selected.has(r.id)) : list;
  }
  const stamp = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return 'leadscout-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  };
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  $('#btn-csv').addEventListener('click', () => {
    if (!requireLicense()) return;
    const list = exportList();
    download(new Blob([C.toCSV(list, $('#x-extra').checked)], { type: 'text/csv;charset=utf-8' }), stamp() + '.csv');
    toast('CSV downloaded · ' + fmtNum(list.length) + ' rows');
  });

  $('#btn-xlsx').addEventListener('click', () => {
    if (!requireLicense()) return;
    const list = exportList();
    const { header, rows, cols } = C.toRows(list, $('#x-extra').checked);
    const ws = XLSX.utils.aoa_to_sheet([header].concat(rows));
    ws['!cols'] = header.map((h, i) => ({ wch: Math.min(60, Math.max(h.length + 2, ...rows.slice(0, 300).map((r) => String(r[i] || '').length + 2))) }));
    cols.forEach((c, ci) => {
      if (c.key !== 'bizLink' && c.key !== 'siteLink') return;
      rows.forEach((r, ri) => {
        const cell = ws[XLSX.utils.encode_cell({ r: ri + 1, c: ci })];
        if (cell && /^https?:\/\//.test(cell.v)) cell.l = { Target: cell.v };
      });
    });
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: header.length - 1 } }) };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Leads');
    XLSX.writeFile(wb, stamp() + '.xlsx');
    toast('XLSX downloaded · ' + fmtNum(list.length) + ' rows');
  });

  $('#btn-copy').addEventListener('click', async () => {
    if (!requireLicense()) return;
    const list = exportList();
    const text = C.toTSV(list, $('#x-extra').checked);
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    toast('Copied ' + fmtNum(list.length) + ' rows — paste into Excel or Sheets');
  });

  /* ------------------------------------------------------------ render all */
  function renderAll() {
    $('#nav-count').textContent = fmtNum(S.records.length);
    renderJob();
    if (S.view === 'overview') renderOverview();
    if (S.view === 'data') renderTable();
    if (S.view === 'license') renderLicense();
  }

  (async function init() {
    await load();
    readPrefs();
    syncUrlsBox();
    applyLicense();
    show('overview');
  })();
})();
