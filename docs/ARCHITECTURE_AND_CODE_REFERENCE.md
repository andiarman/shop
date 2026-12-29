# Dokumentasi Teknis Lengkap — CekHarga ID

Dokumen ini berisi referensi menyeluruh (tanpa ringkasan) mengenai bahasa pemrograman, arsitektur sistem, penjelasan rinci setiap file dan fungsi/kelas/metode, serta peta keterhubungan antar-komponen di dalam monorepo **CekHarga ID**.

---

## 1. Daftar Bahasa Pemrograman & Teknologi yang Digunakan

| Bahasa / Format | Lokasi Penggunaan | Peran Teknis |
| :--- | :--- | :--- |
| **JavaScript (ES6+ / Manifest V3)** | `extension/background.js`, `extension/content.js`, `extension/popup.js` | Menjalankan Service Worker ekstensi, manipulasi DOM & Shadow DOM di halaman marketplace, manajemen cache sesi (`chrome.storage.session`), dan komunikasi pesan antar-konteks (`chrome.runtime.sendMessage`). Tanpa bundler/transpiler agar bisa langsung *Load Unpacked*. |
| **HTML5 & CSS3 (Scoped Shadow DOM)** | `extension/popup.html`, template CSS di `extension/content.js` | Menyusun antarmuka popup pengaturan ekstensi dan floating widget yang terisolasi dari CSS Tokopedia/Shopee/Lazada menggunakan Shadow DOM (`mode: "open"`) dan aturan `:host { all: initial; }`. |
| **JSON** | `extension/manifest.json` | Deklarasi izin ekstensi MV3 (`permissions`, `host_permissions`), registrasi Service Worker, dan pola injeksi `content_scripts`. |
| **Python 3.12+ (Asyncio & Type Hints)** | `backend/*.py`, `backend/connectors/*.py` | Menjalankan server API asinkron berbasis FastAPI, pemanggilan paralel `asyncio.gather`, validasi skema Pydantic, komunikasi HTTP (`httpx`), koneksi Upstash Redis REST, dan pencocokan produk deterministik berbasis C++ (`rapidfuzz`). |
| **GraphQL (di dalam Python)** | `backend/connectors/shopee.py` | Query `productOfferV2` ke endpoint `https://open-api.affiliate.shopee.co.id/graphql` untuk mengambil data produk Shopee secara resmi tanpa terhalang *login-wall* pencarian web. |
| **YAML** | `.github/workflows/release-extension.yml` | Konfigurasi pipeline CI/CD GitHub Actions untuk validasi otomatis `manifest.json`, pengemasan `.zip`, dan pembuatan GitHub Release. |
| **Dockerfile & TOML** | `backend/Dockerfile`, `backend/fly.toml` | Pengemasan container Linux ringan (`python:3.12-slim`) non-root dan konfigurasi deployment Fly.io (region `sin` Singapura). |

---

## 2. Peta Keterhubungan Kode (End-to-End Architecture)

```mermaid
flowchart LR
    subgraph Browser["Chrome / Brave Browser (MV3)"]
        PDP["Halaman PDP Marketplace\n(Tokopedia / Shopee / Lazada)"]
        CS["extension/content.js\n(Shadow DOM + MutationObserver)"]
        BG["extension/background.js\n(Service Worker + chrome.storage.session)"]
        POP["extension/popup.html + popup.js\n(chrome.storage.sync)"]
    end

    subgraph Backend["FastAPI Backend (Python 3.12+)"]
        API["backend/main.py\n(GET /api/compare + CORS + X-API-Key)"]
        CACHE["backend/cache.py\n(Upstash Redis TTL 3 Jam)"]
        CONN["backend/connectors/*\n(Tokopedia, Shopee, Lazada)"]
        MATCH["backend/matcher.py\n(4-Layer Deterministic Matcher)"]
    end

    subgraph External["Layanan Eksternal"]
        GH["GitHub Releases API\n(andiarman/shop)"]
        REDIS["Upstash Redis REST"]
    end

    PDP -->|"DOM & URL SPA"| CS
    CS -->|"sendMessage: COMPARE_PRICES / OPEN_QUICK_COMPARE"| BG
    POP -->|"chrome.storage.sync (backendUrl, apiKey, githubRepo)"| BG
    POP -->|"sendMessage: CHECK_UPDATE / CLEAR_SESSION_CACHE"| BG
    BG -->|"GET /api/compare + Header X-API-Key"| API
    BG -->|"GET /releases/latest (Cache 24h)"| GH
    API -->|"Cek/Simpan Cache"| CACHE
    CACHE <-->|"HTTPS REST"| REDIS
    API -->|"asyncio.gather (timeout 6s/18s)"| CONN
    API -->|"Kandidat mentah + current_price (< 2ms lokal)"| MATCH
```

