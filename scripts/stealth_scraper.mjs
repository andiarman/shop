// CekHarga ID — Playwright Stealth Pre-Scraper -> Cloudflare KV (Zero Git Commit)

import { chromium } from "playwright-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";

chromium.use(StealthPlugin());

const DEFAULT_KEYWORDS = [
  "Anker Soundcore R50i",
  "Logitech G304 Lightspeed",
  "Samsung Galaxy A55 256GB",
  "Sony WH-1000XM5",
  "Apple iPhone 15 128GB"
];

const CF_TOKEN = process.env.CLOUDFLARE_API_TOKEN || "";
const CF_ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID || "";
const CF_KV_ID = process.env.CLOUDFLARE_KV_NAMESPACE_ID || "";

function parseIdr(str) {
  const digits = String(str || "").replace(/[^\d]/g, "");
  return parseInt(digits, 10) || 0;
}

async function putKvValue(key, valueObj, ttlSeconds = 21600) {
  if (!CF_TOKEN || !CF_ACCOUNT || !CF_KV_ID) {
    console.log(`[DRY-RUN] Would write KV key=${key} items=${valueObj.length}`);
    return;
  }
  const url =
    `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}` +
    `/storage/kv/namespaces/${CF_KV_ID}/values/${encodeURIComponent(key)}?expiration_ttl=${ttlSeconds}`;

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "Authorization": `Bearer ${CF_TOKEN}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(valueObj)
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    console.warn(`KV PUT failed for ${key}: HTTP ${res.status} ${err}`);
  } else {
    console.log(`Synced KV key=${key} (${valueObj.length} items)`);
  }
}

async function scrapeTokopediaPage(page, query) {
  const url = `https://www.tokopedia.com/search?st=product&q=${encodeURIComponent(query)}&ob=3`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForTimeout(2500);

  return await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('[data-testid="divProductWrapper"], a[data-testid="lnkProductContainer"]'));
    const out = [];
    for (const card of cards.slice(0, 12)) {
      const linkEl = card.tagName === "A" ? card : card.querySelector("a");
      const href = linkEl?.href || "";
      const title = card.querySelector('[data-testid="spnSRPProdName"], span')?.textContent?.trim() || "";
      const priceText = card.querySelector('[data-testid="spnSRPProdPrice"]')?.textContent?.trim() || "";
      const shopLoc = card.querySelector('[data-testid="spnSRPProdTabShopLoc"]')?.textContent?.trim() || "";
      if (title && priceText && href) {
        out.push({ title, priceText, href, shopLoc });
      }
    }
    return out;
  });
}

async function main() {
  const custom = (process.env.CUSTOM_KEYWORDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const keywords = custom.length > 0 ? custom : DEFAULT_KEYWORDS;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    locale: "id-ID",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  });

  const page = await context.newPage();

  for (const kw of keywords) {
    const normQ = kw.toLowerCase().replace(/\s+/g, " ").trim();
    const collected = [];

    try {
      const rows = await scrapeTokopediaPage(page, kw);
      rows.forEach((r, idx) => {
        const price = parseIdr(r.priceText);
        if (price > 0) {
          collected.push({
            id: `tokped_kv_${idx}`,
            marketplace: "tokopedia",
            title: r.title,
            price,
            original_price: price,
            discount_percent: 0,
            shop_name: "Tokopedia Seller",
            shop_location: r.shopLoc,
            is_official: false,
            url: r.href,
            image_url: ""
          });
        }
      });
    } catch (err) {
      console.warn(`Scrape failed for "${kw}":`, err?.message || err);
    }

    if (collected.length > 0) {
      await putKvValue(`prescrape:${normQ}`, collected, 21600);
    }
    await page.waitForTimeout(1500);
  }

  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
