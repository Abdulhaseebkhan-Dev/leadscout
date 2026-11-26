/*
 * License handling (client-side, hard-coded keys).
 *
 * To add / remove keys, edit KEYS below. Format:
 *   'KEY-STRING': { plan: 'Name', days: N | null, expires: 'YYYY-MM-DD' | null }
 *   - days    : validity window counted from the moment the key is activated (null = no limit)
 *   - expires : hard calendar cut-off for the key itself (null = never)
 *
 * NOTE: keys that ship inside an extension can always be read by anyone who unpacks it.
 * This is a simple gate, not real DRM. For real enforcement, validate keys on a server.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LSLicense = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const KEYS = {
    'LS-TRIAL-7D4K-92QX': { plan: 'Trial (7 days)', days: 7, expires: null },
    'LS-PRO-8F3A-K29D-71ZP': { plan: 'Pro', days: null, expires: null },
    'LS-PRO-5T6M-W44C-0LQ8': { plan: 'Pro', days: null, expires: null },
    'LS-AGENCY-X92B-4NQ7-T5HD': { plan: 'Agency', days: null, expires: null },
    'LS-YEAR-2026-M7C3-PD81': { plan: 'Pro (1 year)', days: 365, expires: '2027-12-31' },
  };
  const DAY = 86400000;

  function normalizeKey(k) {
    return String(k || '').trim().toUpperCase().replace(/\s+/g, '');
  }

  // Returns { ok, license } or { ok:false, error }
  function activate(rawKey, now) {
    const key = normalizeKey(rawKey);
    if (!key) return { ok: false, error: 'Enter your license key.' };
    const entry = KEYS[key];
    if (!entry) return { ok: false, error: 'That license key is not valid.' };
    if (entry.expires && now > Date.parse(entry.expires + 'T23:59:59Z')) {
      return { ok: false, error: 'That license key has expired.' };
    }
    const license = {
      key,
      plan: entry.plan,
      activatedAt: now,
      expiresAt: entry.days ? now + entry.days * DAY : null,
    };
    if (entry.expires) {
      const hard = Date.parse(entry.expires + 'T23:59:59Z');
      license.expiresAt = license.expiresAt ? Math.min(license.expiresAt, hard) : hard;
    }
    return { ok: true, license };
  }

  // Re-validates a stored license. Returns { valid, reason, license }
  function check(license, now) {
    now = now || Date.now();
    if (!license || !license.key) return { valid: false, reason: 'No license key activated.', license: null };
    const entry = KEYS[normalizeKey(license.key)];
    if (!entry) return { valid: false, reason: 'This license key is no longer valid.', license };
    if (license.expiresAt && now > license.expiresAt) {
      return { valid: false, reason: 'Your license expired on ' + new Date(license.expiresAt).toLocaleDateString() + '.', license };
    }
    return { valid: true, reason: '', license };
  }

  function maskKey(k) {
    const p = String(k || '').split('-');
    if (p.length < 3) return k;
    return p[0] + '-' + p[1] + '-••••-' + p[p.length - 1];
  }

  return { KEYS, normalizeKey, activate, check, maskKey };
});
