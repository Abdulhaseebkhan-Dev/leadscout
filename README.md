# LeadScout – Business Scraper (Chrome / Edge / Brave, Manifest V3)

Collects business leads from **Yelp**, **Google Maps** and **company websites** into a local dashboard.
All data stays in your browser (`chrome.storage.local`). Nothing is sent to any server.

## Install
1. Unzip this folder.
2. Open `chrome://extensions` → turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `leadscout` folder.
4. Click the LeadScout toolbar icon → the dashboard opens in a tab.
5. Enter a license key (below).

## License keys (hard-coded in `lib/license.js`)
| Key | Plan |
|---|---|
| `LS-TRIAL-7D4K-92QX` | Trial – 7 days from activation |
| `LS-PRO-8F3A-K29D-71ZP` | Pro – lifetime |
| `LS-PRO-5T6M-W44C-0LQ8` | Pro – lifetime |
| `LS-AGENCY-X92B-4NQ7-T5HD` | Agency – lifetime |
| `LS-YEAR-2026-M7C3-PD81` | Pro – 1 year (key expires 2027-12-31) |

Add/remove keys in the `KEYS` object at the top of `lib/license.js`, then reload the extension.
Client-side keys can be read by anyone who unpacks the extension – this is a simple gate, not DRM.
For real enforcement, validate keys against a server.

## Using it
**Scraper tab** – tick sources, enter *keyword* + *location*, set max results, press **Start**.
- **Yelp / Google Maps** open a separate browser window (leave it open while running). If a site asks you to
  verify you're human, solve it in that window – scraping resumes automatically.
- **Websites** discovers business sites via search (keyword + location), then reads each site's meta data,
  schema.org (JSON-LD), `tel:` links, `<address>` blocks and its contact page. You can also paste your own
  list of URLs.
- **Deep details** (on by default) opens each listing for phone / address / website. Turn off for speed.

**Data tab** – search, filter, sort, select rows, delete, and export:
**Copy** (tab-separated, pastes straight into Excel/Sheets), **CSV**, **XLSX**.
If rows are selected only those are exported; otherwise everything matching the current filter.

**Overview tab** – totals, per-source counts, phone/website coverage, 14-day activity, top categories, job history.

## Fields
| Column | Yelp | Google Maps | Websites |
|---|---|---|---|
| Business Name | listing name | listing name | schema name / og:site_name / title |
| Phone Number | business page | listing / place page | tel: link, schema, page text |
| Category / Service | Yelp categories | Maps category | schema type, else your keyword |
| Business Link | Yelp page | Maps place URL | the page scraped |
| Address / Area | address (or neighbourhood) | address | schema / `<address>` |
| Site Link | business's own website | business's own website | site root |

## Maintenance notes
- Yelp and Google change their page markup from time to time. All page selectors live in `lib/inject.js`
  (each extractor has fallbacks) – that is the only file to touch if a field stops filling in.
- Scraping Yelp and Google Maps is against their Terms of Service. The extension runs in your own browser
  at a human-like pace; use it at your own discretion and keep volumes reasonable.