### Alur Data Terhubung (Step-by-Step)
1. **Inisialisasi Pengaturan (`popup.js` -> `chrome.storage.sync`):** User mengisi `backendUrl`, `apiKey`, dan `githubRepo` di popup. Nilai disimpan di `chrome.storage.sync` sehingga otomatis tersedia bagi `background.js`.
2. **Deteksi PDP (`content.js`):** Saat user membuka halaman produk di Tokopedia, Shopee, atau Lazada, `MutationObserver` + hook `history.pushState`/`replaceState` memicu `evaluatePage()`. Jika URL lolos `isProductDetailPage()`, `extractProductInfo()` mengambil judul dan harga, lalu `cleanProductTitle()` membersihkan spam.
3. **Permintaan Perbandingan (`content.js` -> `background.js`):** `content.js` mengirim pesan `{ type: "COMPARE_PRICES", payload: { query, source, currentPrice } }`.
4. **Session Cache & Proxy (`background.js`):** Service Worker mengecek `chrome.storage.session` (TTL 30 menit). Jika miss, `background.js` mengirim `GET {backendUrl}/api/compare?q=...&source=...&current_price=...` dengan header `X-API-Key`.
5. **Validasi, Cache Redis & Agregasi Paralel (`main.py` -> `cache.py` -> `connectors/`):**
   - `CORSMiddleware` memvalidasi origin regex `^(chrome-extension://.*|http://localhost:\d+)$`.
   - `verify_api_key` memvalidasi header `X-API-Key` dengan `hmac.compare_digest`.
   - `PriceCache.get()` mengecek Upstash Redis (TTL 3 jam).
   - Jika miss, 3 connector (`TokopediaConnector`, `ShopeeConnector`, `LazadaConnector`) dijalankan paralel via `asyncio.gather(..., return_exceptions=True)` dengan batas timeout adaptif (`6.0s` untuk `mock`/`affiliate`, `18.0s` untuk `scraper`). Jika ada yang gagal/timeout, backend tetap mengembalikan hasil marketplace lain dengan `partial: true` dan daftar `failed_sources`.
6. **Penyaringan & Deterministic Matching (`matcher.py`):**
   - `filter_by_anchor_price()` membuang kandidat di luar `40%–160%` dari `anchor_price` (`current_price`, atau median jika `current_price == 0`).
   - `match_products_deterministic()` menjalankan *Negative Keyword Gate* (anti-aksesoris/bekas/DP), *Hard-Spec & Model Code Extractor* (kapasitas/berat/kode model), dan *RapidFuzz Weighted Scoring* (`< 2 ms` di CPU lokal, 100% tanpa AI API).
7. **Render UI (`content.js`):** Hasil JSON dikirim balik ke `content.js` dan dirender di dalam Shadow DOM.

---

## 3. Penjelasan Rinci Modul Extension (`/extension`)

