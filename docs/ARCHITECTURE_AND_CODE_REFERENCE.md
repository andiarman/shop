# Dokumentasi Teknis Lengkap — CekHarga ID (Fase 7: Tokopedia Deep-Comparison & Buyer Intelligence)

Dokumen ini berisi referensi menyeluruh (tanpa ringkasan) mengenai bahasa pemrograman, arsitektur **100% Standalone MV3 (Full Tokopedia, Zero-Backend, Zero-API-Key, Zero-AI API)**, keamanan anti-blokir (`credentials: "omit"`, Hard Backoff 45 menit), kecerdasan pembeli (*Variants, Reviews, Trust & Hidden Risks*), optimasi **Fase 7** (*Auto-Relaxation Query*, *Est. Total Termurah*, *API Health Monitor*, *JSON Export/Import Backup*), serta penjelasan rinci setiap file dan fungsi pada repository **`andiarman/shop`**.

---

## 1. Daftar Bahasa Pemrograman & Teknologi yang Digunakan

| Bahasa / Format | Lokasi Penggunaan | Peran Teknis |
| :--- | :--- | :--- |
| **JavaScript (ES6+ / MV3 Modules)** | `extension/background.js`, `extension/fetcher.js`, `extension/matcher.js`, `extension/content.js`, `extension/popup.js` | Service Worker MV3 (`"type": "module"`), pemanggilan GraphQL dengan `credentials: "omit"` (isolasi akun), pencocokan deterministik murni JS, analisis risiko & kepercayaan pembeli, Shadow DOM widget, dan komunikasi `chrome.runtime.sendMessage`. |
| **Node.js 22+ (ES Modules)** | `scripts/check-tokopedia-api.mjs`, `scripts/stealth_scraper.mjs` | Skrip pemantau kesehatan API Tokopedia (`fetch` native tanpa dependensi eksternal) dan skrip pre-scraper Playwright Stealth. |
| **HTML5 & CSS3 (Scoped Shadow DOM)** | `extension/popup.html`, CSS di `extension/content.js` | Antarmuka popup (WCAG AA `#047857`, teks minimal `11px`) dengan Export/Import JSON & Watchlist, serta floating widget terisolasi dari CSS Tokopedia via Shadow DOM (`mode: "open"`) dan `font-family` eksplisit pada `.card`. |
| **JSON** | `extension/manifest.json`, `extension/rules.json`, `extension/selectors.json` | Konfigurasi izin MV3, aturan header `declarativeNetRequestWithHostAccess`, dan remote CSS selector fallback Tokopedia. |
| **GraphQL (`SearchProductV5Query`, `PDPGetLayoutQuery`, `productRatingAndTopics`, `productReviewList`)** | `extension/fetcher.js`, `extension/content.js`, `scripts/check-tokopedia-api.mjs` | Pengambilan daftar produk termurah (`ob=3`), matriks varian + stok + berat + grosir + info toko, serta distribusi rating & ulasan bintang 1–2 / 5. |
| **YAML & TOML** | `.github/workflows/*.yml`, `worker/wrangler.toml` | Pipeline GitHub Actions (`health-check.yml`, `release-extension.yml`, `deploy-cloudflare.yml`, `stealth-scraper.yml`) dan konfigurasi Cloudflare Worker opsional. |

---

## 2. Peta Keterhubungan Kode (End-to-End Architecture)

```mermaid
flowchart LR
    subgraph Browser["Brave / Chrome Browser (100% Standalone MV3)"]
        PDP["Halaman PDP Tokopedia\n(Multi-Varian & Ulasan)"]
        CS["extension/content.js\n(Passive PDP Read + Page-Context GQL\n+ Est. Ongkir + Shadow DOM UI)"]
        POP["extension/popup.html + popup.js\n(Lokasi Tujuan + Watchlist + Export/Import JSON)"]

        subgraph SW["MV3 Service Worker"]
            BG["extension/background.js\n(Session Cache + Coalescing + 45m Hard Backoff\n+ Auto-Relax Query + Watchlist Jitter)"]
            FETCH["extension/fetcher.js\n(credentials: omit + Timeout 8s)"]
            MATCH["extension/matcher.js\n(4-Layer Matcher + Trust + Hidden Risks + Relaxer)"]
            DNR["extension/rules.json\n(declarativeNetRequest Origin/Referer)"]
        end
    end

    subgraph Tokopedia["Tokopedia Public GraphQL"]
        GQL["gql.tokopedia.com/graphql/*\n(SearchProductV5Query, PDPGetLayoutQuery,\nproductRatingAndTopics, productReviewList)"]
    end

    subgraph GitHub["GitHub Automation (andiarman/shop)"]
        HC["health-check.yml + check-tokopedia-api.mjs\n(Cron 2x/minggu -> Issue api-alert)"]
        REL["release-extension.yml\n(Build .zip ke GitHub Releases)"]
    end

    PDP -->|"DOM Varian Aktif & Klik Varian"| CS
    CS -->|"credentials: omit"| GQL
    CS -->|"sendMessage"| BG
    POP -->|"chrome.storage.sync & local"| BG
    BG -->|"Fallback / Watchlist (credentials: omit)"| FETCH
    DNR -.->|"Set Origin, Referer, x-source"| FETCH
    FETCH <-->|"HTTPS JSON"| GQL
    BG --> MATCH
    HC -->|"Monitor SearchProductV5Query"| GQL
    BG -->|"GET /releases/latest & selectors.json"| REL
```

