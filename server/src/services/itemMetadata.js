import { validateUrl, parseScrapedPrice, MAX_TITLE } from '../util.js';
import { scrapeMetadata } from './scraper.js';

/**
 * Trim a *scraped* title, or return null if it is unusable.
 *
 * Unlike `cleanText` this truncates instead of throwing: the title came from a
 * third-party page the user never typed, so rejecting the whole request over
 * its length would be the wrong response.
 */
function scrapeTitle(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_TITLE);
}

/**
 * Fill in item fields that the user left blank from a product page.
 *
 * The caller has already validated the values it supplies, so only the
 * *scraped* parts are sanitized here -- and never by throwing. A scrape that
 * fails, times out, or returns garbage must cost the user nothing: they keep
 * whatever they typed by hand and the request succeeds.
 *
 * @param {{title?: string|null, price?: number|null, url?: string|null}} input
 *        Already-validated user input. `url` is the only field that triggers a
 *        network call; without one this resolves immediately.
 * @returns {Promise<{title: string|null, price: number|null, imageUrl: string|null}>}
 */
export async function applyScrapedMetadata({ title = null, price = null, url = null }) {
  const result = {
    title: title ?? null,
    price: price ?? null,
    imageUrl: null,
  };

  if (!url) return result;

  try {
    const scraped = await scrapeMetadata(url);

    // Only fill gaps -- never overwrite what the user supplied.
    const scrapedTitle = scrapeTitle(scraped?.title);
    if (!result.title && scrapedTitle) {
      result.title = scrapedTitle;
    }

    if (result.price === null) {
      const scrapedPrice = parseScrapedPrice(scraped?.price);
      if (scrapedPrice !== null) {
        result.price = scrapedPrice;
      }
    }

    // Metadata comes from a third party, so `javascript:` and friends are
    // possible; only store an http(s) image URL.
    const imageUrl = scraped?.imageUrl;
    if (typeof imageUrl === 'string' && validateUrl(imageUrl)) {
      result.imageUrl = imageUrl.trim();
    }
  } catch (err) {
    console.error(`Item metadata scrape failed for ${url}:`, err?.message ?? err);
  }

  return result;
}