# Dokumentasi Teknis Lengkap — CekHarga ID (Hybrid Plugin-Only + Cloudflare Edge Engine)

Dokumen ini berisi referensi menyeluruh (tanpa ringkasan) mengenai bahasa pemrograman, arsitektur **Hybrid Plugin-Only dengan Invisible Edge Engine (GitHub <-> Cloudflare <-> Brave Extension)** yang **100% Zero-AI API** dan **Zero-Key UX**, penjelasan rinci setiap file dan fungsi, serta peta keterhubungan kode pada repository **`andiarman/shop`**.

---

## 1. Daftar Bahasa Pemrograman & Teknologi yang Digunakan

| Bahasa / Format | Lokasi Penggunaan | Peran Teknis |
| :--- | :--- | :--- |
| **JavaScript (ES6+ / MV3 Modules)** | `extension/background.js`, `extension/fetcher.js`, `extension/matcher.js`, `extension/content.js`, `extension/popup.js` | Menjalankan Service Worker MV3 (`"type": "module"`), direct fetch Tier 1 menggunakan sesi login browser (`credentials: "include"`), fallback Tier 2 ke Cloudflare Worker, algoritma pencocokan deterministik murni JS, Shadow DOM widget, dan komunikasi `chrome.runtime.sendMessage`. |
| **JavaScript (Cloudflare Workers ES Modules)** | `worker/src/index.js`, `worker/src/matcher.js` | Menjalankan Edge Engine serverless di Cloudflare Workers dengan validasi `Origin` khusus ekstensi, Cloudflare KV cache (TTL 3 jam), KV Circuit Breaker, KV Rate Limiter, dan pembacaan hasil *pre-scraped* dari GitHub Actions. |
| **Node.js (ES Modules + Playwright Stealth)** | `scripts/stealth_scraper.mjs` | Menjalankan skrip headless Chromium Stealth di GitHub Actions tiap 6 jam untuk mengumpulkan harga produk populer dan menyetorkannya langsung ke Cloudflare KV via REST API (tanpa `git commit` ke repo). |
| **HTML5 & CSS3 (Scoped Shadow DOM)** | `extension/popup.html`, CSS di `extension/content.js` | Antarmuka popup Zero-Key (WCAG AA `#047857`, teks minimal `11px`) dan floating widget terisolasi penuh dari CSS marketplace melalui Shadow DOM (`mode: "open"`) serta `:host { all: initial; }`. |
| **JSON** | `extension/manifest.json`, `extension/rules.json`, `extension/selectors.json`, `worker/package.json` | Konfigurasi izin MV3 (`declarativeNetRequestWithHostAccess`), aturan modifikasi header `Origin`/`Referer` (`rules.json`), dan daftar selector DOM terverifikasi (`selectors.json`). |
| **GraphQL (`SearchProductV5Query`)** | `extension/fetcher.js`, `worker/src/index.js` | Query `searchProductV5(params: $params)` ke endpoint resmi 2026 `https://gql.tokopedia.com/graphql/SearchProductV5Query`. |
| **TOML & YAML** | `worker/wrangler.toml`, `.github/workflows/*.yml` | Konfigurasi Wrangler (`CEKHARGA_KV`, `observability`, `compatibility_date`) dan 3 workflow otomatisasi GitHub Actions. |

---

## 2. Peta Keterhubungan Kode (End-to-End Hybrid Architecture)

