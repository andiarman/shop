// CekHarga ID — Clean Zero-Key Popup Controller (extension/popup.js)

const syncChannel = typeof BroadcastChannel !== "undefined"
  ? new BroadcastChannel("cekharga_sync_v1")
  : null;

function formatRupiah(amount) {
  return "Rp" + (Number(amount) || 0).toLocaleString("id-ID");
}

document.addEventListener("DOMContentLoaded", async () => {
  const versionEl = document.getElementById("ext-version");
  const userLocationInput = document.getElementById("user-location");
  const saveBtn = document.getElementById("save-btn");
  const saveStatus = document.getElementById("save-status");
  const checkUpdateBtn = document.getElementById("check-update-btn");
  const clearCacheBtn = document.getElementById("clear-cache-btn");
  const actionStatus = document.getElementById("action-status");
  const updateBanner = document.getElementById("update-banner");
  const updateText = document.getElementById("update-text");
  const updateLink = document.getElementById("update-link");
  const watchlistList = document.getElementById("watchlist-list");
  const exportBtn = document.getElementById("export-btn");
  const importBtn = document.getElementById("import-btn");
  const importFileInput = document.getElementById("import-file-input");
  const backupStatus = document.getElementById("backup-status");

  const manifest = chrome.runtime.getManifest();
  versionEl.textContent = `v${manifest.version}`;

  const stored = await chrome.storage.sync.get({ userLocation: "" });
  userLocationInput.value = stored.userLocation || "";

  function renderUpdateState(res) {
    if (!res || !res.ok) return;
    if (res.hasUpdate) {
      updateBanner.classList.add("visible");
      updateText.textContent = `Versi baru v${res.latestVersion} tersedia (saat ini v${res.currentVersion}).`;
      updateLink.href = res.downloadUrl || res.releaseUrl;
    } else {
      updateBanner.classList.remove("visible");
    }
  }

  function renderWatchlist(items) {
    if (!Array.isArray(items) || items.length === 0) {
      watchlistList.innerHTML = `<div class="watch-meta">Belum ada produk dipantau. Klik "Pantau" di halaman produk.</div>`;
      return;
    }
    watchlistList.innerHTML = "";
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "watch-item";

      const info = document.createElement("div");
      info.className = "watch-info";

      const title = document.createElement("div");
      title.className = "watch-title";
      title.textContent = item.query;

      const meta = document.createElement("div");
      meta.className = "watch-meta";
      meta.textContent = `Target: ${formatRupiah(item.targetPrice)} • ${String(item.source || "").toUpperCase()}`;

      info.appendChild(title);
      info.appendChild(meta);

      const delBtn = document.createElement("button");
      delBtn.className = "watch-del";
      delBtn.textContent = "Hapus";
      delBtn.addEventListener("click", () => {
        chrome.runtime.sendMessage({ type: "REMOVE_WATCHLIST", id: item.id }, (res) => {
          renderWatchlist(res?.items || []);
        });
      });

      row.appendChild(info);
      row.appendChild(delBtn);
      watchlistList.appendChild(row);
    }
  }

  chrome.runtime.sendMessage({ type: "CHECK_UPDATE", force: false }, renderUpdateState);
  chrome.runtime.sendMessage({ type: "GET_WATCHLIST" }, (res) => {
    renderWatchlist(res?.items || []);
  });

  saveBtn.addEventListener("click", async () => {
    const userLocation = userLocationInput.value.trim();
    await chrome.storage.sync.set({ userLocation });
    if (syncChannel) {
      syncChannel.postMessage({ type: "LOCATION_CHANGED", payload: { userLocation } });
    }
    chrome.runtime.sendMessage({ type: "BROADCAST_LOCATION_CHANGED", userLocation });
    saveStatus.textContent = "Lokasi tujuan tersimpan & disinkronkan.";
    setTimeout(() => {
      saveStatus.textContent = "";
    }, 2500);
  });

  checkUpdateBtn.addEventListener("click", () => {
    actionStatus.textContent = "Memeriksa rilis GitHub...";
    chrome.runtime.sendMessage({ type: "CHECK_UPDATE", force: true }, (res) => {
      if (!res || !res.ok) {
        actionStatus.textContent = res?.error || "Gagal mengecek update.";
        return;
      }
      renderUpdateState(res);
      actionStatus.textContent = res.hasUpdate
        ? `Update ditemukan: v${res.latestVersion}`
        : `Sudah versi terbaru (v${res.currentVersion}).`;
    });
  });

  clearCacheBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "CLEAR_SESSION_CACHE" }, () => {
      actionStatus.textContent = "Cache sesi dibersihkan.";
      setTimeout(() => {
        actionStatus.textContent = "";
      }, 2500);
    });
  });

  exportBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "EXPORT_ALL_DATA" }, async (res) => {
      if (!res?.ok) return;
      const backup = {
        app: "CekHarga ID",
        version: 2,
        exportedAt: new Date().toISOString(),
        settings: {
          userLocation: res.userLocation || ""
        },
        watchlist: Array.isArray(res.watchlist) ? res.watchlist : [],
        priceHistory: Array.isArray(res.priceHistory) ? res.priceHistory : []
      };

      const jsonStr = JSON.stringify(backup, null, 2);
      const dateTag = new Date().toISOString().slice(0, 10);
      let blob;
      let filename = `cekharga-backup-${dateTag}.json`;

      if (typeof CompressionStream !== "undefined") {
        const compressedStream = new Blob([jsonStr])
          .stream()
          .pipeThrough(new CompressionStream("gzip"));
        blob = await new Response(compressedStream).blob();
        filename = `cekharga-backup-${dateTag}.json.gz`;
      } else {
        blob = new Blob([jsonStr], { type: "application/json" });
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);

      const kb = Math.max(1, Math.round((blob.size / 1024) * 10) / 10);
      backupStatus.textContent = `Backup diekspor (${backup.watchlist.length} pantauan, ${backup.priceHistory.length} riwayat, ${kb} KB).`;
      setTimeout(() => {
        backupStatus.textContent = "";
      }, 3500);
    });
  });

  importBtn.addEventListener("click", () => {
    importFileInput.click();
  });

  importFileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      let text = "";
      const headBytes = new Uint8Array(await file.slice(0, 2).arrayBuffer());
      const isGzip =
        file.name.toLowerCase().endsWith(".gz") ||
        (headBytes.length === 2 && headBytes[0] === 0x1f && headBytes[1] === 0x8b);

      if (isGzip) {
        if (typeof DecompressionStream === "undefined") {
          backupStatus.textContent = "Browser tidak mendukung DecompressionStream Gzip.";
          return;
        }
        const decompressedStream = file.stream().pipeThrough(new DecompressionStream("gzip"));
        text = await new Response(decompressedStream).text();
      } else {
        text = await file.text();
      }

      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || (!Array.isArray(parsed.watchlist) && !Array.isArray(parsed.priceHistory))) {
        backupStatus.textContent = "Format file backup tidak valid.";
        return;
      }

      if (parsed.settings && typeof parsed.settings.userLocation === "string") {
        await chrome.storage.sync.set({ userLocation: parsed.settings.userLocation });
        userLocationInput.value = parsed.settings.userLocation;
        chrome.runtime.sendMessage({
          type: "BROADCAST_LOCATION_CHANGED",
          userLocation: parsed.settings.userLocation
        });
      }

      chrome.runtime.sendMessage(
        {
          type: "IMPORT_ALL_DATA",
          payload: {
            watchlist: parsed.watchlist,
            priceHistory: parsed.priceHistory
          }
        },
        () => {
          renderWatchlist(Array.isArray(parsed.watchlist) ? parsed.watchlist.slice(0, 25) : []);
          backupStatus.textContent = "Backup berhasil dipulihkan ke IndexedDB.";
        }
      );
    } catch {
      backupStatus.textContent = "Gagal membaca file JSON.";
    } finally {
      importFileInput.value = "";
      setTimeout(() => {
        backupStatus.textContent = "";
      }, 3000);
    }
  });
});
