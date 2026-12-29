# Panduan Deploy Backend & Koneksi ke Brave/Chrome Browser

## 1. Deploy Backend dari GitHub (Fly.io atau Railway)

> **Catatan:** Gunakan **Fly.io** (region `sin` Singapura), **Railway**, atau **Koyeb** untuk menghindari *cold start* 30–50 detik seperti Render Free Tier.

### Opsi A: Fly.io (Disarankan — Region `sin` dekat Indonesia)
1. Masuk ke folder `backend`:
   ```bash
   cd backend
   fly launch --no-deploy
   ```
2. Set environment secrets:
   ```bash
   fly secrets set API_KEY="ganti-dengan-api-key-rahasia" \
     CONNECTOR_MODE="mock" \
     UPSTASH_REDIS_REST_URL="https://xxx.upstash.io" \
     UPSTASH_REDIS_REST_TOKEN="xxx" \
     GEMINI_API_KEY="AIza..."
   ```
3. Deploy:
   ```bash
   fly deploy
   ```
4. Catat URL aplikasi Anda, misal `https://cekharga-id-api.fly.dev`.

### Opsi B: Railway (Auto-Deploy dari GitHub)
1. Buat project baru di Railway -> **Deploy from GitHub repo**.
2. Pilih repository `cekharga-id`, lalu atur **Root Directory** ke `/backend`.
3. Railway otomatis mendeteksi `backend/Dockerfile`.
4. Tambahkan Variables (`API_KEY`, `CONNECTOR_MODE`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `GEMINI_API_KEY`).
5. Aktifkan domain publik di tab **Settings -> Networking**.

---

## 2. Tes Lokal Backend (Tanpa API Key Eksternal)

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate   # Windows
pip install -r requirements.txt
copy .env.example .env
uvicorn main:app --reload --port 8000
```
Uji health check di `http://localhost:8000/health`.

---

## 3. Memasang Ekstensi di Brave / Chrome Browser

1. Buka `brave://extensions` (atau `chrome://extensions`).
2. Aktifkan **Developer mode** di pojok kanan atas.
3. Klik **Load unpacked**, lalu pilih folder `extension/` dari repository ini.
4. Klik ikon **CekHarga ID** di toolbar browser:
   - **Backend API URL:** Isi `http://localhost:8000` (lokal) atau `https://cekharga-id-api.fly.dev` (produksi).
   - **X-API-Key:** Isi sesuai nilai `API_KEY` di backend.
   - **GitHub Repo:** Isi `owner/repo` Anda untuk fitur **Update Checker** otomatis.
   - Klik **Simpan Pengaturan**.
5. Buka halaman produk (PDP) di Tokopedia, Shopee, atau Lazada. Widget **CekHarga ID** akan otomatis muncul di pojok kanan bawah dan membandingkan harga secara langsung.
