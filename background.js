/* LeadScout service worker: opens the dashboard, runs scraping jobs, stores results locally. */
importScripts('lib/common.js', 'lib/license.js', 'lib/siteparse.js', 'lib/inject.js');

const C = self.LSCommon;
const L = self.LSLicense;
const SITE = self.LSSite;

const DASH_URL = chrome.runtime.getURL('dashboard.html');
const SOURCES = ['yelp', 'maps', 'site'];

let runner = null;
let job = null;
let keepAliveTimer = null;
let writeChain = Promise.resolve();

/* ---------------------------------------------------------------- dashboard tab */
async function openDashboard() {
  const tabs = await chrome.tabs.query({ url: DASH_URL });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    await chrome.windows.update(tabs[0].windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: DASH_URL });
  }
}
chrome.action.onClicked.addListener(openDashboard);
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') openDashboard();
});

/* ---------------------------------------------------------------- storage helpers */
function saveJob() {
  return chrome.storage.local.set({ job });
}
function log(msg, level) {
  if (!job) return;
  job.log = (job.log || []).slice(-149).concat({ t: Date.now(), msg, level: level || 'info' });
  saveJob();
}
function setSource(src, patch) {
  job.sources[src] = Object.assign({}, job.sources[src], patch);
  saveJob();
}

// Serialised writes so concurrent workers never clobber each other.
function addRecords(list, ctx) {
  writeChain = writeChain.then(async () => {
    const { records = [] } = await chrome.storage.local.get('records');
    const keys = new Set(records.map(C.dedupeKey));
    let added = 0;
    for (const raw of list) {
      const r = C.normalizeRecord(raw, ctx);
      if (!r.name) continue;
      const k = C.dedupeKey(r);
      if (keys.has(k)) continue;
      keys.add(k);
      records.push(r);
      added++;
    }
    if (added) await chrome.storage.local.set({ records });
    return added;
  }).catch((e) => {
    console.error('addRecords failed', e);
    return 0;
  });
  return writeChain;
}

async function shouldStop() {
  const { ls_stop } = await chrome.storage.local.get('ls_stop');
  return ls_stop === true;
}

/* ---------------------------------------------------------------- utilities */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (a, b) => a + Math.random() * (b - a);

function startKeepAlive() {
  stopKeepAlive();
  keepAliveTimer = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
}
function stopKeepAlive() {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  keepAliveTimer = null;
}

async function waitTabComplete(tabId, timeout) {
  const end = Date.now() + (timeout || 30000);
  while (Date.now() < end) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete') return true;
    } catch (e) {
      return false;
    }
    await sleep(300);
  }
  return false;
}

async function openScrapeWindow(url) {
  const w = await chrome.windows.create({ url, focused: false, width: 1200, height: 900, type: 'normal' });
  return { winId: w.id, tabId: w.tabs[0].id };
}

async function navigate(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await sleep(400);
  await waitTabComplete(tabId, 35000);
}

async function inject(tabId, func, args) {
  const res = await chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] });
  return res && res[0] ? res[0].result : null;
}

// Bring the window forward and wait while the user solves a captcha / consent page.
async function waitForHuman(win, what, probe) {
  log(what + ' — switch to the scraping window and complete it. Waiting up to 2 minutes…', 'warn');
  try { await chrome.windows.update(win.winId, { focused: true }); } catch (e) { /* ignore */ }
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    if (await shouldStop()) return null;
    await sleep(3000);
    const r = await probe();
    if (r && !r.blocked) return r;
  }
  return null;
}

