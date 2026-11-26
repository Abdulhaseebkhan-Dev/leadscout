/* Shared helpers: record schema, cleaning, de-duplication, CSV / TSV builders. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LSCommon = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const FIELDS = [
    { key: 'name', label: 'Business Name' },
    { key: 'phone', label: 'Phone Number' },
    { key: 'category', label: 'Business Category/Service' },
    { key: 'bizLink', label: 'Business Link' },
    { key: 'address', label: 'Address/Area' },
    { key: 'siteLink', label: 'Site Link' },
  ];
  const EXTRA = [
    { key: 'source', label: 'Source' },
    { key: 'keyword', label: 'Keyword' },
    { key: 'location', label: 'Location' },
    { key: 'scrapedAt', label: 'Scraped At' },
  ];
  const SOURCE_LABEL = { yelp: 'Yelp', maps: 'Google Maps', site: 'Website' };

  function clean(s) {
    return String(s == null ? '' : s)
      .replace(/[-]/g, '') // icon glyphs Google Maps injects into innerText
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanPhone(s) {
    s = clean(s).replace(/^tel:/i, '');
    s = s.replace(/[^\d+()\-.\s]/g, '').replace(/\s+/g, ' ').trim();
    const digits = s.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return '';
    if (/^\d{4}[-.]\d{2}[-.]\d{2}$/.test(s)) return ''; // looks like a date
    return s;
  }

  function normUrl(u) {
    if (!u) return '';
    try {
      const x = new URL(String(u).trim());
      if (!/^https?:$/.test(x.protocol)) return '';
      return x.href;
    } catch (e) {
      return '';
    }
  }

  function stripTracking(u) {
    try {
      const x = new URL(u);
      [...x.searchParams.keys()].forEach((k) => {
        if (/^(utm_|fbclid|gclid|msclkid|mc_|ref$|y_source)/i.test(k)) x.searchParams.delete(k);
      });
      let out = x.href;
      if (out.endsWith('?')) out = out.slice(0, -1);
      return out;
    } catch (e) {
      return u;
    }
  }

  function hostOf(u) {
    try {
      return new URL(u).hostname.replace(/^www\./, '').toLowerCase();
    } catch (e) {
      return '';
    }
  }

  function dedupeKey(r) {
    const src = r.source || '';
    if (src === 'site') {
      const h = hostOf(r.siteLink || r.bizLink);
      if (h) return 'site|' + h;
    }
    if (r.bizLink) return src + '|' + r.bizLink.split('?')[0].replace(/\/$/, '').toLowerCase();
    return src + '|' + clean(r.name).toLowerCase() + '|' + String(r.phone || '').replace(/\D/g, '');
  }

  function uid() {
    return Math.random().toString(36).slice(2, 8) + Date.now().toString(36);
  }

  function normalizeRecord(r, ctx) {
    ctx = ctx || {};
    return {
      id: r.id || uid(),
      name: clean(r.name),
      phone: cleanPhone(r.phone),
      category: clean(r.category),
      bizLink: normUrl(r.bizLink) ? stripTracking(normUrl(r.bizLink)) : '',
      address: clean(r.address),
      siteLink: normUrl(r.siteLink) ? stripTracking(normUrl(r.siteLink)) : '',
      source: r.source || ctx.source || '',
      keyword: clean(r.keyword || ctx.keyword),
      location: clean(r.location || ctx.location),
      scrapedAt: r.scrapedAt || new Date().toISOString(),
    };
  }

  function toRows(records, includeExtra) {
    const cols = includeExtra ? FIELDS.concat(EXTRA) : FIELDS;
    const header = cols.map((c) => c.label);
    const rows = records.map((r) =>
      cols.map((c) => {
        if (c.key === 'source') return SOURCE_LABEL[r.source] || r.source || '';
        return r[c.key] == null ? '' : String(r[c.key]);
      })
    );
    return { header, rows, cols };
  }

  function csvCell(v, key) {
    let s = String(v == null ? '' : v);
    // Guard against spreadsheet formula injection (phones legitimately start with "+")
    if (key !== 'phone' && /^[=+\-@]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCSV(records, includeExtra) {
    const { header, rows, cols } = toRows(records, includeExtra);
    const lines = [header.map((h) => csvCell(h, 'h')).join(',')];
    rows.forEach((r) => lines.push(r.map((v, i) => csvCell(v, cols[i].key)).join(',')));
    return '﻿' + lines.join('\r\n');
  }

  function toTSV(records, includeExtra) {
    const { header, rows } = toRows(records, includeExtra);
    const f = (v) => String(v).replace(/[\t\r\n]+/g, ' ');
    return [header.map(f).join('\t')].concat(rows.map((r) => r.map(f).join('\t'))).join('\n');
  }

  return {
    FIELDS, EXTRA, SOURCE_LABEL,
    clean, cleanPhone, normUrl, stripTracking, hostOf,
    dedupeKey, normalizeRecord, uid, toRows, toCSV, toTSV,
  };
});