### 3.1 `extension/manifest.json`
- **`manifest_version: 3`**: Menggunakan standar Manifest V3 terbaru Chromium.
- **`permissions`**:
  - `"storage"`: Mengakses `chrome.storage.session` (cache RAM sesi), `chrome.storage.sync` (pengaturan user), dan `chrome.storage.local` (cache update GitHub 24 jam).
  - `"tabs"`: Membuka tab pencarian baru pada **Mode Cepat** (`chrome.tabs.create`).
  - `"alarms"`: Menjadwalkan pengecekan update otomatis tiap 24 jam (`chrome.alarms`).
- **`host_permissions`**: Memberi izin jaringan ke `*.tokopedia.com`, `*.shopee.co.id`, `*.lazada.co.id`, `api.github.com`, `http://localhost:8000/*`, dan `https://*/*` agar `background.js` dapat memanggil URL backend custom user tanpa error CORS/izin.
- **`background`**: Mendaftarkan `background.js` sebagai ES Module Service Worker (`"type": "module"`).
- **`content_scripts`**: Menyuntikkan `content.js` pada `document_idle` di ketiga domain marketplace target.

### 3.2 `extension/background.js` (JavaScript ES6+ Service Worker)
- **Konstanta:**
  - `DEFAULT_SETTINGS`: Nilai awal `{ backendUrl: "http://localhost:8000", apiKey: "", githubRepo: "andiarman/shop" }`.
  - `SESSION_CACHE_TTL_MS`: `1800000` ms (30 menit) untuk masa berlaku cache di `chrome.storage.session`.
  - `UPDATE_CHECK_TTL_MS`: `86400000` ms (24 jam) untuk masa berlaku cache rilis GitHub di `chrome.storage.local`.
  - `UPDATE_ALARM_NAME`: `"cekharga_daily_update_check"`.
- **Fungsi-fungsi:**
  1. `compareSemver(a, b)`: Memecah string versi SemVer (menghapus prefix `v`), membandingkan angka major/minor/patch, dan mengembalikan `1` (`a > b`), `-1` (`a < b`), atau `0` (sama).
  2. `getSettings()`: Mengambil konfigurasi dari `chrome.storage.sync` dengan fallback `DEFAULT_SETTINGS`, serta membersihkan trailing slash pada `backendUrl`.
  3. `makeCacheKey(source, query, currentPrice)`: Membentuk kunci deterministik `cmp:{source}:{normalized_query}:{price}` untuk penyimpanan `chrome.storage.session`.
  4. `getSessionCache(key)`: Membaca entri cache dari `chrome.storage.session`. Jika umur data melewati `SESSION_CACHE_TTL_MS`, entri dihapus dan mengembalikan `null`.
  5. `setSessionCache(key, data)`: Menyimpan `{ timestamp, data }` ke `chrome.storage.session`.
  6. `handleComparePrices({ query, source, currentPrice })`:
     - Memastikan `backendUrl` dan `apiKey` terisi (jika kosong, mengembalikan `needsConfig: true`).
     - Mengecek `getSessionCache(cacheKey)`.
     - Melakukan `fetch` ke `/api/compare` dengan header `X-API-Key` dan `AbortController` timeout 25 detik.
     - Menangani status `401`/`403` (`authError: true`), HTTP error lain, dan timeout/network error.
     - Menyimpan hasil sukses ke `chrome.storage.session`.
  7. `handleQuickCompare({ query, marketplaces })`: Membentuk URL pencarian yang sudah diurutkan termurah (`ob=3` di Tokopedia, `order=asc&sortBy=price` di Shopee, `sort=priceasc` di Lazada) dan membukanya di tab baru (`active: false`) menggunakan session login browser user.
  8. `checkForUpdates(force = false)`: Mengecek `https://api.github.com/repos/{repo}/releases/latest`. Jika `force === false` dan cache lokal berumur `< 24 jam`, mengembalikan hasil cache. Jika ada versi lebih baru, memanggil `updateActionBadge(true)`.
  9. `updateActionBadge(hasUpdate)`: Menampilkan badge merah `"NEW"` pada ikon ekstensi jika ada versi baru, atau mengosongkannya jika sudah terbaru.
