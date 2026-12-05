import * as cheerio from 'cheerio';
import net from 'node:net';
import dns from 'node:dns/promises';
import db from '../db.js';
import {
  scrapeCacheSuccessTtlMs,
  scrapeCacheFailureTtlMs,
  scrapeMaxResponseBytes,
  scrapeTimeoutMs,
} from '../config.js';

/** How many redirect hops to follow before giving up. */
const MAX_REDIRECTS = 3;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Is this IPv4 address somewhere we must never connect?
 *
 * Fail-closed: anything we cannot confidently classify as public is blocked.
 */
function isBlockedIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const octets = parts.map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;

  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 -- "this" network
  if (a === 10) return true; // 10.0.0.0/8 -- private
  if (a === 127) return true; // 127.0.0.0/8 -- loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 -- link-local, incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 -- private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 -- private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 -- CGNAT
  if (a >= 224) return true; // multicast + reserved
  return false;
}

/**
 * Expand an IPv6 literal into its eight 16-bit groups, each normalised to four
 * hex digits so groups can be compared without caring how the address was
 * written (::1 and 0:0:0:0:0:0:0:1 are the same address).
 *
 * @returns {string[]|null} null when the text is not a well-formed IPv6 address
 */
function expandIpv6(ip) {
  const colon = ip.indexOf('::');
  const head = colon === -1 ? ip : ip.slice(0, colon);
  const tail = colon === -1 ? '' : ip.slice(colon + 2);

  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 0) return null;
  // Without '::' the address must already spell out all eight groups.
  if (colon === -1 && missing !== 0) return null;

  const groups = [
    ...headGroups,
    ...new Array(missing).fill('0'),
    ...tailGroups,
  ];
  if (groups.length !== 8) return null;
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.map((g) => g.padStart(4, '0'));
}

/** Does `groups` begin with every group in `prefix`? */
function startsWithGroups(groups, prefix) {
  return prefix.every((p, i) => groups[i] === p);
}

