# Dokumentasi Teknis Lengkap — CekHarga ID (100% Standalone MV3)

Dokumen ini berisi referensi menyeluruh (tanpa ringkasan) mengenai bahasa pemrograman, arsitektur **100% Standalone (Zero-Backend, Zero-Server, Zero-API-Key, Zero-AI API)**, penjelasan rinci setiap file dan fungsi, serta peta keterhubungan kode di dalam repository **CekHarga ID (`andiarman/shop`)**.

---

## 1. Daftar Bahasa Pemrograman & Teknologi yang Digunakan

| Bahasa / Format | Lokasi Penggunaan | Peran Teknis |
| :--- | :--- | :--- |
| **JavaScript (ES6+ / Manifest V3 Modules)** | `extension/background.js`, `extension/fetcher.js`, `extension/matcher.js`, `extension/content.js`, `extension/popup.js` | Menjalankan Service Worker MV3 (`"type": "module"`), pengambilan data langsung ke API marketplace (`fetch` + `credentials: "include"` + `AbortController`), algoritma pencocokan deterministik murni di JS, Shadow DOM widget, dan komunikasi pesan Chrome Extension (`chrome.runtime.sendMessage`). Tanpa bundler/transpiler agar bisa langsung *Load Unpacked*. |
| **HTML5 & CSS3 (Scoped Shadow DOM)** | `extension/popup.html`, template CSS di `extension/content.js` | Menyusun antarmuka popup pengaturan/watchlist (memenuhi kontras WCAG AA `#047857` dan ukuran teks minimal `11px`) serta floating widget di halaman produk yang terisolasi total dari CSS Tokopedia/Shopee/Lazada melalui Shadow DOM (`mode: "open"`) dan `:host { all: initial; }`. |
| **JSON** | `extension/manifest.json`, `extension/selectors.json` | Deklarasi izin ekstensi MV3 (`permissions`, `host_permissions`, `background`, `content_scripts`, `action`) serta konfigurasi remote CSS selector fallback untuk judul, harga varian aktif, dan label varian. |
| **GraphQL (di dalam `fetcher.js`)** | `extension/fetcher.js` (`searchTokopedia`) | Query `SearchProductQueryV4` (`ace_search_product_v4`) ke `https://gql.tokopedia.com/graphql/SearchProductQueryV4` untuk mengambil 15 produk teratas Tokopedia/TikTok Shop. |
| **YAML** | `.github/workflows/release-extension.yml` | Konfigurasi pipeline CI/CD GitHub Actions untuk validasi otomatis `manifest.json`, pengemasan `cekharga-extension-vX.X.X.zip`, dan publikasi ke GitHub Releases. |

---

## 2. Peta Keterhubungan Kode (End-to-End Standalone Architecture)

```mermaid
flowchart LR
    subgraph Browser["Chrome / Brave Browser (100% Standalone MV3)"]
        PDP["Halaman PDP Marketplace\n(Tokopedia / Shopee / Lazada)"]
        CS["extension/content.js\n(Shadow DOM + URL-diff Observer)"]
        POP["extension/popup.html + popup.js\n(chrome.storage.sync + Watchlist)"]

        subgraph SW["MV3 Service Worker"]
            BG["extension/background.js\n(Session Cache + Coalescing + Circuit Breaker\n+ Price History + Watchlist Alarm)"]
            FETCH["extension/fetcher.js\n(Direct Fetcher + AbortController 8s)"]
            MATCH["extension/matcher.js\n(Pure JS 4-Layer Deterministic Matcher)"]
        end
    end

    subgraph External["Endpoint Publik & Sesi Browser User"]
        MP["Marketplace APIs\n(gql.tokopedia.com / lazada ajax / shopee v4)"]
        GH["GitHub API & Raw\n(andiarman/shop)"]
    end

    PDP -->|"DOM Varian Aktif & URL SPA"| CS
    CS -->|"sendMessage: COMPARE_PRICES / RECORD_PRICE_SNAPSHOT / ADD_WATCHLIST / GET_SELECTORS"| BG
    POP -->|"chrome.storage.sync (userLocation, githubRepo)"| CS
    POP -->|"sendMessage: CHECK_UPDATE / GET_WATCHLIST / REMOVE_WATCHLIST"| BG
    BG -->|"Promise.allSettled (Timeout 8s)"| FETCH
    FETCH <-->|"HTTPS + credentials: include"| MP
    BG -->|"Kandidat mentah + currentPrice"| MATCH
    MATCH -->|"Hasil cocok + filter_stats"| BG
    BG -->|"GET /releases/latest & selectors.json (Cache 24h)"| GH
```