```mermaid
flowchart LR
    subgraph Browser["Brave / Chrome Browser (Plugin-Only Zero-Key)"]
        PDP["Halaman PDP Marketplace\n(Tokopedia / Shopee / Lazada)"]
        CS["extension/content.js\n(Shadow DOM + Variant Click + URL-diff Observer)"]
        POP["extension/popup.html + popup.js\n(User Location + Watchlist)"]

        subgraph SW["MV3 Service Worker"]
            BG["extension/background.js\n(Tier 1 + Tier 2 Fallback + Session CB + History + Watchlist)"]
            FETCH["extension/fetcher.js\n(Direct Fetcher + AbortController 8s)"]
            MATCH["extension/matcher.js\n(Pure JS 4-Layer Matcher)"]
            DNR["extension/rules.json\n(declarativeNetRequest Origin/Referer)"]
        end
    end

    subgraph Cloudflare["Invisible Edge Engine"]
        CFW["worker/src/index.js\n(Plugin-Only Origin Guard + KV CB + Rate Limit)"]
        CFM["worker/src/matcher.js\n(4-Layer Matcher)"]
        KV[("Cloudflare KV\nCEKHARGA_KV")]
    end

    subgraph GitHub["GitHub Automation (andiarman/shop)"]
        W_DEPLOY["deploy-cloudflare.yml\n(Deploy Worker + Sync selectors.json)"]
        W_SCRAPE["stealth-scraper.yml\n(Playwright Stealth tiap 6 jam)"]
        W_REL["release-extension.yml\n(Build .zip ke Releases)"]
    end

    PDP -->|"DOM Varian & Klik Varian"| CS
    CS -->|"sendMessage"| BG
    POP -->|"chrome.storage.sync (userLocation)"| CS
    BG -->|"Tier 1: Promise.allSettled"| FETCH
    DNR -.->|"Set Origin/Referer"| FETCH
    BG -->|"Tier 2 Fallback: GET /compare"| CFW
    CFW <-->|"Cache 3h + Pre-scrape + CB"| KV
    CFW --> CFM
    W_DEPLOY -->|"wrangler-action + KV PUT"| CFW
    W_SCRAPE -->|"KV PUT prescrape:* (Zero Git Commit)"| KV
    BG -->|"GET /selectors & /releases/latest"| W_REL
```

### Alur Kerja Terhubung (Step-by-Step)
1. **Deteksi PDP & Klik Varian (`content.js`):**
   - `evaluatePage()` memeriksa `isProductDetailPage()`. Jika berada di PDP, `loadRemoteSelectors()` mengambil selector dari Cloudflare Worker `/selectors` atau GitHub `raw.githubusercontent.com` (fallback `DEFAULT_SELECTORS`).
   - `extractProductInfo()` membaca harga varian aktif di DOM (`[data-testid="lblPDPDetailProductPrice"]`, `[data-testid="pdpProductPrice"]`) terlebih dahulu sebelum fallback ke JSON-LD.
   - Listener `document.addEventListener("click")` (debounce 500ms) mendeteksi perubahan varian di PDP meski tanpa perubahan URL penuh, lalu memperbarui `currentPrice` dan memicu perbandingan ulang.
2. **Tier 1 Direct Session (`background.js` -> `fetcher.js` + `rules.json`):**
   - `background.js` mengecek `chrome.storage.session` (cache hasil 30 menit) dan *in-flight coalescing* (`inFlightRequests`).
   - `chrome.storage.session` menyimpan status Circuit Breaker (`circuit_breaker_v1`) per marketplace agar persisten meski Service Worker tidur setelah 30 detik idle.
   - Untuk marketplace yang circuit-nya `CLOSED`/`HALF_OPEN`, `fetcher.js` melakukan direct fetch dengan `credentials: "include"` dibantu aturan `rules.json` (`Origin`/`Referer`) dengan timeout 8 detik.
3. **Tier 2 Cloudflare Edge Fallback (`background.js` -> `worker/src/index.js` -> `CEKHARGA_KV`):**
   - Jika satu atau lebih marketplace gagal/timeout/terkena login-wall di Tier 1, `background.js` otomatis memanggil `EDGE_WORKER_URL/compare?...&marketplaces=<failed_list>`.
   - `worker/src/index.js` memvalidasi `Origin` (`chrome-extension://...`), mengecek `CEKHARGA_KV` (`cmp:*` dan `prescrape:*`), menjalankan edge fetcher jika perlu, menyaring via `worker/src/matcher.js`, dan mengembalikan hasil JSON.
4. **4-Layer Zero-AI Deterministic Matcher (`extension/matcher.js` & `worker/src/matcher.js`):**
   - Menyaring outlier harga (`40%–160%`), kata jebakan aksesoris/bekas/DP, kesetaraan satuan (`1kg == 1000g`, `1l == 1000ml`, `1tb == 1000gb`), sufiks varian (`nc`, `pro`, `max`, dll.), kode model alfanumerik, multi-pack/bundling, dan skor `tokenSetRatio` + `tokenSortRatio` (`>= 0.65`).
5. **Riwayat Harga, Watchlist & UX (`content.js` + `background.js` + `popup.js`):**
   - Riwayat harga lokal FIFO (500 produk, 30 snapshot/URL) mendeteksi kenaikan/penurunan harga (*fake discount detector*).
   - Watchlist (maks 25 item) mengecek turun harga tiap 6 jam via `chrome.alarms` dan mengirim `chrome.notifications`.
   - Widget menampilkan badge **Hemat Rp... (-X%)**, badge lokasi (`Lokal`/`Satu Pulau`), filter **Official / Mall Saja**, toggle **Termurah** vs **Paling Cocok**, tombol **Salin** 1-klik, dan shortcut `Alt + C`.

