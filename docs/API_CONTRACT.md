# API Contract — CekHarga ID (`/api/compare`)

Dokumen ini mengunci skema JSON Request & Response antara **Extension (`/extension`)** dan **Backend (`/backend`)** agar 100% sinkron.

---

## 1. Endpoint

`GET /api/compare`

### Query Parameters

| Parameter | Tipe | Wajib | Default | Deskripsi |
| :--- | :--- | :--- | :--- | :--- |
| `q` | `string` | Ya | - | Judul produk yang sudah dibersihkan dari spam penjual (min. 2 karakter). |
| `source` | `string` | Ya | - | Marketplace asal halaman PDP user: `"tokopedia"`, `"shopee"`, atau `"lazada"`. |
| `current_price` | `integer` | Tidak | `0` | Harga produk saat ini (IDR) di halaman PDP sebagai jangkar (*anchor price*). |

### Request Headers

| Header | Tipe | Wajib | Deskripsi |
| :--- | :--- | :--- | :--- |
| `X-API-Key` | `string` | Ya | Kunci autentikasi API yang disimpan user di `chrome.storage.sync` via popup ekstensi. |

---

## 2. Response `200 OK`

```json
{
  "query": "Apple iPhone 15 Pro 256GB",
  "source": "tokopedia",
  "anchor_price": 18500000,
  "cached": false,
  "partial": false,
  "failed_sources": [],
  "connector_mode": "mock",
  "results": [
    {
      "id": "shopee_10293847",
      "marketplace": "shopee",
      "title": "Apple iPhone 15 Pro 256GB Garansi Resmi iBox",
      "price": 17999000,
      "original_price": 19499000,
      "discount_percent": 8,
      "shop_name": "iBox Official Shop",
      "shop_location": "Jakarta Pusat",
      "is_official": true,
      "rating": 4.9,
      "sold_count": 1240,
      "url": "https://shopee.co.id/product/10293847",
      "image_url": "https://down-id.img.susercontent.com/file/example.jpg",
      "match_confidence": 0.96,
      "match_reason": "Varian kapasitas 256GB dan model iPhone 15 Pro identik"
    }
  ],
  "meta": {
    "total_candidates": 18,
    "after_anchor_filter": 10,
    "after_ai_match": 4,
    "elapsed_ms": 615
  }
}
```

### Penjelasan Field Utama

- `query` (`string`): Query pencarian yang diproses.
- `source` (`string`): Marketplace asal (`tokopedia` | `shopee` | `lazada`).
- `anchor_price` (`integer`): Harga jangkar yang dipakai untuk filter outlier (40%–160%). Jika `current_price > 0`, memakai `current_price`; jika `0`, fallback ke median harga kandidat.
- `cached` (`boolean`): `true` jika hasil diambil dari cache Redis Upstash (TTL 3 jam).
- `partial` (`boolean`): `true` jika minimal satu marketplace gagal/timeout, namun marketplace lain berhasil mengembalikan hasil (graceful degradation, tidak pernah HTTP 500 karena 1 connector mati).
- `failed_sources` (`string[]`): Daftar nama marketplace yang gagal/timeout, contoh: `["shopee"]`.
- `connector_mode` (`string`): Mode connector aktif (`"mock"`, `"affiliate"`, atau `"scraper"`).
- `results` (`array`): Daftar produk termurah yang lolos Anchor Filter & AI Batch Matcher, diurutkan dari `price` termurah ke termahal.
- `meta` (`object`): Statistik pipeline (`total_candidates`, `after_anchor_filter`, `after_ai_match`, `elapsed_ms`).

---

## 3. Error Responses

- `401 Unauthorized`: Header `X-API-Key` tidak ada.
  ```json
  { "detail": "Missing X-API-Key header" }
  ```
- `403 Forbidden`: Header `X-API-Key` tidak valid.
  ```json
  { "detail": "Invalid API Key" }
  ```
- `422 Unprocessable Entity`: Parameter query tidak valid (misal `q` kosong atau `source` bukan salah satu dari `tokopedia`/`shopee`/`lazada`).