### Alur Kerja Terhubung (Step-by-Step)
1. **Deteksi PDP & Pembacaan Varian Aktif (`content.js`):**
   - Saat user membuka Tokopedia, Shopee, atau Lazada, hook `history.pushState`/`replaceState`, `popstate`, dan `MutationObserver` ringan (hanya memicu jika `window.location.href !== lastProcessedUrl`) menjalankan `evaluatePage()`.
   - `isProductDetailPage()` memastikan widget hanya muncul di Halaman Produk (PDP) dan otomatis dicabut di Beranda/Pencarian/Keranjang/Checkout.
   - `loadRemoteSelectors()` mengambil selector terbaru dari `background.js` (`selectors.json`), lalu `extractProductInfo()` membaca harga varian yang sedang dipilih user di DOM terlebih dahulu sebelum fallback ke JSON-LD dan `document.title`.
2. **Riwayat Harga Lokal & Deteksi Diskon Palsu (`content.js` -> `background.js`):**
   - Jika `currentPrice > 0`, `content.js` mengirim `RECORD_PRICE_SNAPSHOT` ke `background.js`.
   - `recordPriceSnapshot()` menyimpan hingga 500 produk (FIFO) dan 30 snapshot per URL ternormalisasi di `chrome.storage.local` (`price_history_v1`), lalu mengembalikan statistik naik/turun/terendah tercatat untuk ditampilkan di header widget.
3. **Cache Sesi, Request Coalescing & Circuit Breaker (`background.js`):**
   - `content.js` mengirim `COMPARE_PRICES`. `background.js` memeriksa cache di `chrome.storage.session` (TTL 30 menit).
   - Jika miss, `inFlightRequests` menggabungkan request paralel identik (*request coalescing*).
   - `executeStandaloneCompare()` mengecek `allowCircuitRequest()` per marketplace. Jika sebuah marketplace gagal 3x berturut-turut, circuit terbuka (`OPEN`) selama 5 menit dan dilewati otomatis.
4. **Direct Marketplace Fetching (`fetcher.js`):**
   - `searchTokopedia`, `searchShopee`, dan `searchLazada` berjalan paralel via `Promise.allSettled`, masing-masing dengan `AbortController` timeout **8 detik** dan `credentials: "include"` agar memakai sesi login browser user.
   - Jika 1 marketplace gagal/CAPTCHA/login-wall, hasilnya tetap dikembalikan dari marketplace lain dengan `partial: true` dan `failed_sources: [...]`.
5. **4-Layer Pure JS Deterministic Matching (`matcher.js`):**
   - `matchProductsWithTelemetry()` menyaring kandidat mentah melalui Anchor-Price Filter (`40%–160%`), Negative Keyword Gate, Unit Equivalence + Variant Tier + Model Code + Multi-Pack Guard, dan Pure JS Levenshtein `tokenSetRatio`/`tokenSortRatio` (`>= 0.65`).
6. **Render UX & Watchlist (`content.js` + `popup.js`):**
   - `content.js` merender hasil di Shadow DOM lengkap dengan badge **Hemat Rp... (-X%)**, badge lokasi (`Lokal` / `Satu Pulau` terhadap `userLocation`), filter **Official / Mall Saja**, toggle **Termurah** vs **Paling Cocok**, input edit kata kunci, tombol **Pantau** (Watchlist 6 jam + `chrome.notifications`), tombol **Salin** 1-klik, dan shortcut `Alt + C`.

---

## 3. Penjelasan Rinci Setiap File & Fungsi (`/extension`)