---

## 3. Penjelasan Rinci Setiap File & Fungsi

### 3.1 `extension/manifest.json` & `extension/rules.json`
- `manifest.json`: MV3 ES Module dengan `permissions` (`storage`, `tabs`, `alarms`, `notifications`, `declarativeNetRequestWithHostAccess`) dan `host_permissions` untuk `tokopedia.com`, `gql.tokopedia.com`, `api.github.com`, dan `raw.githubusercontent.com`.
- `rules.json`: Menyetel `Origin: https://www.tokopedia.com`, `Referer: https://www.tokopedia.com/`, dan `x-source: tokopedia-lite` pada request ke `||gql.tokopedia.com/` (`resourceTypes: ["xmlhttprequest", "other"]`).

### 3.2 `extension/fetcher.js`
Seluruh `fetch()` menggunakan **`credentials: "omit"`** dan timeout **8 detik**:
- `parseIdr(value)` & `parseSoldCount(soldText)`: Mengonversi harga IDR dan angka terjual (`"100 rb+"` -> `100000`).
- `fetchGql(operationName, bodyPayload)`: Eksekutor GraphQL dengan `AbortController` (`Timeout (8s)`) dan error HTTP eksplisit (`HTTP 403`, `HTTP 429`, dll.).
- `mapSearchV5Products(products)`: Memetakan hasil `SearchProductV5Query` menjadi objek kaya termasuk `shop_tier_label` (`Official`, `PM PRO`, `PM`, `Regular`), `is_plus`, `is_free_shipping`, `isPreOrder`, `hasVoucher`, `hasWholesaleLabel`, `rating`, `sold_text`, `sold_count`.
- `searchTokopedia(query)`: Mengambil hingga 15 produk termurah (`ob=3`) dari `SearchProductV5Query`.
- `fetchTokopediaProductDetail(productUrl)`: On-demand `PDPGetLayoutQuery` untuk mengekstrak `variants`, `stock`, `weightGrams`, `isPreOrder`, `preorderDuration`, `wholesale` (`minQty`, `price`), `shopLastOnline`, `shopProcessingTime`, `hasVoucher`, dan `txStats`.
- `fetchTokopediaReviews(productId)`: On-demand `productRatingAndTopics` + `productReviewList` untuk mengambil distribusi bintang (1–5), 3 ulasan negatif (1–2★), dan 2 ulasan positif (5★).

### 3.3 `extension/matcher.js`
- **4-Layer Deterministic Matcher:** `normalizeText`, `extractSpecs` (`1kg == 1000g`, `1l == 1000ml`, `1tb == 1000gb`), `extractModelCodes`, `extractVariantSuffixes`, `extractBundleInfo`, `hasBundleMismatch`, `hasTrapMismatch`, `levenshteinRatio`, `tokenSortRatio`, `tokenSetRatio`, `resolveAnchorPrice`, dan `matchProductsWithTelemetry(sourceTitle, candidates, currentPrice)` (mencetak `filter_stats` ke console).
- **`relaxSearchQuery(cleanedQuery)` (Fase 7):** Menghapus kata warna/finishing (`COLOR_VARIANT_WORDS`) dan 1–2 kata terakhir non-model/non-spesifikasi sambil menjaga minimal 2–3 kata inti.
- **`analyzeProductTrust(candidate, detail, reviews)`:** Menghitung rasio ulasan negatif `(star1 + star2) / totalReviews * 100`, memindai `RED_FLAG_KEYWORDS`, dan menghasilkan status `Aman / Terpercaya`, `Perlu Cek Ulasan`, atau `Risiko Tinggi`.
- **`evaluateHiddenRisks(product, detail)`:** Menghasilkan `warnings` (`PO {duration}`, `Toko Jarang Aktif`, `Stok Kritis ({stock})`, `Berat {kg} kg (Cek Ongkir)`) dan `perks` (`Grosir: Rp{price} (≥{minQty})`, `Ada Voucher Toko`).