- **Event Listeners:**
  - `chrome.runtime.onInstalled`: Membuat alarm 24 jam dan menjalankan `checkForUpdates(false)`.
  - `chrome.runtime.onStartup`: Menjalankan `checkForUpdates(false)` saat browser dibuka.
  - `chrome.alarms.onAlarm`: Menjalankan `checkForUpdates(false)` saat alarm berbunyi.
  - `chrome.runtime.onMessage`: Router pesan untuk `COMPARE_PRICES`, `OPEN_QUICK_COMPARE`, `CHECK_UPDATE`, dan `CLEAR_SESSION_CACHE` (`return true` untuk respons asinkron).

### 3.3 `extension/content.js` (JavaScript ES6+ + Shadow DOM)
- **Variabel State & Konstanta:**
  - `HOST_ID`: `"cekharga-id-shadow-host"`, ID elemen host Shadow DOM.
  - `LOADING_SLOW_THRESHOLD_MS`: `4000` ms batas waktu sebelum teks loading berubah menjadi `"Menghubungkan server..."`.
  - `lastProcessedUrl`, `slowTimerId`, `debounceTimerId`, `currentWidgetState`.
- **Fungsi-fungsi:**
  1. `detectMarketplace(hostname)`: Memetakan hostname menjadi `"tokopedia"`, `"shopee"`, `"lazada"`, atau `null`.
  2. `isProductDetailPage(urlString, marketplace)`: Memfilter URL ketat agar widget **hanya muncul di PDP**:
     - Shopee: regex `/-i\.\d+\.\d+/` atau `/^\/product\/\d+\/\d+/`.
     - Lazada: regex `/^\/products\/.+-i\d+(-s\d+)?\.html/`.
     - Tokopedia: minimal 2 segmen path (`/{toko}/{produk}`) dan mengecualikan segmen non-PDP (`search`, `cart`, `checkout`, `promo`, `user`, `wishlist`, `chat`, dll.).
  3. `cleanProductTitle(rawTitle)`: Menghapus tag kurung spam (`[COD]`, `(PROMO)`, `【GARANSI】`), kata kunci promosi (`TERMURAH`, `FREE ONGKIR`, `ORIGINAL 100%`, `BISA COD`, dll.), emoji, simbol pemisah, dan membatasi maksimal 12 kata pertama.
  4. `parseIdrPrice(text)`: Mengambil digit numerik dari format Rupiah dan mengembalikan integer (minimal 100).
  5. `extractProductInfo(marketplace)`: Memprioritaskan selector DOM harga varian aktif terlebih dahulu (mencegah salah harga varian dari range JSON-LD), lalu fallback ke `<script type="application/ld+json">` dan `document.title`.
  6. `formatRupiah(amount)`: Memformat angka menjadi string `"Rp..."` dengan pemisah ribuan `id-ID`.
  7. `removeWidget()`: Membersihkan `slowTimerId` dan menghapus elemen `#cekharga-id-shadow-host` dari DOM saat user keluar dari PDP.
  8. `ensureShadowWidget()`: Membuat elemen host dengan `position: fixed; bottom: 20px; right: 20px; z-index: 2147483647;`, menempelkan `attachShadow({ mode: "open" })`, menyuntikkan `<style>` terisolasi, dan memasang event listener tombol perkecil (`_`/`+`), `Refresh`, `Buka 3 Termurah`, dan tombol per-marketplace.
  9. `escapeHtml(str)`: Melakukan sanitasi karakter HTML (`&`, `<`, `>`, `"`) sebelum rendering untuk mencegah XSS dari judul produk pihak ketiga.
  10. `runLiveCompare(shadow)`: Mengatur timer 4 detik untuk perubahan teks loading, mengirim `COMPARE_PRICES` ke `background.js`, dan memanggil `renderApiResults()`.
  11. `renderApiResults(container, data, fromSessionCache)`: Merender banner peringatan jika `data.partial === true` beserta `data.failed_sources`, statistik waktu & status cache, dan hingga 8 kartu hasil produk (`marketplace`, `is_official`, `title`, `price`, `discount_percent`, `shop_name`, `shop_location`, `url`).
  12. `evaluatePage()` & `scheduleEvaluation()`: Mengevaluasi URL & DOM dengan debounce 600ms; memasang atau mencabut widget sesuai hasil `isProductDetailPage()`.