/* ---------------------------------------------------------------- Google Maps */
async function runMaps(p) {
  const q = [p.keyword, p.location].filter(Boolean).join(' in ');
  const url = 'https://www.google.com/maps/search/' + encodeURIComponent(q) + '?hl=en';
  setSource('maps', { status: 'running', found: 0, added: 0, total: p.max });
  log('Google Maps: searching “' + q + '”');
  const win = await openScrapeWindow(url);
  let added = 0;
  try {
    await waitTabComplete(win.tabId, 35000);
    let res = await inject(win.tabId, INJECT.mapsCollect, [{ max: p.max }]);
    if (res && res.blocked) {
      res = await waitForHuman(win, 'Google Maps needs you', async () => {
        await navigate(win.tabId, url);
        return inject(win.tabId, INJECT.mapsCollect, [{ max: p.max }]);
      });
    }
    if (!res || !res.ok) {
      setSource('maps', { status: 'error' });
      log('Google Maps: ' + ((res && res.error) || 'no data returned.'), 'error');
      return 0;
    }
    const items = res.items || [];
    log('Google Maps: found ' + items.length + ' listings' + (p.deep ? ', reading details…' : '.'));
    setSource('maps', { found: items.length, total: items.length });

    const ctx = { source: 'maps', keyword: p.keyword, location: p.location };
    if (!p.deep) {
      added = await addRecords(items.map((it) => ({
        name: it.name, phone: it.phone, category: it.category, bizLink: it.link, address: it.address, siteLink: it.website,
      })), ctx);
      setSource('maps', { status: 'done', done: items.length, added });
      return added;
    }

    let done = 0;
    for (const it of items) {
      if (await shouldStop()) break;
      const rec = { name: it.name, phone: it.phone, category: it.category, bizLink: it.link, address: it.address, siteLink: it.website };
      const needs = !rec.phone || !rec.siteLink || !rec.address || !rec.category;
      if (needs) {
        try {
          await navigate(win.tabId, it.link);
          const d = await inject(win.tabId, INJECT.mapsDetail);
          if (d && d.ok) {
            rec.name = d.name || rec.name;
            rec.phone = d.phone || rec.phone;
            rec.address = d.address || rec.address;
            rec.siteLink = d.website || rec.siteLink;
            rec.category = d.category || rec.category;
          }
        } catch (e) {
          log('Maps detail failed for “' + it.name + '”: ' + e.message, 'warn');
        }
        await sleep(jitter(700, 1500));
      }
      added += await addRecords([rec], ctx);
      done++;
      setSource('maps', { done, added });
    }
    setSource('maps', { status: (await shouldStop()) ? 'stopped' : 'done', done, added });
    return added;
  } finally {
    try { await chrome.windows.remove(win.winId); } catch (e) { /* already closed */ }
  }
}

/* ---------------------------------------------------------------- Yelp */
function yelpSearchUrl(p, page) {
  return 'https://www.yelp.com/search?find_desc=' + encodeURIComponent(p.keyword) +
    '&find_loc=' + encodeURIComponent(p.location) + '&start=' + page * 10;
}

async function runYelp(p) {
  setSource('yelp', { status: 'running', found: 0, added: 0, total: p.max });
  log('Yelp: searching “' + p.keyword + '” in ' + p.location);
  const win = await openScrapeWindow(yelpSearchUrl(p, 0));
  const ctx = { source: 'yelp', keyword: p.keyword, location: p.location };
  const items = new Map();
  let added = 0;
  try {
    await waitTabComplete(win.tabId, 35000);
    for (let page = 0; page < 30 && items.size < p.max; page++) {
      if (await shouldStop()) break;
      if (page > 0) {
        await navigate(win.tabId, yelpSearchUrl(p, page));
      }
      let res = await inject(win.tabId, INJECT.yelpPage);
      if (res && res.blocked) {
        res = await waitForHuman(win, 'Yelp is asking for verification', () => inject(win.tabId, INJECT.yelpPage));
      }
      if (!res || !res.ok) {
        log('Yelp: stopped on page ' + (page + 1) + ' (blocked or no data).', 'error');
        if (!items.size) setSource('yelp', { status: 'error' });
        break;
      }
      let fresh = 0;
      for (const it of res.items) {
        if (items.size >= p.max) break;
        if (!items.has(it.link)) { items.set(it.link, it); fresh++; }
      }
      setSource('yelp', { found: items.size });
      log('Yelp: page ' + (page + 1) + ' → ' + fresh + ' new listings');
      if (!fresh || !res.hasNext) break;
      await sleep(jitter(1200, 2600));
    }

    const list = [...items.values()];
    if (!list.length) {
      if (job.sources.yelp.status !== 'error') setSource('yelp', { status: 'done', done: 0, added: 0 });
      return 0;
    }
    setSource('yelp', { total: list.length });
    log('Yelp: collected ' + list.length + ' listings' + (p.deep ? ', reading business pages…' : '.'));

    let done = 0;
    for (const it of list) {
      if (await shouldStop()) break;
      const rec = {
        name: it.name, phone: it.phone, category: it.category, bizLink: it.link,
        address: it.address || it.area, siteLink: '',
      };
      if (p.deep) {
        try {
          await navigate(win.tabId, it.link);
          let d = await inject(win.tabId, INJECT.yelpDetail);
          if (d && d.blocked) d = await waitForHuman(win, 'Yelp is asking for verification', () => inject(win.tabId, INJECT.yelpDetail));
          if (d && d.ok) {
            rec.phone = d.phone || rec.phone;
            rec.address = d.address || rec.address;
            rec.siteLink = d.website || rec.siteLink;
            rec.category = d.category || rec.category;
            rec.name = rec.name || d.name;
          }
        } catch (e) {
          log('Yelp detail failed for “' + it.name + '”: ' + e.message, 'warn');
        }
        await sleep(jitter(1200, 2800));
      }
      added += await addRecords([rec], ctx);
      done++;
      setSource('yelp', { done, added });
    }
    setSource('yelp', { status: (await shouldStop()) ? 'stopped' : 'done', done, added });
    return added;
  } finally {
    try { await chrome.windows.remove(win.winId); } catch (e) { /* already closed */ }
  }
}