### 3.4 `extension/background.js`
- **Circuit Breaker & Hard Backoff (`chrome.storage.session`):**
  - `loadCircuitMap`, `saveCircuitMap`, `getHardBackoffStatus`, `isCircuitAllowed`, `recordCircuitOutcome`.
  - Error biasa 3x -> `OPEN` 5 menit; `HTTP 403` / `HTTP 429` -> langsung **Hard Backoff 45 menit** (`HARD_BACKOFF_MS = 2700000`), menghentikan semua request otomatis termasuk Watchlist.
- **Compare & Auto-Relaxation:**
  - `executeTokopediaCompare(...)`: Menjalankan pencocokan; jika 0 produk lolos dan bukan karena backoff/circuit breaker, mencoba 1x ulang dengan `relaxSearchQuery(query)` dan mengisi `meta.relaxed_query`.
  - `handleComparePrices(...)`: Cache sesi 30 menit + *in-flight coalescing*.
  - `handleGetProductIntelligence(...)`: Lazy-load `detail`, `reviews`, `trust`, `hiddenRisks` dengan cache sesi 30 menit.
- **Price History, Watchlist & Remote Config:**
  - `recordPriceSnapshot(...)`: FIFO maks 500 produk, maks 30 titik/URL.
  - `runWatchlistCheck()`: Alarm 6 jam, maks 5 item per siklus (rotasi `lastCheckedAt` terlama), **Random Jitter 3.500–7.000 ms**, plus `chrome.notifications`.
  - `checkForUpdates(force)` & `getRemoteSelectors(force)`.

### 3.5 `extension/content.js`
- **Passive State Reading & Deteksi PDP:** `isProductDetailPage`, `extractProductInfo` (prioritas DOM harga varian aktif), `cleanProductTitle` (maks 6 kata inti), `fetchDetailAndReviewsFromPage` (tidak menembak `PDPGetLayoutQuery` untuk URL halaman yang sedang dibuka), serta listener `click` varian (500ms debounce).
- **Kalkulator Ongkir Klien (`estimateShippingCost` - Fase 7):** Menghitung estimasi ongkir berdasarkan `Bebas Ongkir` (`Rp0`), berat, dan `REGION_ISLAND_MAP` (`Rp9.000/kg` kota sama, `Rp15.000/kg` satu pulau, `Rp32.000/kg` antarpulau, `Rp55.000/kg` Maluku/Papua).
- **UI Shadow DOM:** `ensureShadowWidget()` (dengan `font-family` eksplisit pada `.card`), multi-chip filter (`Official`, `PM Pro`, `PLUS`, `Bebas Ongkir`, `Rating 4.8+`), urutan (`Termurah`, `Est. Total Termurah`, `Terlaris`, `Paling Cocok`), label `meta.relaxed_query`, baris `Est. total`, chip `warnings`/`perks`, accordion **Lihat Varian & Ulasan**, banner **Mode Aman Aktif**, tombol **Salin**, **Pantau**, dan `Alt + C`.

### 3.6 `extension/popup.html` & `extension/popup.js`
- Tampilan Zero-Key: `Kota / Provinsi Tujuan`, `Daftar Pantauan Turun Harga`, **Backup Data Lokal (`Export JSON` & `Import JSON`)**, banner update GitHub, `Cek Update GitHub`, dan `Hapus Cache`.

### 3.7 Monitor & CI/CD (`scripts/check-tokopedia-api.mjs` & `.github/workflows/`)
- **`scripts/check-tokopedia-api.mjs`:** Skrip Node.js 22+ native `fetch` memverifikasi `SearchProductV5Query` mengembalikan HTTP `200` dan minimal 3 produk valid.
- **`.github/workflows/health-check.yml`:** Berjalan setiap Senin & Kamis 01:00 UTC + `workflow_dispatch`; membuka GitHub Issue berlabel `api-alert` secara otomatis jika skrip gagal (tanpa duplikasi dan tanpa `git commit`).
- **`.github/workflows/release-extension.yml`:** Memvalidasi `manifest.json` dan mempublikasikan `cekharga-extension-vX.X.X.zip` ke GitHub Releases saat push tag `v*`.