- **SPA Navigation Hooks:** Membungkus `history.pushState` dan `history.replaceState`, mendengarkan `popstate`, serta menjalankan `MutationObserver` ringan yang hanya memicu evaluasi ulang ketika `window.location.href !== lastProcessedUrl`.

### 3.4 `extension/popup.html` & `extension/popup.js`
- `popup.html`: Menyediakan form input `#backend-url`, `#api-key`, `#github-repo`, banner update `#update-banner`, serta tombol `#save-btn`, `#check-update-btn`, dan `#clear-cache-btn`.
- `popup.js`:
  - `renderUpdateState(res)`: Menampilkan atau menyembunyikan `#update-banner` beserta tautan unduh `.zip` dari GitHub Release terbaru.
  - Listener `DOMContentLoaded`: Menampilkan versi dari `chrome.runtime.getManifest().version`, mengisi input dari `chrome.storage.sync`, dan memicu `CHECK_UPDATE` (`force: false`).
  - Listener `saveBtn`: Menyimpan `backendUrl`, `apiKey`, dan `githubRepo` ke `chrome.storage.sync`.
  - Listener `checkUpdateBtn`: Mengirim `{ type: "CHECK_UPDATE", force: true }` ke `background.js`.
  - Listener `clearCacheBtn`: Mengirim `{ type: "CLEAR_SESSION_CACHE" }` ke `background.js`.

---

## 4. Penjelasan Rinci Modul Backend (`/backend`)

### 4.1 `backend/config.py` (Python + Pydantic Settings)
- **Kelas `Settings(BaseSettings)`**: Membaca variabel dari `.env` atau environment OS:
  - Keamanan & mode: `api_key`, `connector_mode` (`"mock" | "affiliate" | "scraper"`).
  - Cache: `upstash_redis_rest_url`, `upstash_redis_rest_token`, `cache_ttl_seconds` (`10800` detik = 3 jam).
  - Timeout adaptif: `timeout_fast_seconds` (`6.0`), `timeout_scraper_seconds` (`18.0`), dan properti `@property active_connector_timeout` yang otomatis memilih timeout sesuai `connector_mode`.
  - Rate limiting: `rate_limit_per_minute` (`30` request/menit per `X-API-Key`).
  - Kredensial Marketplace & Scraper: kredensial affiliate Shopee/Tokopedia-TikTok/Lazada, serta token Firecrawl/Apify.
- **Fungsi `get_settings()`**: Menggunakan `@lru_cache` agar objek `Settings` hanya di-parse sekali.

### 4.2 `backend/cache.py` (Python Async + Upstash Redis)
- **Kelas `PriceCache`**:
  - `__init__(self, settings)`: Menginisialisasi `upstash_redis.asyncio.Redis` hanya jika `upstash_redis_rest_url` dan `upstash_redis_rest_token` terisi.
  - `build_key(query, source, current_price, mode)` (`@staticmethod`): Menormalkan query dan menghasilkan SHA-256 pendek 24 karakter berawalan `cekharga:cmp:`.
  - `get(self, key)`: Mengambil JSON dari Upstash Redis secara asinkron; mengembalikan `None` secara aman jika Redis tidak aktif atau error.
  - `set(self, key, payload)`: Menyimpan JSON ke Redis menggunakan `setex` dengan TTL `10800` detik (3 jam).