/** Pack two IPv6 groups back into the IPv4 address they carry. */
function groupsToIpv4(high, low) {
  const hi = parseInt(high, 16);
  const lo = parseInt(low, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * IPv6 prefixes whose low 32 bits are an embedded IPv4 address. An attacker
 * can use any of these to smuggle a private IPv4 address past a guard that
 * only inspects dotted-quad text, so each one is classified as IPv4.
 */
const EMBEDDED_IPV4_PREFIXES = [
  ['0000', '0000', '0000', '0000', '0000', 'ffff'], // ::ffff:0:0/96 -- IPv4-mapped
  ['0000', '0000', '0000', '0000', '0000', '0000'], // ::/96 -- IPv4-compatible
  ['0064', 'ff9b', '0000', '0000', '0000', '0000'], // 64:ff9b::/96 -- NAT64
];

function isBlockedIpv6(ip) {
  const groups = expandIpv6(ip.toLowerCase());
  if (!groups) return true; // unclassifiable -- fail closed

  // :: (unspecified) and ::1 (loopback)
  if (groups.every((g) => g === '0000')) return true;
  if (startsWithGroups(groups, ['0000', '0000', '0000', '0000', '0000', '0000', '0001'])) {
    return true;
  }

  for (const prefix of EMBEDDED_IPV4_PREFIXES) {
    if (startsWithGroups(groups, prefix)) {
      return isBlockedIpv4(groupsToIpv4(groups[6], groups[7]));
    }
  }

  // 2002::/16 -- 6to4, which also carries an IPv4 address in groups 1-2.
  if (startsWithGroups(groups, ['2002'])) {
    return isBlockedIpv4(groupsToIpv4(groups[1], groups[2]));
  }

  // expandIpv6 pads every group to exactly four hex digits, so testing the
  // leading digits of group 0 pins down the leading bits exactly. Do NOT write
  // these as /^ff../ etc. -- a group is only four characters long, so a pattern
  // that asks for five can never match and the range silently stops being
  // blocked (that is how fe80::/10 once slipped through).
  if (/^ff/.test(groups[0])) return true; // ff00::/8 -- multicast
  if (/^f[cd]/.test(groups[0])) return true; // fc00::/7 -- unique-local
  if (/^fe[89ab]/.test(groups[0])) return true; // fe80::/10 -- link-local
  if (/^fec/.test(groups[0])) return true; // fec0::/10 -- deprecated site-local
  return false;
}

function isBlockedIp(ip) {
  if (net.isIP(ip) === 4) return isBlockedIpv4(ip);
  if (net.isIP(ip) === 6) return isBlockedIpv6(ip);
  return true; // not an IP at all -- caller resolves it
}

/**
 * Reject a URL that could make the server talk to a private address.
 *
 * The scrapable URL is typed by a guest, so this is the one place where
 * user input drives an outbound request. Without this guard a guest could
 * point the app at 169.254.169.254 (cloud instance metadata) or at a
 * service on the internal network.
 *
 * @param {string} rawUrl
 * @returns {URL} the parsed URL, for building redirect targets
 */
async function assertPublicUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Not a valid URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported protocol ${url.protocol}`);
  }
  if (!url.hostname) {
    throw new Error('URL has no host');
  }

  // A literal address needs no DNS -- check it directly.
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
    if (isBlockedIp(url.hostname.replace(/^\[|\]$/g, ''))) {
      throw new Error('Refusing to scrape a private or reserved address');
    }
    return url;
  }

  // A hostname can resolve to several addresses, and any one of them may be
  // private. Check every one; a single public address is not enough.
  let records;
  try {
    records = await dns.lookup(url.hostname, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`Could not resolve ${url.hostname}: ${err?.code ?? err?.message ?? err}`);
  }
  if (!records.length) {
    throw new Error(`Could not resolve ${url.hostname}`);
  }
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error(`Refusing to scrape ${url.hostname} (resolves to a private address)`);
    }
  }

  // Note: the resolver may return a different address when the connection is
  // actually opened (TOCTOU). Closing that fully needs a custom dispatcher
  // that pins the resolved address; that is a larger change than this fix.
  return url;
}

/**
 * Read a response body up to `scrapeMaxResponseBytes`, then stop.
 *
 * The cap is enforced while streaming rather than after the fact, so a hostile
 * or misconfigured page cannot make the server buffer an unbounded body.
 */
async function readCapped(response) {
  if (!response.body) return ''; // 204 and friends carry no body

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > scrapeMaxResponseBytes) {
    throw new Error(`Response too large (${declared} bytes)`);
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > scrapeMaxResponseBytes) {
        throw new Error(`Response exceeded ${scrapeMaxResponseBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    // Release the connection either way, including on the over-cap throw.
    try {
      await reader.cancel();
    } catch {
      // already closed
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Fetch with redirects followed by hand so every hop is re-validated.
 *
 * `redirect: 'follow'` would let a public URL redirect into a private one,
 * defeating the SSRF check. One deadline is shared across all hops so the
 * total time is bounded rather than `scrapeTimeoutMs` per hop.
 */
async function fetchPage(url, signal, depth = 0) {
  if (depth > MAX_REDIRECTS) {
    throw new Error('Too many redirects');
  }

  const target = await assertPublicUrl(url);

  const response = await fetch(target, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (compatible; GiftListBot/1.0; +https://github.com/DOGE28/gift-list)',
      Accept: 'text/html,application/xhtml+xml',
    },
    redirect: 'manual',
    signal,
  });

  if (REDIRECT_STATUSES.has(response.status)) {
    const location = response.headers.get('location');
    if (!location) {
      throw new Error(`HTTP ${response.status} with no Location header`);
    }
    // `new URL` resolves a relative Location against the current URL.
    return fetchPage(new URL(location, target).toString(), signal, depth + 1);
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return readCapped(response);
}

/**
 * Read a cached row only if it is still inside its TTL.
 *
 * Successes and failures expire on different clocks: a good scrape is worth a
 * week, but a failure was probably transient and should not be sticky. The
 * comparison happens in SQL so the database clock stays authoritative.
 */
function readFreshCache(url) {
  const row = db
    .prepare(
      'SELECT title, price, image_url, success, scraped_at FROM scrape_cache WHERE url = ?'
    )
    .get(url);
  if (!row) return null;

  const ttlSeconds = Math.max(
    1,
    Math.round((row.success ? scrapeCacheSuccessTtlMs : scrapeCacheFailureTtlMs) / 1000)
  );
  const fresh = db
    .prepare(`SELECT datetime('now', ?) < datetime(?) AS ok`)
    .get(`-${ttlSeconds} seconds`, row.scraped_at);
  if (!fresh?.ok) return null; // malformed scraped_at compares as NULL -> stale

  return { title: row.title, price: row.price, imageUrl: row.image_url };
}

/** Last write wins, including for a URL already cached. */
const upsertCache = db.prepare(`
  INSERT INTO scrape_cache (url, title, price, image_url, success)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(url) DO UPDATE SET
    title = excluded.title,
    price = excluded.price,
    image_url = excluded.image_url,
    success = excluded.success,
    scraped_at = datetime('now')
`);

/**
 * Scrape product metadata from a URL.
 * Falls back: JSON-LD Product -> Open Graph -> microdata.
 * Results are cached in the scrape_cache table.
 *
 * Never throws: a scrape that fails, times out, or is refused by the SSRF
 * guard resolves to all-nulls so the caller's request still succeeds.
 *
 * @param {string} url - The product URL to scrape
 * @returns {Promise<{title: string|null, price: string|null, imageUrl: string|null}>}
 */
export async function scrapeMetadata(url) {
  const cached = readFreshCache(url);
  if (cached) {
    return cached;
  }

  try {
    const html = await fetchPage(url, AbortSignal.timeout(scrapeTimeoutMs));
    const $ = cheerio.load(html);

    let title = null;
    let price = null;
    let imageUrl = null;

    // 1. Try JSON-LD Product
    const jsonLdScripts = $('script[type="application/ld+json"]');
    for (const script of jsonLdScripts) {
      try {
        const data = JSON.parse(script.children.text() || '');
        const products = Array.isArray(data) ? data : [data];
        for (const p of products) {
          if (p['@type'] === 'Product' || (p['@type'] && String(p['@type']).includes('Product'))) {
            if (p.name) title = p.name;
            if (p.offers) {
              const offers = Array.isArray(p.offers) ? p.offers : [p.offers];
              for (const o of offers) {
                if (o.price) {
                  price = String(o.price);
                  break;
                }
              }
            }
            if (p.image) {
              const img = Array.isArray(p.image) ? p.image[0] : p.image;
              imageUrl = typeof img === 'string' ? img : null;
            }
            break;
          }
        }
        if (title) break;
      } catch {
        // Invalid JSON, skip
      }
    }

    // 2. Try Open Graph
    if (!title) {
      const ogTitle = $('meta[property="og:title"]').attr('content');
      if (ogTitle) title = ogTitle;
    }
    if (!price) {
      const ogPrice =
        $('meta[property="og:price"]').attr('content') ||
        $('meta[property="product:price:amount"]').attr('content');
      if (ogPrice) price = ogPrice;
    }
    if (!imageUrl) {
      const ogImage = $('meta[property="og:image"]').attr('content');
      if (ogImage) imageUrl = ogImage;
    }

    // 3. Try microdata
    if (!title) {
      const microTitle = $('[itemtype*="Product"] [itemprop="name"]').text().trim();
      if (microTitle) title = microTitle;
    }
    if (!price) {
      const microPrice = $('[itemtype*="Product"] [itemprop="price"]').text().trim();
      if (microPrice) price = microPrice;
    }
    if (!imageUrl) {
      const microImage = $('[itemtype*="Product"] [itemprop="image"]').attr('content')
        || $('[itemtype*="Product"] [itemprop="image"]').attr('src');
      if (microImage) imageUrl = microImage;
    }

    // 4. Fallback to page title
    if (!title) {
      title = $('title').text().trim() || null;
    }

    upsertCache.run(url, title, price, imageUrl, 1);

    return { title, price, imageUrl };
  } catch (err) {
    console.error(`Scrape failed for ${url}: ${err.message}`);
    // Cache the failure with success = 0 so it is retried on the short
    // failure TTL instead of poisoning the URL for a week.
    upsertCache.run(url, null, null, null, 0);
    return { title: null, price: null, imageUrl: null };
  }
}