/* ---------------------------------------------------------------- Websites */
async function fetchText(url, timeout) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout || 12000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow', credentials: 'omit' });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || (type && !/text|html|xml/i.test(type))) return { ok: false, status: r.status };
    const text = await r.text();
    return { ok: true, text: text.slice(0, 1500000), url: r.url || url };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(t);
  }
}

async function discoverSites(p, want) {
  const q = [p.keyword, p.location].filter(Boolean).join(' ');
  const seen = new Set();
  const urls = [];
  const take = (list) => {
    for (const u of list) {
      const host = C.hostOf(u);
      if (!host || SITE.isBlockedHost(host) || seen.has(host)) continue;
      seen.add(host);
      urls.push(u);
    }
  };
  for (let page = 0; page < 12 && urls.length < want; page++) {
    if (await shouldStop()) break;
    const r = await fetchText('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&first=' + (1 + page * 10) + '&count=10&setlang=en', 15000);
    if (!r.ok) break;
    const found = SITE.parseBing(r.text);
    if (!found.length) break;
    const before = urls.length;
    take(found);
    log('Websites: search page ' + (page + 1) + ' → ' + (urls.length - before) + ' new sites');
    await sleep(jitter(500, 1100));
  }
  if (!urls.length) {
    log('Websites: Bing returned nothing, trying DuckDuckGo…', 'warn');
    const r = await fetchText('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 15000);
    if (r.ok) take(SITE.parseDdg(r.text));
  }
  return urls.slice(0, want);
}

async function scrapeOneSite(url, p) {
  const r = await fetchText(url, 12000);
  if (!r.ok) return null;
  const finalUrl = r.url || url;
  let rec = SITE.parseSiteHtml(r.text, finalUrl, p.keyword);
  if (p.deep && (!rec.phone || !rec.address)) {
    const contact = SITE.findContactLink(r.text, finalUrl);
    if (contact) {
      const c = await fetchText(contact, 10000);
      if (c.ok) {
        const extra = SITE.parseSiteHtml(c.text, contact, p.keyword);
        rec.phone = rec.phone || extra.phone;
        rec.address = rec.address || extra.address;
        if (!rec.name) rec.name = extra.name;
      }
    }
  }
  return rec;
}

async function runSites(p) {
  setSource('site', { status: 'running', found: 0, added: 0 });
  let urls = [];
  if (p.urls && p.urls.length) {
    urls = p.urls.map((u) => (/^https?:\/\//i.test(u) ? u : 'https://' + u)).map(C.normUrl).filter(Boolean);
    urls = [...new Set(urls)];
    log('Websites: scraping ' + urls.length + ' URL(s) you provided');
  } else {
    log('Websites: discovering sites for “' + [p.keyword, p.location].filter(Boolean).join(' ') + '”');
    urls = await discoverSites(p, p.max);
  }
  if (!urls.length) {
    setSource('site', { status: 'error' });
    log('Websites: no sites to scrape (search engine returned nothing).', 'error');
    return 0;
  }
  setSource('site', { found: urls.length, total: urls.length });
  const ctx = { source: 'site', keyword: p.keyword, location: p.location };
  let done = 0, added = 0, idx = 0;

  async function worker() {
    while (idx < urls.length) {
      if (await shouldStop()) return;
      const url = urls[idx++];
      try {
        const rec = await scrapeOneSite(url, p);
        if (rec) {
          // Keep only pages that yielded something useful
          if (rec.name && (rec.phone || rec.address || rec.category)) {
            added += await addRecords([rec], ctx);
          } else if (rec.name) {
            added += await addRecords([rec], ctx);
          }
        }
      } catch (e) {
        log('Website failed: ' + url + ' (' + e.message + ')', 'warn');
      }
      done++;
      setSource('site', { done, added });
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  setSource('site', { status: (await shouldStop()) ? 'stopped' : 'done', done, added });
  return added;
}

/* ---------------------------------------------------------------- job control */
async function runJob(p) {
  const startedAt = Date.now();
  job = {
    running: true, startedAt, params: p, added: 0, log: [],
    sources: Object.fromEntries(p.sources.map((s) => [s, { status: 'pending', found: 0, done: 0, added: 0, total: 0 }])),
  };
  await chrome.storage.local.set({ ls_stop: false });
  await saveJob();
  log('Job started: ' + p.sources.map((s) => C.SOURCE_LABEL[s]).join(', '));
  let total = 0;
  try {
    for (const src of SOURCES) {
      if (!p.sources.includes(src)) continue;
      if (await shouldStop()) { setSource(src, { status: 'skipped' }); continue; }
      try {
        const n = src === 'yelp' ? await runYelp(p) : src === 'maps' ? await runMaps(p) : await runSites(p);
        total += n;
      } catch (e) {
        console.error(e);
        setSource(src, { status: 'error' });
        log(C.SOURCE_LABEL[src] + ' failed: ' + e.message, 'error');
      }
    }
  } finally {
    const stopped = await shouldStop();
    job.running = false;
    job.added = total;
    job.finishedAt = Date.now();
    log(stopped ? 'Stopped. ' + total + ' new leads saved.' : 'Finished. ' + total + ' new leads saved.', stopped ? 'warn' : 'ok');
    const { history = [] } = await chrome.storage.local.get('history');
    history.unshift({
      id: C.uid(), startedAt, finishedAt: job.finishedAt, sources: p.sources,
      keyword: p.keyword, location: p.location, added: total, status: stopped ? 'stopped' : 'done',
    });
    await chrome.storage.local.set({ history: history.slice(0, 30), ls_stop: false });
    await saveJob();
  }
}

async function startJob(params) {
  if (runner) return { ok: false, error: 'A job is already running.' };
  const { license } = await chrome.storage.local.get('license');
  const st = L.check(license);
  if (!st.valid) return { ok: false, error: 'License required. ' + st.reason };

  const p = {
    sources: (params.sources || []).filter((s) => SOURCES.includes(s)),
    keyword: C.clean(params.keyword),
    location: C.clean(params.location),
    max: Math.max(1, Math.min(300, parseInt(params.max, 10) || 40)),
    deep: params.deep !== false,
    urls: (params.urls || []).map((u) => String(u).trim()).filter(Boolean),
  };
  if (!p.sources.length) return { ok: false, error: 'Pick at least one source.' };
  const needsQuery = p.sources.some((s) => s === 'yelp' || s === 'maps') || (p.sources.includes('site') && !p.urls.length);
  if (needsQuery && !p.keyword) return { ok: false, error: 'Enter a keyword.' };
  if (p.sources.some((s) => s === 'yelp') && !p.location) return { ok: false, error: 'Yelp needs a location.' };

  startKeepAlive();
  runner = runJob(p)
    .catch((e) => console.error('job crashed', e))
    .finally(() => { runner = null; stopKeepAlive(); });
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === 'start') {
    startJob(msg.params || {}).then(sendResponse);
    return true;
  }
  if (msg.type === 'stop') {
    chrome.storage.local.set({ ls_stop: true }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'progress' && job && job.sources && job.sources[msg.source]) {
    setSource(msg.source, { found: msg.found });
  }
  return false;
});

// If the worker was restarted mid-job, mark that job as interrupted.
chrome.storage.local.get('job').then(({ job: saved }) => {
  if (saved && saved.running && !runner) {
    saved.running = false;
    saved.log = (saved.log || []).concat({ t: Date.now(), msg: 'Job interrupted (browser or extension restarted).', level: 'warn' });
    chrome.storage.local.set({ job: saved, ls_stop: false });
  }
});