### 4.3 `backend/connectors/base.py` (Kontrak Connector & Model Data)
- **Tipe `MarketplaceName`**: `Literal["tokopedia", "shopee", "lazada"]`.
- **Kelas `ProductCandidate(BaseModel)`**: Skema data terstandarisasi untuk setiap hasil produk (`id`, `marketplace`, `title`, `price`, `original_price`, `discount_percent`, `shop_name`, `shop_location`, `is_official`, `rating`, `sold_count`, `url`, `image_url`, `match_confidence`, `match_reason`).
- **Kelas Abstrak `BaseConnector(ABC)`**:
  - `search(self, query, anchor_price=0)`: Metode dispatcher yang merutekan pemanggilan ke `_search_mock`, `_search_affiliate`, atau `_search_scraper` berdasarkan `settings.connector_mode`.
  - Metode abstrak `_search_mock`, `_search_affiliate`, `_search_scraper` wajib diimplementasikan oleh tiap marketplace.

### 4.4 `backend/connectors/tokopedia.py` (`TokopediaConnector`)
- `_search_mock`: Menghasilkan 2 produk valid + 1 produk jebakan aksesoris (`tokped_trap_103`, harga 3% dari anchor) untuk menguji filter.
- `_search_affiliate`: Menandatangani request dengan HMAC-SHA256 ke API TikTok Shop / Tokopedia Partner (`/affiliate_partner/202405/products/search`) menggunakan `httpx.AsyncClient`.
- `_search_scraper`: Memanggil template Apify Web Scraper Actor dengan timeout `18.0` detik.

### 4.5 `backend/connectors/shopee.py` (`ShopeeConnector`)
- `_search_mock`: Menghasilkan 2 produk valid + 1 produk jebakan dus/DP (`shopee_trap_203`, harga 8% dari anchor).
- `_search_affiliate`: Mengirim query GraphQL `productOfferV2` ke `https://open-api.affiliate.shopee.co.id/graphql` dengan otorisasi `SHA256 Credential=...` untuk menembus *login-wall* pencarian web Shopee.
- `_search_scraper`: Template pemanggilan Apify Actor untuk Shopee.

### 4.6 `backend/connectors/lazada.py` (`LazadaConnector`)
- `_search_mock`: Menghasilkan 2 produk valid (LazMall & seller biasa).
- `_search_affiliate`: Menandatangani parameter request dengan HMAC-SHA256 (`sign_method=sha256`) ke endpoint LazOP `/marketing/product/feed`.
- `_search_scraper`: Template pemanggilan Firecrawl `/v1/scrape` dengan format `extract`.

### 4.7 `backend/matcher.py` (4-Layer Zero-AI Deterministic Matcher)
- **Konstanta:** `ANCHOR_MIN_RATIO = 0.40`, `ANCHOR_MAX_RATIO = 1.60`, `MIN_MATCH_SCORE = 0.65`, `TRAP_KEYWORDS`, `NOISE_WORDS`, `SPEC_PATTERN`, `MODEL_CODE_PATTERN`.
- **Fungsi-fungsi:**
  1. `normalize_text(text)`: Menghapus kurung, karakter non-alfanumerik, dan kata spam penjual (`NOISE_WORDS`).
  2. `extract_specs(text)`: Mengekstrak dan menormalkan satuan ukuran/kapasitas/berat (misal `250gr` -> `250g`, `liter` -> `l`).
  3. `extract_model_codes(text)`: Mengekstrak kode model alfanumerik (misal `r50i`, `g304`, `s24`) dengan mengecualikan satuan ukuran.
  4. `has_trap_mismatch(source_raw, candidate_raw)`: Menolak kandidat yang mengandung kata jebakan (`TRAP_KEYWORDS`) jika kata tersebut tidak ada di judul produk asal.
  5. `resolve_anchor_price(candidates, current_price)`: Mengembalikan `current_price` jika `> 0`; jika `0`, menghitung nilai median harga kandidat via `statistics.median`.
  6. `filter_by_anchor_price(candidates, current_price)`: Membuang kandidat yang harganya `< 40%` atau `> 160%` dari `anchor_price`.
  7. `match_products_deterministic(source_title, candidates, anchor_price=0)`: Menjalankan *Negative Keyword Gate*, pengecekan konflik spesifikasi & kode model, serta pembobotan `rapidfuzz.fuzz.token_set_ratio` / `token_sort_ratio` + kedekatan harga dalam `< 2 ms` (100% lokal tanpa AI API).