### 3.1 `extension/manifest.json`
- **`manifest_version: 3`**: Standar ekstensi Chromium MV3.
- **`permissions`**:
  - `"storage"`: Untuk `chrome.storage.session` (cache hasil 30 menit), `chrome.storage.sync` (`userLocation`, `githubRepo`), dan `chrome.storage.local` (`price_history_v1`, `watchlist_v1`, cache update & selector 24 jam).
  - `"tabs"`: Membuka tab pencarian Mode Cepat dan tab produk termurah saat notifikasi watchlist diklik.
  - `"alarms"`: Menjalankan alarm update harian dan alarm pengecekan watchlist setiap 6 jam.
  - `"notifications"`: Menampilkan notifikasi desktop saat harga turun mencapai target watchlist.
- **`host_permissions`**: Memberikan akses jaringan langsung bebas CORS dari Service Worker hanya ke:
  - `https://*.tokopedia.com/*`, `https://gql.tokopedia.com/*`
  - `https://*.shopee.co.id/*`
  - `https://*.lazada.co.id/*`
  - `https://api.github.com/*`, `https://raw.githubusercontent.com/*`
- **`background`**: `{ "service_worker": "background.js", "type": "module" }`.
- **`content_scripts`**: Menyuntikkan `content.js` pada `document_idle` di ketiga marketplace.

### 3.2 `extension/fetcher.js` (Direct Marketplace Fetcher)
- **Konstanta:** `FETCH_TIMEOUT_MS = 8000` (batas timeout 8 detik per marketplace).
- **Fungsi Helper:**
  - `parseIdr(value)`: Mengonversi angka atau string Rupiah menjadi integer IDR.
  - `fetchWithTimeout(url, options)`: Membungkus `fetch()` dengan `credentials: "include"` dan `AbortController` 8 detik; melempar error jika status HTTP bukan 2xx.
- **Fungsi Ekspor:**
  1. `searchTokopedia(query)`: Mengirim `POST` GraphQL `SearchProductQueryV4` ke `https://gql.tokopedia.com/graphql/SearchProductQueryV4` dan memetakan 15 produk ke format standar (`id`, `marketplace`, `title`, `price`, `original_price`, `discount_percent`, `shop_name`, `shop_location`, `is_official`, `url`, `image_url`).
  2. `searchLazada(query)`: Mengirim `GET` ke `https://www.lazada.co.id/catalog/?ajax=true&q=...&sort=priceasc` dan mem-parse `mods.listItems` (menghitung diskon, mendeteksi badge LazMall, menormalisasi URL protokol `//`).
  3. `searchShopee(query)`: Mengirim `GET` ke `https://shopee.co.id/api/v4/search/search_items?...` dengan `credentials: "include"` dan `X-Requested-With: XMLHttpRequest`, mengonversi harga skala `100000` Shopee menjadi IDR, dan memetakan hingga 15 item.