---

## 3. Penjelasan Rinci File & Fungsi Ekstensi (`/extension`)

### 3.1 `extension/manifest.json`
- `permissions`: `storage`, `tabs`, `alarms`, `notifications`, `declarativeNetRequestWithHostAccess`.
- `host_permissions`: `https://*.tokopedia.com/*`, `https://gql.tokopedia.com/*`, `https://*.shopee.co.id/*`, `https://*.lazada.co.id/*`, `https://*.workers.dev/*`, `https://api.github.com/*`, `https://raw.githubusercontent.com/*`.
- `declarative_net_request`: Mendaftarkan `rules.json` (`id: "marketplace_headers"`).
- `background`: Service Worker ES Module (`background.js`).

### 3.2 `extension/rules.json`
Aturan statis `declarativeNetRequest`:
- Rule 1 (`||gql.tokopedia.com/`): Set `Origin: https://www.tokopedia.com`, `Referer: https://www.tokopedia.com/`.
- Rule 2 (`||shopee.co.id/api/v4/`): Set `Origin: https://shopee.co.id`, `Referer: https://shopee.co.id/`.
- Rule 3 (`||www.lazada.co.id/catalog/`): Set `Referer: https://www.lazada.co.id/`.

### 3.3 `extension/selectors.json`
Menyimpan array selector fallback per marketplace (`tokopedia`, `shopee`, `lazada`) untuk `title`, `active_price`, dan `variant_label` (termasuk selector Tokopedia terverifikasi: `[data-testid="lblPDPDetailProductName"]`, `[data-testid="lblPDPDetailProductPrice"]`, `[data-testid="pdpProductPrice"]`, `[data-testid="pdpVariantTitle#0"]`, `[data-testid="btnVariantChipActiveSelected"]`).

### 3.4 `extension/fetcher.js`
- `parseIdr(value)`: Mengonversi harga angka/string ke integer IDR.
- `fetchWithTimeout(url, options)`: Wrapper `fetch` dengan `credentials: "include"` dan `AbortController` timeout **8000 ms**.
- `searchTokopedia(query)`: `POST https://gql.tokopedia.com/graphql/SearchProductV5Query` (`operationName: "SearchProductV5Query"`, `ob=3`, parsing `searchProductV5.data.products` dan `price.number`, `price.original`, `price.discountPercentage`, `shop.tier >= 3`).
- `searchLazada(query)`: `GET https://www.lazada.co.id/catalog/?ajax=true&q=...&sort=priceasc`, parsing `mods.listItems`.
- `searchShopee(query)`: `GET https://shopee.co.id/api/v4/search/search_items?...` (`credentials: "include"`, konversi skala `100000`).

### 3.5 `extension/matcher.js`
- `normalizeText(text)`, `extractSpecs(text)`, `extractModelCodes(text)`, `extractVariantSuffixes(text)`, `extractBundleInfo(text)`, `hasBundleMismatch(sourceRaw, candidateRaw)`, `hasTrapMismatch(sourceRaw, candidateRaw)`.
- `levenshteinRatio(a, b)`, `tokenSortRatio(a, b)`, `tokenSetRatio(a, b)`.
- `resolveAnchorPrice(candidates, currentPrice)` & `matchProductsWithTelemetry(sourceTitle, candidates, currentPrice)`.

### 3.6 `extension/background.js`
- **Konstanta:** `EDGE_WORKER_URL`, `GITHUB_REPO` (`"andiarman/shop"`), `CIRCUIT_STORAGE_KEY = "circuit_breaker_v1"`, `CIRCUIT_FAILURE_THRESHOLD = 3`, `CIRCUIT_RECOVERY_MS = 300000`.
- **Circuit Breaker Persisten:** `loadCircuitMap()`, `saveCircuitMap(map)`, `isCircuitAllowed(entry)`, `recordCircuitOutcome(mp, success)` di `chrome.storage.session`.
- **Hybrid Orchestration:** `fetchFromEdgeFallback(query, source, currentPrice, targetMarketplaces)`, `executeHybridCompare(...)`, `handleComparePrices(...)`, `handleQuickCompare(...)`.
- **History & Watchlist:** `normalizeProductUrl`, `recordPriceSnapshot`, `getWatchlist`, `addWatchlistItem`, `removeWatchlistItem`, `runWatchlistCheck`.
- **Remote Config & Update:** `compareSemver`, `checkForUpdates`, `updateActionBadge`, `getRemoteSelectors` (mencoba `EDGE_WORKER_URL/selectors` -> `raw.githubusercontent.com` -> `FALLBACK_SELECTORS`).