### 4.8 `backend/main.py` (FastAPI Entrypoint)
- **`CORSMiddleware`**: Mengizinkan origin hanya yang cocok dengan regex `r"^(chrome-extension://.*|http://localhost:\d+)$"`.
- **Rate Limiter & Request Coalescing**: `_rate_buckets` (*sliding window* 60 detik per `X-API-Key`) dan `_in_flight_requests` (menggabungkan request paralel identik via `asyncio.shield` agar tidak membanjiri marketplace saat tombol Refresh ditekan berkali-kali).
- **Model `CompareMeta` & `CompareResponse`**: Mengunci struktur respons JSON sesuai `docs/API_CONTRACT.md`.
- **`verify_api_key(...)`**: Dependency FastAPI yang memeriksa header `X-API-Key` (`401`), mencocokkannya dengan `hmac.compare_digest` (`403`), dan menerapkan batas `rate_limit_per_minute` (`429`).
- **`_run_connector_with_timeout(...)`**: Membungkus `connector.search()` dalam `asyncio.wait_for(..., timeout=timeout_seconds)`.
- **`_execute_compare_pipeline(...)`**: Menjalankan connector paralel, `filter_by_anchor_price()`, `match_products_deterministic()`, pengurutan harga termurah, dan penyimpanan ke Redis.
- **`health_check()` (`GET /health`)**: Mengembalikan `{"status": "ok", "connector_mode": ...}` untuk health check Fly.io/Railway/Koyeb.
- **`compare_prices(...)` (`GET /api/compare`)**: Mengecek `PriceCache.get(cache_key)`, melakukan *in-flight coalescing*, dan menjalankan `_execute_compare_pipeline()`.

---

## 5. Penjelasan Rinci CI/CD & Infrastruktur

### 5.1 `.github/workflows/release-extension.yml` (GitHub Actions)
- **Trigger:** `push` tag berpola `v*` (misal `v1.0.0`).
- **Permissions:** `contents: write` agar `GITHUB_TOKEN` berhak membuat Release dan mengunggah aset.
- **Steps pada job `validate-and-release`:**
  1. `actions/checkout@v4`: Mengambil source code repository.
  2. `Validate manifest.json and Version Tag`: Skrip Python inline yang memastikan `extension/manifest.json` ada, `manifest_version == 3`, key wajib lengkap, dan `manifest["version"]` sama persis dengan nama tag Git (tanpa huruf `v`). Menulis output `zip_name=cekharga-extension-vX.X.X.zip`.
  3. `Package Extension into Zip`: Mengompres isi folder `extension/` menjadi `cekharga-extension-vX.X.X.zip`.
  4. `softprops/action-gh-release@v3`: Mempublikasikan GitHub Release beserta file `.zip` dan release notes otomatis.

### 5.2 `backend/Dockerfile` & `backend/fly.toml`
- **`Dockerfile`**: Menggunakan base image `python:3.12-slim`, membuat user non-root `appuser`, menginstal `requirements.txt`, menyalin kode `/app`, mengekspos port `8000`, dan menjalankan `uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}`.
- **`fly.toml`**: Mengatur `primary_region = "sin"` (Singapura), `force_https = true`, `auto_stop_machines = "suspend"`, `auto_start_machines = true`, dan VM `shared-cpu-1x` (`512mb`).
