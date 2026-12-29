# CekHarga ID — Ekstensi Pembanding Harga Marketplace (100% Standalone MV3)

**CekHarga ID** adalah ekstensi Chrome/Brave (Manifest V3) **100% Standalone** (tanpa backend, tanpa server, tanpa API Key, dan tanpa AI API) untuk membandingkan harga produk termurah di **Tokopedia (termasuk TikTok Shop)**, **Shopee**, dan **Lazada** langsung di dalam browser Anda.

---

## 1. Arsitektur 100% Standalone

- **Zero-Backend & Zero-API-Key:** Seluruh pencarian marketplace (`extension/fetcher.js`) dan pencocokan produk (`extension/matcher.js`) berjalan langsung di dalam Service Worker MV3 menggunakan `host_permissions` dan sesi login browser user (`credentials: "include"`).
- **4-Layer Zero-AI Deterministic Matcher (`extension/matcher.js`):**
  1. **Anchor-Price Filter (40%–160%):** Membuang outlier harga ekstrem terhadap harga varian aktif di PDP.
  2. **Negative Keyword Gate:** Menolak aksesoris, casing, tempered glass, dus kosong, barang bekas/second, dan DP.
  3. **Unit Equivalence, Variant Tier & Multi-Pack Guard:** Menyamakan `1kg == 1000g`, `1l == 1000ml`, `1tb == 1000gb`; memisahkan varian (`R50i` vs `R50i NC`, `Pro` vs reguler); serta menolak jebakan multi-pack/bundling (`2pcs`, `isi 3`, `bundling`).
  4. **Pure JS Fuzzy Scoring:** `tokenSetRatio` (65%) + `tokenSortRatio` (35%) + bonus kode model + kedekatan harga (`>= 0.65`).
- **Ketahanan & Fitur Lokal:**
  - Cache sesi di `chrome.storage.session` (TTL 30 menit) + *in-flight request coalescing*.
  - *Circuit Breaker* per marketplace (3x gagal -> skip 5 menit).
  - Riwayat harga lokal FIFO maks 500 produk (`chrome.storage.local`) untuk mendeteksi diskon palsu.
  - Watchlist turun harga (maks 25 item) + `chrome.alarms` tiap 6 jam + `chrome.notifications`.
  - Remote `selectors.json` dari GitHub (cache 24 jam) + Update Checker GitHub Releases (`andiarman/shop`).

---

## 2. Struktur Folder

```text
cekharga-id/
├── .github/
│   └── workflows/
│       └── release-extension.yml   # Validasi manifest.json & rilis .zip otomatis
├── extension/
│   ├── manifest.json               # MV3 config & host_permissions marketplace
│   ├── fetcher.js                  # Direct fetcher Tokopedia GraphQL, Lazada AJAX, Shopee v4
│   ├── matcher.js                  # Pure JS 4-Layer Zero-AI Deterministic Matcher
│   ├── background.js               # Service Worker: cache, circuit breaker, history, watchlist
│   ├── content.js                  # PDP detector, active variant price, Shadow DOM widget
│   ├── selectors.json              # Remote DOM selector fallback via GitHub
│   ├── popup.html                  # Pengaturan lokasi, GitHub repo, & daftar pantauan
│   └── popup.js                    # Controller popup pengaturan & watchlist
├── .gitignore
└── README.md
```

---

## 3. Cara Memasang di Brave / Chrome Browser

1. Buka `brave://extensions` (atau `chrome://extensions`).
2. Aktifkan **Developer mode** di pojok kanan atas.
3. Klik **Load unpacked**, lalu pilih folder `extension/` dari repository ini.
4. Buka halaman produk (PDP) di **Tokopedia**, **Shopee**, atau **Lazada** — widget **CekHarga ID** langsung bekerja otomatis tanpa konfigurasi server atau kunci API apa pun.