### 3.3 `extension/matcher.js` (Pure JS 4-Layer Zero-AI Deterministic Matcher)
- **Konstanta:** `ANCHOR_MIN_RATIO = 0.40`, `ANCHOR_MAX_RATIO = 1.60`, `MIN_MATCH_SCORE = 0.65`, `TRAP_KEYWORDS`, `NOISE_WORDS`, `VARIANT_SUFFIXES`, `SPEC_REGEX`, `MODEL_CODE_REGEX`, `BUNDLE_KW_REGEX`, `BUNDLE_COUNT_REGEXES`.
- **Fungsi-fungsi:**
  1. `formatNum(val)`: Memformat angka float konversi satuan tanpa `.0` berlebih.
  2. `normalizeText(text)`: Membersihkan tag kurung `[...]`, tanda baca, dan `NOISE_WORDS`.
  3. `extractSpecs(text)`: Mengekstrak satuan ukuran dan mengonversi kesetaraan (`1kg -> 1000g`, `1l/1liter -> 1000ml`, `1tb -> 1000gb`, `gr/gram -> g`).
  4. `extractModelCodes(text)`: Mengekstrak kode model alfanumerik (`r50i`, `g304`, `s24`, `xm5`) sambil mengecualikan token satuan dan multi-pack.
  5. `extractVariantSuffixes(text)`: Mengekstrak sufiks tier hardware (`nc`, `anc`, `pro`, `plus`, `max`, `ultra`, `mini`, `lite`, `se`, `fe`, `ti`, `super`, `gt`, `evo`).
  6. `extractBundleInfo(text)` & `hasBundleMismatch(sourceRaw, candidateRaw)`: Mendeteksi multi-pack/bundling (`2pcs`, `isi 3`, `paket 2`, `x2`, `bundling`, `combo`, `buy 1 get 1`) dan menolak jika berlawanan dengan produk satuan atau jumlah paket berbeda.
  7. `hasTrapMismatch(sourceRaw, candidateRaw)`: Menolak kandidat dengan `TRAP_KEYWORDS` jika kata tersebut tidak ada di judul produk asal.
  8. `levenshteinRatio(a, b)`, `tokenSortRatio(a, b)`, `tokenSetRatio(a, b)`: Implementasi murni JavaScript (tanpa library eksternal) untuk menghitung kemiripan token teks `[0..100]`.
  9. `resolveAnchorPrice(candidates, currentPrice)`: Memakai `currentPrice` sebagai jangkar utama; fallback ke median harga kandidat jika `currentPrice <= 0`.
  10. `matchProductsWithTelemetry(sourceTitle, candidates, currentPrice)`: Menjalankan ke-4 layer secara berurutan, mengisi `match_confidence` & `match_reason`, mengurutkan hasil dari `price` termurah, dan mengembalikan `{ results, anchorPrice, filter_stats }`.

### 3.4 `extension/background.js` (Service Worker ES Module)
- **State & Konstanta:** `DEFAULT_SETTINGS`, `SESSION_CACHE_TTL_MS` (30 menit), `UPDATE_CHECK_TTL_MS` (24 jam), `SELECTORS_CACHE_TTL_MS` (24 jam), `PRICE_SNAPSHOT_INTERVAL_MS` (12 jam), `CIRCUIT_FAILURE_THRESHOLD = 3`, `CIRCUIT_RECOVERY_MS` (5 menit), `inFlightRequests`, `circuitState`.
- **Fungsi Circuit Breaker:** `getCircuitStatus(mp)`, `allowCircuitRequest(mp)`, `recordCircuitSuccess(mp)`, `recordCircuitFailure(mp)`.
- **Fungsi Pencarian & Cache:**
  - `makeCacheKey`, `getSessionCache`, `setSessionCache`: Manajemen cache `chrome.storage.session`.
  - `executeStandaloneCompare(query, source, currentPrice, cacheKey)`: Menjalankan `searchTokopedia`, `searchShopee`, `searchLazada` via `Promise.allSettled` dengan perlindungan Circuit Breaker -> `matchProductsWithTelemetry()` -> simpan ke session cache jika tidak `partial`.
  - `handleComparePrices(payload, bypassSessionCache)`: Mengelola lookup cache sesi dan *in-flight request coalescing*.
  - `handleQuickCompare({ query, marketplaces })`: Membuka tab pencarian termurah di Tokopedia, Shopee, dan Lazada dengan sesi browser user.
- **Fungsi Riwayat Harga & Watchlist:**
  - `normalizeProductUrl(rawUrl)`: Menghapus query tracking dan hash dari URL PDP.
  - `recordPriceSnapshot({ url, title, price, marketplace })`: Mengelola `price_history_v1` (FIFO maks 500 produk, maks 30 snapshot/URL, jeda 12 jam kecuali harga berubah).
  - `getWatchlist()`, `addWatchlistItem(...)`, `removeWatchlistItem(id)`: CRUD daftar pantauan di `watchlist_v1` (maks 25 item).
  - `runWatchlistCheck()`: Dipicu alarm 6 jam (`cekharga_watchlist_check`), mengecek item berurutan dengan jeda `sleep(2000)`, dan memanggil `chrome.notifications.create(...)` jika `price <= targetPrice`.