### 3.7 `extension/content.js`
- `loadRemoteSelectors()`, `loadUserLocation()`, `detectIsland(locationStr)`, `getLocationBadge(shopLocation)`, `queryFirstText(selectors)`.
- `detectMarketplace(hostname)`, `isProductDetailPage(urlString, marketplace)`, `cleanProductTitle(rawTitle)`, `parseIdrPrice(text)`, `extractProductInfo(marketplace)`.
- `ensureShadowWidget()`, `updatePriceHistoryBadge(shadow)`, `runLiveCompare(shadow)`, `renderPriceDiffBadge(itemPrice, anchorPrice)`, `renderApiResults(container, data, fromSessionCache)`.
- `evaluatePage()`, `scheduleEvaluation()`, listener `click` varian (500ms debounce), shortcut `Alt + C`, hook `pushState`/`replaceState`/`popstate`, dan `MutationObserver` ringan berbasis perubahan URL.

### 3.8 `extension/popup.html` & `extension/popup.js`
- UI Zero-Key: badge `Mode Hybrid: Direct + Edge Aktif`, input `Kota / Provinsi Tujuan` (`userLocation`), `Daftar Pantauan Turun Harga` (`renderWatchlist`), banner update GitHub, tombol `Cek Update GitHub`, dan `Hapus Cache`.

---

## 4. Penjelasan Rinci Cloudflare Edge Engine (`/worker`)

### 4.1 `worker/wrangler.toml` & `worker/package.json`
- `wrangler.toml`: Konfigurasi Worker `cekharga-id-edge` (`compatibility_date = "2026-12-30"`), `observability` & `traces` aktif, binding KV `CEKHARGA_KV`, dan variabel `ALLOWED_EXTENSION_ID`.

### 4.2 `worker/src/index.js`
- `isAllowedExtensionOrigin(origin, env)`: Menolak akses tanpa `Origin` `chrome-extension://...` dengan HTTP `403` body kosong.
- `checkEdgeRateLimit(kv, ip)`: Rate limit berbasis KV (`rate:<ip>:<minute>`, maks 60 req/menit).
- `allowCircuit(kv, mp)` & `recordCircuit(kv, mp, success)`: Circuit Breaker persisten di `CEKHARGA_KV` (`cb:<mp>`, 3x gagal -> open 5 menit).
- `edgeFetchTokopedia(query)`, `edgeFetchLazada(query)`, `edgeFetchShopee(query)`: Fetcher edge dengan timeout 7 detik.
- Handler `fetch(request, env)`: Melayani `GET /selectors` dan `GET /compare` (KV cache 3 jam + data `prescrape:*` + live edge fallback + `matchProductsWithTelemetry`).

### 4.3 `worker/src/matcher.js`
- Salinan modul 4-Layer Zero-AI Deterministic Matcher untuk runtime Cloudflare Workers.

---

## 5. Penjelasan Rinci GitHub Actions & Scraper (`/.github/workflows/` & `/scripts`)

1. **`.github/workflows/deploy-cloudflare.yml`:**
   - Trigger push ke `main` pada `worker/**` atau `extension/selectors.json`.
   - Deploy Worker via `cloudflare/wrangler-action@v3` dan upload `extension/selectors.json` ke KV (`selectors_config`).
2. **`.github/workflows/stealth-scraper.yml` & `scripts/stealth_scraper.mjs`:**
   - Trigger cron tiap 6 jam (`0 */6 * * *`) + `workflow_dispatch`.
   - Menjalankan Playwright Stealth untuk kata kunci populer dan menyetor hasil langsung ke `CEKHARGA_KV` (`prescrape:<normQ>`, TTL 6 jam) via Cloudflare REST API tanpa `git commit`.
3. **`.github/workflows/release-extension.yml`:**
   - Trigger push tag `v*`, memvalidasi `extension/manifest.json`, mengompres `/extension` ke `cekharga-extension-vX.X.X.zip`, dan menerbitkan GitHub Release.
