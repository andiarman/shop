# CekHarga ID — Monorepo (Extension MV3 + FastAPI AI Aggregator)

**CekHarga ID** adalah sistem pembanding harga otomatis untuk ekosistem e-commerce Indonesia (**Tokopedia / TikTok Shop**, **Shopee**, dan **Lazada**) yang terdiri dari ekstensi browser **Chrome/Brave (Manifest V3)**, backend **FastAPI (Python 3.12+)**, dan otomatisasi **GitHub Actions**.

---

## 1. Ringkasan Riset Teknologi 2026

| Komponen | Standar 2026 yang Digunakan | Alasan Teknis |
| :--- | :--- | :--- |
| **Extension State** | `chrome.storage.session` + `chrome.storage.sync` + `chrome.storage.local` | Service Worker MV3 mati setelah ~30 detik idle; `Map` di RAM akan hilang, sehingga cache hasil per query wajib memakai `chrome.storage.session`. |
| **Extension UI** | Vanilla JS (ES6+) + Shadow DOM (`mode: "open"`) | Tanpa build step (langsung *Load Unpacked* di Brave/Chrome), kebal CSS marketplace, dan tidak terblokir Brave Shields. |
| **Backend & Cache** | Python 3.12+, FastAPI, `httpx`, `upstash-redis` | HTTP REST client Upstash Redis cocok untuk container serverless (Fly.io/Railway/Koyeb) tanpa overhead TCP pool. |
| **AI Product Matching** | `google-genai` (`gemini-2.5-flash-lite` / `gemini-2.0-flash-lite`) dengan Structured JSON Output | 1x panggilan LLM (*single-shot batch*) dengan `response_schema` Pydantic untuk menyaring hingga 15 kandidat sekaligus. |
| **Data Marketplace 2026** | Shopee Affiliate GraphQL (`productOfferV2`), Tokopedia–TikTok Shop Partner API, Lazada Open Platform (`LazOP`), plus fallback scraper/Mode Cepat | Shopee menerapkan *hard login-wall* pada halaman pencarian web, sehingga backend memprioritaskan `affiliate` dan ekstensi menyediakan **Mode Cepat** berbasis session browser user. |
| **GitHub Release CI/CD** | `actions/checkout@v4` + `softprops/action-gh-release@v3` (Node 24 runtime) | Validasi `manifest.json` otomatis, zip `/extension`, dan rilis saat tag `v*` di-push. |

---

## 2. Struktur Folder Monorepo

```text
cekharga-id/
├── .github/
│   └── workflows/
│       └── release-extension.yml      # Validasi manifest, zip & publish ke GitHub Releases
├── extension/                         # Chrome/Brave Extension (Manifest V3, tanpa bundler)
│   ├── manifest.json                  # MV3 config, host_permissions, permissions
│   ├── background.js                  # Service worker: API proxy, session cache, update checker
│   ├── content.js                     # PDP detector, MutationObserver, title cleaner, Shadow DOM widget
│   ├── popup.html                     # Pengaturan Backend URL, X-API-Key, & status update
│   └── popup.js                       # Logika simpan settings & badge update GitHub
├── backend/                           # FastAPI Price Aggregator & AI Matcher (Python 3.12+)
│   ├── connectors/
│   │   ├── __init__.py
│   │   ├── base.py                    # Kontrak BaseConnector & model ProductCandidate
│   │   ├── tokopedia.py               # Connector Tokopedia / TikTok Shop (mock/affiliate/scraper)
│   │   ├── shopee.py                  # Connector Shopee (mock/affiliate productOfferV2/scraper)
│   │   └── lazada.py                  # Connector Lazada (mock/affiliate LazOP/scraper)
│   ├── main.py                        # FastAPI app, CORSMiddleware regex, X-API-Key, /api/compare
│   ├── config.py                      # Environment settings (Pydantic Settings)
│   ├── cache.py                       # Upstash Redis async/REST cache (TTL 3 jam)
│   ├── ai_matcher.py                  # Anchor-Price Filter (40%-160%) + Single-Shot Batch LLM
│   ├── requirements.txt               # Dependencies Python 3.12+
│   ├── Dockerfile                     # Siap auto-deploy ke Fly.io / Railway / Koyeb
│   └── .env.example                   # Template environment variables
├── docs/
│   └── API_CONTRACT.md                # Spesifikasi kontrak JSON Request/Response
├── .gitignore
└── README.md
```

---

## 3. Alur GitHub <> Extension (CI/CD & Auto-Update Check)

1. **Developer menaikkan versi** di `extension/manifest.json` (misal `"version": "1.1.0"`).
2. **Push tag Git:**
   ```bash
   git tag v1.1.0
   git push origin v1.1.0
   ```
3. **GitHub Actions (`.github/workflows/release-extension.yml`)** berjalan otomatis:
   - Memvalidasi bahwa `extension/manifest.json` valid, `manifest_version === 3`, dan `version` sama dengan tag `v1.1.0`.
   - Mengompresi isi folder `extension/` menjadi `cekharga-extension-v1.1.0.zip`.
   - Membuat **GitHub Release** baru dan melampirkan file `.zip` tersebut.
4. **Update Checker di `background.js`:**
   - Mengecek `https://api.github.com/repos/{OWNER}/{REPO}/releases/latest` (di-cache 24 jam di `chrome.storage.local`).
   - Jika `tag_name` terbaru lebih tinggi dari `chrome.runtime.getManifest().version`, ekstensi menampilkan badge `NEW` pada ikon ekstensi dan tombol unduh di `popup.html`.

---

## 4. Kontrak API

Lihat detail lengkap skema Request/Response JSON pada [docs/API_CONTRACT.md](./docs/API_CONTRACT.md).
