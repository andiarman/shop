# Panduan 3 Langkah: Mengisi GitHub Secrets untuk Cloudflare Edge Engine

1. **Buat Cloudflare KV Namespace & Catat ID-nya:**
   - Masuk ke **Cloudflare Dashboard -> Storage & Databases -> KV -> Create a namespace** dengan nama `CEKHARGA_KV`.
   - Salin **Namespace ID** (32 karakter hex) lalu tempelkan ke `worker/wrangler.toml` pada `id = "..."`.

2. **Buat Cloudflare API Token:**
   - Masuk ke **My Profile -> API Tokens -> Create Token**.
   - Pilih template **Edit Cloudflare Workers** dan pastikan izin mencakup **Account -> Workers KV Storage: Edit** dan **Workers Scripts: Edit**.
   - Catat juga **Account ID** dari halaman utama Cloudflare Dashboard.

3. **Tambahkan 3 Secrets di Repository GitHub (`andiarman/shop`):**
   - Buka **Settings -> Secrets and variables -> Actions -> New repository secret**, lalu isi:
     - `CLOUDFLARE_API_TOKEN`: Token dari langkah 2.
     - `CLOUDFLARE_ACCOUNT_ID`: Account ID Cloudflare Anda.
     - `CLOUDFLARE_KV_NAMESPACE_ID`: Namespace ID `CEKHARGA_KV` dari langkah 1.