- **Fungsi GitHub Bridge:**
  - `compareSemver(a, b)`, `checkForUpdates(force)`, `updateActionBadge(hasUpdate)`: Cek rilis terbaru `andiarman/shop` (cache 24 jam) dan pasang badge `"NEW"`.
  - `getRemoteSelectors(force)`: Ambil `extension/selectors.json` dari `raw.githubusercontent.com` (cache 24 jam, fallback `FALLBACK_SELECTORS`).
- **Event Listeners:** `chrome.notifications.onClicked`, `chrome.runtime.onInstalled`, `chrome.runtime.onStartup`, `chrome.alarms.onAlarm`, dan `chrome.runtime.onMessage`.

### 3.5 `extension/content.js` (Content Script + Shadow DOM Widget)
- **Konstanta & Pemetaan:** `HOST_ID`, `LOADING_SLOW_THRESHOLD_MS` (4000ms), `DEFAULT_SELECTORS`, `REGION_ISLAND_MAP` (pemetaan kota/provinsi Indonesia ke pulau: `jawa`, `sumatra`, `kalimantan`, `sulawesi`, `bali_nustra`, `maluku_papua`).
- **Fungsi Deteksi & Ekstraksi:**
  - `loadRemoteSelectors()`, `loadUserLocation()`, `queryFirstText(selectors)`.
  - `detectMarketplace(hostname)`, `isProductDetailPage(urlString, marketplace)`.
  - `cleanProductTitle(rawTitle)`, `parseIdrPrice(text)`, `extractProductInfo(marketplace)` (DOM harga varian aktif terlebih dahulu -> JSON-LD -> `document.title`).
- **Fungsi UI & Fitur UX:**
  - `ensureShadowWidget()`: Merender Shadow DOM terisolasi (`:host { all: initial; }`) dengan header aksi (`Salin`, `Pantau`, `Refresh`, `_`), strip riwayat harga, form mini Pantau Harga, input edit query + tombol `Cari`, tombol Mode Cepat, chip toggle `Official / Mall Saja`, dan toggle urutan `Termurah` vs `Paling Cocok`.
  - `updatePriceHistoryBadge(shadow)`: Memanggil `RECORD_PRICE_SNAPSHOT` dan menampilkan indikator naik/turun/terendah tercatat.
  - `runLiveCompare(shadow)` & `renderApiResults(container, data, fromSessionCache)`: Menampilkan hasil lengkap dengan `renderPriceDiffBadge()` (`Hemat Rp... (-X%)`), `getLocationBadge()` (`Lokal` / `Satu Pulau`), dan `match_confidence`.
  - `evaluatePage()`, `scheduleEvaluation()`, listener `Alt + C`, hook `history.pushState`/`replaceState`, `popstate`, dan `MutationObserver` ringan berbasis perubahan URL.

### 3.6 `extension/popup.html` & `extension/popup.js`
- `popup.html`: Form input `Kota / Provinsi Tujuan` (`#user-location`), `GitHub Repo` (`#github-repo`), seksi `Daftar Pantauan Turun Harga` (`#watchlist-list`), banner update (`#update-banner`), serta tombol `Cek Update GitHub` dan `Hapus Cache`.
- `popup.js`: Memuat pengaturan dari `chrome.storage.sync`, merender daftar pantauan (`renderWatchlist`), menyimpan pengaturan (`userLocation`, `githubRepo`), dan memicu `CHECK_UPDATE` / `CLEAR_SESSION_CACHE` / `REMOVE_WATCHLIST`.

### 3.7 `extension/selectors.json` & `.github/workflows/release-extension.yml`
- `selectors.json`: Daftar CSS selector fallback (`title`, `active_price`, `variant_label`) untuk `tokopedia`, `shopee`, dan `lazada`.
- `release-extension.yml`: Workflow GitHub Actions yang berjalan saat push tag `v*`, memvalidasi `extension/manifest.json` (`manifest_version == 3`, kecocokan versi tag), mengompres `/extension` menjadi `cekharga-extension-vX.X.X.zip`, dan mempublikasikannya ke GitHub Releases via `softprops/action-gh-release@v3`.
