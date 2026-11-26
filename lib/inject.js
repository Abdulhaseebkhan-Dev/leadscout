/*
 * Functions that run INSIDE the Yelp / Google Maps pages (via chrome.scripting.executeScript).
 * Each function must be fully self-contained: it cannot reference anything outside its own body.
 *
 * Yelp and Google change their markup regularly. Every extractor below has several fallbacks,
 * and all selectors live in this one file so they are easy to adjust.
 */
const INJECT = {};

/* ------------------------------------------------------------------ Google Maps: results list */
INJECT.mapsCollect = async function (opts) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const stopped = async () => {
    try { return (await chrome.storage.local.get('ls_stop')).ls_stop === true; } catch (e) { return false; }
  };
  const send = (m) => { try { chrome.runtime.sendMessage(m); } catch (e) { /* ignore */ } };
  const strip = (s) => String(s || '').replace(/[-]/g, '').replace(/\s+/g, ' ').trim();

  let feed = null;
  for (let i = 0; i < 60 && !feed; i++) {
    feed = document.querySelector('div[role="feed"]');
    if (!feed && /consent\.google|\/sorry\//.test(location.href)) return { blocked: true, reason: 'Google is showing a consent / verification page.' };
    if (!feed) await sleep(500);
  }
  if (!feed) return { ok: false, error: 'Could not find the results list on Google Maps (no results, or the page layout changed).' };

  const phoneOnly = /^\+?[\d\s().\-]{7,}$/;
  const skipLine = /^(open|closed|closes|opens|temporarily|permanently|24 hours|dine-in|takeaway|delivery|no reviews|sponsored|ad$)/i;

  function parseCard(a) {
    const card = a.closest('.Nv2PK') || a.parentElement || a;
    const name = strip(a.getAttribute('aria-label'));
    const lines = String(card.innerText || '').split('\n').map(strip).filter(Boolean);
    let phone = '', category = '', address = '';
    for (const line of lines) {
      if (line === name) continue;
      const segs = line.split(/\s*[·⋅•]\s*/).map(strip).filter(Boolean);
      for (const s of segs) {
        if (!phone && phoneOnly.test(s) && s.replace(/\D/g, '').length >= 7) phone = s;
      }
      if (category) continue;
      if (segs.length >= 2 && !skipLine.test(segs[0]) && !/\d/.test(segs[0]) && !/^\$+$/.test(segs[0])) {
        category = segs[0];
        address = segs.slice(1).filter((s) => !/^\$+/.test(s) && !skipLine.test(s) && !(phoneOnly.test(s) && s.replace(/\D/g, '').length >= 7)).join(', ');
      }
    }
    const web = card.querySelector('a[data-value="Website"]');
    return { name, phone, category, address, website: web ? web.href : '' };
  }

  const items = new Map();
  function harvest() {
    let added = 0;
    feed.querySelectorAll('a[href*="/maps/place/"]').forEach((a) => {
      const link = (a.href || '').split('?')[0];
      if (!link || items.has(link)) return;
      const it = parseCard(a);
      if (!it.name) return;
      it.link = link;
      items.set(link, it);
      added++;
    });
    return added;
  }

  let stagnant = 0;
  harvest();
  send({ type: 'progress', source: 'maps', found: items.size });
  while (items.size < opts.max && stagnant < 5) {
    if (await stopped()) break;
    if (/reached the end of the list/i.test(feed.innerText || '')) break;
    feed.scrollTo(0, feed.scrollHeight);
    await sleep(1300 + Math.random() * 900);
    const n = harvest();
    send({ type: 'progress', source: 'maps', found: items.size });
    stagnant = n === 0 ? stagnant + 1 : 0;
  }
  return { ok: true, items: [...items.values()].slice(0, opts.max) };
};

