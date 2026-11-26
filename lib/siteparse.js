/* Website meta-data / details parsing + search-result parsing (regex based, no DOM needed). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./common.js'));
  else root.LSSite = factory(root.LSCommon);
})(typeof self !== 'undefined' ? self : this, function (C) {
  function decodeEntities(s) {
    return String(s || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
      e = e.toLowerCase();
      if (e === 'amp') return '&';
      if (e === 'lt') return '<';
      if (e === 'gt') return '>';
      if (e === 'quot') return '"';
      if (e === 'apos') return "'";
      if (e === 'nbsp') return ' ';
      try {
        const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return isNaN(n) ? m : String.fromCodePoint(n);
      } catch (err) {
        return m;
      }
    });
  }

  function textOf(html) {
    return decodeEntities(
      String(html || '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
    ).replace(/\s+/g, ' ').trim();
  }

  function metaContent(html, key) {
    const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp('<meta[^>]+(?:name|property)\\s*=\\s*["\']' + k + '["\'][^>]*?content\\s*=\\s*["\']([^"\']*)["\']', 'i');
    const re2 = new RegExp('<meta[^>]+content\\s*=\\s*["\']([^"\']*)["\'][^>]*?(?:name|property)\\s*=\\s*["\']' + k + '["\']', 'i');
    const m = html.match(re1) || html.match(re2);
    return m ? decodeEntities(m[1]).trim() : '';
  }

  function titleOf(html) {
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
  }

  function jsonLdNodes(html) {
    const out = [];
    function collect(j) {
      if (Array.isArray(j)) j.forEach(collect);
      else if (j && typeof j === 'object') {
        out.push(j);
        if (j['@graph']) collect(j['@graph']);
      }
    }
    const re = /<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      const txt = m[1].trim();
      try {
        collect(JSON.parse(txt));
      } catch (e) {
        try {
          collect(JSON.parse(txt.replace(/[\u0000-\u001f]+/g, ' ')));
        } catch (e2) { /* ignore broken JSON-LD */ }
      }
    }
    return out;
  }

  const SKIP_TYPES = /^(WebSite|WebPage|BreadcrumbList|ImageObject|SearchAction|ListItem|ItemList|Article|BlogPosting|NewsArticle|Person|Review|Offer|Product|FAQPage|Question|Answer|CollectionPage|AboutPage|ContactPage|SiteNavigationElement|WPHeader|WPFooter|WPSideBar|ReadAction|Rating|AggregateRating|OpeningHoursSpecification|GeoCoordinates|PostalAddress|ContactPoint|Place)$/;
  const GENERIC_TYPES = /^(Organization|LocalBusiness|Corporation|Thing|Store|ProfessionalService|Service)$/;

  const typesOf = (n) => [].concat(n['@type'] || []).map(String);

  function pickBusiness(nodes) {
    const cands = nodes.filter((n) => {
      const t = typesOf(n);
      return t.length && !t.every((x) => SKIP_TYPES.test(x));
    });
    return (
      cands.find((n) => n.telephone && n.address) ||
      cands.find((n) => n.telephone || n.address) ||
      cands.find((n) => typesOf(n).some((t) => /Organization|Business/.test(t))) ||
      cands[0] ||
      null
    );
  }

  function fmtAddress(a) {
    if (!a) return '';
    if (typeof a === 'string') return C.clean(decodeEntities(a));
    if (Array.isArray(a)) return fmtAddress(a[0]);
    if (typeof a === 'object') {
      const country = typeof a.addressCountry === 'object' ? a.addressCountry.name : a.addressCountry;
      return C.clean(
        [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, country]
          .filter(Boolean)
          .map((x) => decodeEntities(String(x)))
          .join(', ')
      );
    }
    return '';
  }

  function humanizeType(types) {
    for (const t of types) {
      const name = String(t).split('/').pop();
      if (SKIP_TYPES.test(name) || GENERIC_TYPES.test(name)) continue;
      return name.replace(/([a-z])([A-Z])/g, '$1 $2');
    }
    return '';
  }

  const PH = '(?:\\+?\\d{1,3}[\\s.\\-]?)?(?:\\(\\d{2,4}\\)[\\s.\\-]?|\\d{2,4}[\\s.\\-])\\d{3,4}[\\s.\\-]\\d{3,4}';

  function findPhones(html, ld) {
    const found = [];
    const add = (p) => {
      const c = C.cleanPhone(p);
      if (c && !found.includes(c)) found.push(c);
    };
    const reTel = /href\s*=\s*["']tel:([^"']+)["']/gi;
    let m;
    while ((m = reTel.exec(html))) {
      let v = m[1];
      try { v = decodeURIComponent(v); } catch (e) { /* keep raw */ }
      add(v);
    }
    if (ld && ld.telephone) add(Array.isArray(ld.telephone) ? ld.telephone[0] : ld.telephone);
    if (ld && ld.contactPoint) {
      const cp = [].concat(ld.contactPoint);
      cp.forEach((c) => c && c.telephone && add(c.telephone));
    }
    if (!found.length) {
      const text = textOf(html);
      const kw = text.match(new RegExp('(?:phone|tel|call|mobile|whatsapp|contact)[^0-9+(]{0,25}(' + PH + ')', 'i'));
      if (kw) add(kw[1]);
      if (!found.length) {
        const bare = text.match(new RegExp('(?<![\\d.])(' + PH + ')(?!\\d)'));
        if (bare) add(bare[1]);
      }
    }
    return found;
  }

  function nameFromTitle(title) {
    const parts = String(title || '').split(/\s+[|\-–—•·:]\s+/).map((s) => s.trim()).filter(Boolean);
    return parts.find((p) => !/^(home|homepage|welcome|official (web)?site|index)$/i.test(p)) || parts[0] || '';
  }

  /**
   * Parse one web page.
   * @returns {{name,phone,category,bizLink,address,siteLink,description}}
   */
  function parseSiteHtml(html, pageUrl, fallbackCategory) {
    html = String(html || '').slice(0, 1500000);
    const nodes = jsonLdNodes(html);
    const biz = pickBusiness(nodes);
    const origin = (() => { try { return new URL(pageUrl).origin; } catch (e) { return pageUrl; } })();

    let name = (biz && biz.name && decodeEntities(String(biz.name))) || '';
    if (!name) name = metaContent(html, 'og:site_name');
    if (!name) name = nameFromTitle(titleOf(html)) || metaContent(html, 'og:title');

    let address = biz ? fmtAddress(biz.address) : '';
    if (!address) {
      const am = html.match(/<address[^>]*>([\s\S]*?)<\/address>/i);
      if (am) {
        const t = textOf(am[1]);
        if (t.length > 5 && t.length < 220) address = t;
      }
    }
    if (!address) {
      const sa = metaContent(html, 'business:contact_data:street_address');
      if (sa) {
        address = [sa, metaContent(html, 'business:contact_data:locality'), metaContent(html, 'business:contact_data:region'), metaContent(html, 'business:contact_data:postal_code')].filter(Boolean).join(', ');
      }
    }

    const phones = findPhones(html, biz);
    const category = (biz && humanizeType(typesOf(biz))) || fallbackCategory || '';

    return {
      name: C.clean(name),
      phone: phones[0] || '',
      category: C.clean(category),
      bizLink: pageUrl,
      address: C.clean(address),
      siteLink: origin,
      description: C.clean(metaContent(html, 'description') || metaContent(html, 'og:description')),
    };
  }

  function findContactLink(html, baseUrl) {
    const re = /<a\s[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
    let m;
    let base;
    try { base = new URL(baseUrl); } catch (e) { return ''; }
    while ((m = re.exec(html))) {
      const href = decodeEntities(m[1]);
      const label = textOf(m[2]);
      if (!/contact/i.test(href) && !/^contact( us)?$/i.test(label)) continue;
      if (/^(mailto|tel|javascript):/i.test(href)) continue;
      try {
        const u = new URL(href, base);
        if (u.hostname === base.hostname && u.pathname !== base.pathname) return u.href;
      } catch (e) { /* skip */ }
    }
    return '';
  }

  /* ---- search-engine result parsing (site discovery) ---- */
  function decodeBingUrl(u) {
    try {
      const x = new URL(u);
      if (/(^|\.)bing\.com$/.test(x.hostname) && x.pathname.startsWith('/ck/')) {
        let v = x.searchParams.get('u') || '';
        if (v.startsWith('a1')) v = v.slice(2);
        v = v.replace(/-/g, '+').replace(/_/g, '/');
        while (v.length % 4) v += '=';
        return atob(v);
      }
      return u;
    } catch (e) {
      return u;
    }
  }

  function parseBing(html) {
    const out = [];
    const re = /<li[^>]+class="[^"]*\bb_algo\b[^"]*"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"/gi;
    let m;
    while ((m = re.exec(html))) out.push(decodeBingUrl(decodeEntities(m[1])));
    return out.filter((u) => /^https?:\/\//i.test(u));
  }

  function parseDdg(html) {
    const out = [];
    const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*?href="([^"]+)"/gi;
    let m;
    while ((m = re.exec(html))) {
      let href = decodeEntities(m[1]);
      if (href.startsWith('//')) href = 'https:' + href;
      try {
        const x = new URL(href);
        const real = x.searchParams.get('uddg');
        out.push(real ? decodeURIComponent(real) : href);
      } catch (e) { /* skip */ }
    }
    return out.filter((u) => /^https?:\/\//i.test(u));
  }

  const BLOCKED = /(^|\.)(yelp\.|facebook\.|instagram\.|tripadvisor\.|yellowpages\.|mapquest\.|linkedin\.|twitter\.|x\.com$|youtube\.|bbb\.org|angi\.com|angieslist\.|thumbtack\.|groupon\.|wikipedia\.|pinterest\.|reddit\.|indeed\.|glassdoor\.|foursquare\.|nextdoor\.|manta\.com|superpages\.|zocdoc\.|healthgrades\.|google\.|bing\.|duckduckgo\.|apple\.com|amazon\.|tiktok\.|quora\.|medium\.com|crunchbase\.|zoominfo\.|dnb\.com|opentable\.|ubereats\.|doordash\.|grubhub\.|trustpilot\.|clutch\.co|birdeye\.|chamberofcommerce\.|citysearch\.|whitepages\.|bizapedia\.|houzz\.|porch\.com|homeadvisor\.|fixr\.|expertise\.com|nextdoor\.|justdial\.|olx\.|daraz\.)/i;

  function isBlockedHost(host) {
    return BLOCKED.test(host || '');
  }

  return {
    decodeEntities, textOf, metaContent, titleOf, jsonLdNodes, pickBusiness,
    parseSiteHtml, findContactLink, parseBing, parseDdg, decodeBingUrl, isBlockedHost, findPhones,
  };
});
