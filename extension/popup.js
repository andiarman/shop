// CekHarga ID — Popup Controller (popup.js)

const DEFAULT_SETTINGS = {
  backendUrl: "http://localhost:8000",
  apiKey: "",
  userLocation: "",
  githubRepo: "andiarman/shop"
};

function formatRupiah(amount) {
  return "Rp" + (Number(amount) || 0).toLocaleString("id-ID");
}

document.addEventListener("DOMContentLoaded", async () => {
  const versionEl = document.getElementById("ext-version");
  const backendUrlInput = document.getElementById("backend-url");
  const apiKeyInput = document.getElementById("api-key");
  const userLocationInput = document.getElementById("user-location");
  const githubRepoInput = document.getElementById("github-repo");
  const saveBtn = document.getElementById("save-btn");
  const saveStatus = document.getElementById("save-status");
  const checkUpdateBtn = document.getElementById("check-update-btn");
  const clearCacheBtn = document.getElementById("clear-cache-btn");
  const actionStatus = document.getElementById("action-status");
  const updateBanner = document.getElementById("update-banner");
  const updateText = document.getElementById("update-text");
  const updateLink = document.getElementById("update-link");
  const watchlistList = document.getElementById("watchlist-list");

  const manifest = chrome.runtime.getManifest();
  versionEl.textContent = `v${manifest.version}`;

  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  backendUrlInput.value = stored.backendUrl || DEFAULT_SETTINGS.backendUrl;
  apiKeyInput.value = stored.apiKey || "";
  userLocationInput.value = stored.userLocation || "";
  githubRepoInput.value = stored.githubRepo || DEFAULT_SETTINGS.githubRepo;

  function setSaveStatus(msg, isError = false) {
    saveStatus.textContent = msg;
    saveStatus.classList.toggle("error", isError);
    if (!isError && msg) {
      setTimeout(() => {
        saveStatus.textContent = "";
      }, 2500);
    }
  }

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
      watchlistList.innerHTML = `<div class="watch-meta">Belum ada produk dipantau. Klik "Pantau Harga" di halaman produk.</div>`;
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
    const backendUrl = backendUrlInput.value.trim().replace(/\/+$/, "");
    const apiKey = apiKeyInput.value.trim();
    const userLocation = userLocationInput.value.trim();
    const githubRepo = githubRepoInput.value.trim();

    if (backendUrl.startsWith("https://")) {
      try {
        const originPattern = `${new URL(backendUrl).origin}/*`;
        const granted = await chrome.permissions.request({ origins: [originPattern] });
        if (!granted) {
          setSaveStatus("Izin akses domain HTTPS ditolak. Pengaturan tidak disimpan.", true);
          return;
        }
      } catch {
        setSaveStatus("Format Backend URL HTTPS tidak valid.", true);
        return;
      }
    }

    await chrome.storage.sync.set({ backendUrl, apiKey, userLocation, githubRepo });
    setSaveStatus("Pengaturan tersimpan.");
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
});
