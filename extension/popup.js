// CekHarga ID — Popup Controller (popup.js)

const DEFAULT_SETTINGS = {
  backendUrl: "http://localhost:8000",
  apiKey: "",
  githubRepo: "andiarman/shop"
};

document.addEventListener("DOMContentLoaded", async () => {
  const versionEl = document.getElementById("ext-version");
  const backendUrlInput = document.getElementById("backend-url");
  const apiKeyInput = document.getElementById("api-key");
  const githubRepoInput = document.getElementById("github-repo");
  const saveBtn = document.getElementById("save-btn");
  const saveStatus = document.getElementById("save-status");
  const checkUpdateBtn = document.getElementById("check-update-btn");
  const clearCacheBtn = document.getElementById("clear-cache-btn");
  const actionStatus = document.getElementById("action-status");
  const updateBanner = document.getElementById("update-banner");
  const updateText = document.getElementById("update-text");
  const updateLink = document.getElementById("update-link");

  const manifest = chrome.runtime.getManifest();
  versionEl.textContent = `v${manifest.version}`;

  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  backendUrlInput.value = stored.backendUrl || DEFAULT_SETTINGS.backendUrl;
  apiKeyInput.value = stored.apiKey || "";
  githubRepoInput.value = stored.githubRepo || DEFAULT_SETTINGS.githubRepo;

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

  // Check cached update state on popup open
  chrome.runtime.sendMessage({ type: "CHECK_UPDATE", force: false }, renderUpdateState);

  saveBtn.addEventListener("click", async () => {
    const backendUrl = backendUrlInput.value.trim().replace(/\/+$/, "");
    const apiKey = apiKeyInput.value.trim();
    const githubRepo = githubRepoInput.value.trim();

    await chrome.storage.sync.set({ backendUrl, apiKey, githubRepo });
    saveStatus.textContent = "Pengaturan tersimpan.";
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
});