/* ------------------------------------------------------------------ Google Maps: one place page */
INJECT.mapsDetail = async function () {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const strip = (s) => String(s || '').replace(/[-]/g, '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 30; i++) {
    if (document.querySelector('h1') && document.querySelector('[data-item-id]')) break;
    if (/consent\.google|\/sorry\//.test(location.href)) return { blocked: true };
    await sleep(400);
  }
  const q = (s) => document.querySelector(s);
  const lab = (el, re) => strip((el && (el.getAttribute('aria-label') || el.innerText)) || '').replace(re, '').trim();
  const addrEl = q('button[data-item-id="address"]');
  const phoneEl = q('button[data-item-id^="phone"]');
  const webEl = q('a[data-item-id="authority"]');
  const catEl = q('button[jsaction*="category"]');
  const h1 = q('h1');
  return {
    ok: true,
    name: strip(h1 && h1.innerText),
    address: lab(addrEl, /^Address:\s*/i),
    phone: lab(phoneEl, /^Phone:\s*/i),
    website: webEl ? webEl.href : '',
    category: strip(catEl && catEl.innerText),
  };
};

/* ------------------------------------------------------------------ Yelp: one search-results page */
INJECT.yelpPage = async function () {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const strip = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const blocked = () =>
    /captcha|unusual traffic|are you a robot|access denied|just a moment/i.test(document.title) ||
    !!document.querySelector('iframe[src*="captcha"], #px-captcha, [id*="captcha"]');

  for (let i = 0; i < 30; i++) {
    if (document.querySelector('a[href^="/biz/"]')) break;
    if (blocked()) return { blocked: true };
    await sleep(500);
  }
  if (!document.querySelector('a[href^="/biz/"]')) {
    return blocked() ? { blocked: true } : { ok: true, items: [], hasNext: false };
  }
  window.scrollTo(0, document.body.scrollHeight);
  await sleep(700);

  const out = new Map();
  const keyOf = (href) => {
    try { return new URL(href, location.origin).pathname.replace(/\/$/, ''); } catch (e) { return ''; }
  };
  const put = (path, fields) => {
    if (!path || !path.startsWith('/biz/')) return;
    const cur = out.get(path) || { link: 'https://www.yelp.com' + path, name: '', phone: '', category: '', address: '', area: '' };
    for (const k of Object.keys(fields)) if (fields[k] && !cur[k]) cur[k] = fields[k];
    out.set(path, cur);
  };

  // 1) Structured data embedded in the page (most complete when present)
  try {
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 60) return;
      if (Array.isArray(o)) { o.forEach((x) => walk(x, depth + 1)); return; }
      const b = o.searchResultBusiness;
      if (b && typeof b === 'object' && b.name && !b.isAd && !b.renderAdInfo) {
        const path = keyOf(b.businessUrl || '');
        const cats = (b.categories || []).map((c) => (c && (c.title || c.name)) || c).filter((x) => typeof x === 'string');
        const hoods = Array.isArray(b.neighborhoods) ? b.neighborhoods.join(', ') : strip(b.neighborhoods || '');
        put(path, {
          name: strip(b.name),
          phone: strip(b.phone),
          category: cats.join(', '),
          address: strip(b.formattedAddress || b.address || ''),
          area: hoods,
        });
      }
      for (const k of Object.keys(o)) walk(o[k], depth + 1);
    };
    document.querySelectorAll('script[type="application/json"]').forEach((s) => {
      let t = (s.textContent || '').trim();
      if (!t || t.length > 6000000) return;
      t = t.replace(/^<!--/, '').replace(/-->$/, '');
      try { walk(JSON.parse(t), 0); } catch (e) { /* not our JSON */ }
    });
  } catch (e) { /* ignore */ }

  // 2) Visible cards (fallback / fills gaps)
  document.querySelectorAll('a[href^="/biz/"]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (href.includes('/adredir')) return;
    const text = strip(a.innerText).replace(/^\d+\.\s*/, '');
    if (!text || /^(\d+(\.\d+)?\s*)?(more|reviews?|\(\d+.*\))$/i.test(text) || /^\d+ reviews?$/i.test(text)) return;
    const path = keyOf(href);
    const card = a.closest('[data-testid="serp-ia-card"], li') || a.parentElement;
    const cats = card ? [...card.querySelectorAll('a[href*="cflt="]')].map((x) => strip(x.innerText)).filter(Boolean) : [];
    put(path, { name: text, category: [...new Set(cats)].join(', ') });
  });

  const items = [...out.values()].filter((x) => x.name);
  const next = document.querySelector('a[aria-label^="Next"], a.next-link, a[href*="start="][aria-label*="Next"]');
  return { ok: true, items, hasNext: !!next };
};

/* ------------------------------------------------------------------ Yelp: one business page */
INJECT.yelpDetail = async function () {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const strip = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 25; i++) {
    if (document.querySelector('h1')) break;
    if (/captcha|unusual traffic|are you a robot|access denied|just a moment/i.test(document.title)) return { blocked: true };
    await sleep(400);
  }
  await sleep(500);
  const res = { ok: true, name: '', phone: '', address: '', website: '', category: '' };

  document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
    try {
      const j = JSON.parse(s.textContent);
      const arr = Array.isArray(j) ? j : j['@graph'] || [j];
      arr.forEach((n) => {
        if (!n || typeof n !== 'object') return;
        const t = [].concat(n['@type'] || []).join(',');
        if (n.telephone || /Business|Restaurant|Store|Service|Salon|Dentist|Physician|Contractor|Shop|Gym|Hotel|Bar|Cafe|Spa/i.test(t)) {
          if (!res.phone && n.telephone) res.phone = strip(n.telephone);
          const a = n.address;
          if (!res.address && a && typeof a === 'object') {
            res.address = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode].filter(Boolean).join(', ');
          }
          if (!res.name && n.name) res.name = strip(n.name);
        }
      });
    } catch (e) { /* ignore */ }
  });

  const redir = document.querySelector('a[href*="biz_redir"]');
  if (redir) {
    try { res.website = new URL(redir.href).searchParams.get('url') || ''; } catch (e) { /* ignore */ }
  }
  if (!res.phone) {
    const ps = [...document.querySelectorAll('p')];
    const i = ps.findIndex((p) => /^phone number$/i.test(strip(p.innerText)));
    if (i >= 0 && ps[i + 1]) res.phone = strip(ps[i + 1].innerText);
  }
  if (!res.address) {
    const a = document.querySelector('address');
    if (a) res.address = strip(String(a.innerText || '').replace(/\n+/g, ', '));
  }
  const cats = [...document.querySelectorAll('a[href*="cflt="]')].map((a) => strip(a.innerText)).filter(Boolean);
  res.category = [...new Set(cats)].slice(0, 3).join(', ');
  if (!res.name) {
    const h = document.querySelector('h1');
    res.name = strip(h && h.innerText);
  }
  return res;
};

if (typeof module === 'object' && module.exports) module.exports = INJECT;
