(function () {
  const targetImageInput = document.getElementById("targetImageInput");
  const targetSummary = document.getElementById("targetSummary");
  const modeSelect = document.getElementById("modeSelect");
  const thresholdInput = document.getElementById("thresholdInput");
  const thresholdValue = document.getElementById("thresholdValue");
  const findButton = document.getElementById("findButton");
  const resetButton = document.getElementById("resetButton");
  const showOnlyButton = document.getElementById("showOnlyButton");
  const restoreButton = document.getElementById("restoreButton");
  const statusText = document.getElementById("statusText");

  const backendUrl = "http://127.0.0.1:8000";

  function setStatus(message) {
    statusText.textContent = message;
  }

  function setTargetSummary(message) {
    targetSummary.textContent = message;
  }

  function getMode() {
    return modeSelect.value === "image" ? "image" : "person";
  }

  function renderThresholdLabel() {
    thresholdValue.textContent = Number(thresholdInput.value).toFixed(2);
  }

  function saveThreshold() {
    chrome.storage.local.set({ waVisionThreshold: Number(thresholdInput.value) });
  }

  function renderModeState() {
    const mode = getMode();
    findButton.textContent =
      mode === "person" ? "Find this person in visible photos" : "Run legacy image scan";
  }

  function saveModeState() {
    chrome.storage.local.set({ waVisionMatchMode: getMode() });
  }

  function applyPersonModePresetIfNeeded() {
    if (getMode() !== "person") {
      return false;
    }

    const currentThreshold = Number(thresholdInput.value);
    if (currentThreshold > 0.55) {
      thresholdInput.value = "0.45";
      renderThresholdLabel();
      saveThreshold();
      return true;
    }

    return false;
  }

  async function checkBackendHealth() {
    try {
      const response = await fetch(`${backendUrl}/health`);
      const payload = await response.json();
      if (response.ok) {
        const modelState = payload.faceModelLoaded ? "ready" : "loading";
        setStatus(`Backend ${modelState}. Upload a target face photo to begin.`);
      }
    } catch (error) {
      console.warn("[WA Vision] Backend health check failed.", error);
    }
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => reject(new Error(`Failed to read target image: ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function storeTargetImages(files) {
    const entries = await Promise.all(
      Array.from(files).map(async (file) => ({
        imageData: await readFileAsDataUrl(file),
        imageName: file.name,
        imageType: file.type,
        fileSize: file.size
      }))
    );

    await chrome.storage.local.set({
      waVisionTargetImages: entries,
      waVisionTargetImageNames: entries.map((entry) => entry.imageName),
      waVisionBackendTargetSynced: false
    });

    const summaryNames = entries.map((entry) => entry.imageName).join(", ");
    setTargetSummary(`${entries.length} target photos loaded.`);
    setStatus(`Stored ${entries.length} target photos locally.`);
    console.log("[WA Vision] Target photos selected", entries);

    try {
      const response = await fetch(`${backendUrl}/target`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          targetImages: entries.map(({ imageData, imageName }) => ({ imageData, imageName })),
          mode: getMode()
        })
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = payload.detail || payload.message || response.statusText;
        setStatus(`Target stored locally, backend sync failed: ${detail}`);
        console.warn("[WA Vision] Target sync failed", payload);
        return;
      }

      await chrome.storage.local.set({ waVisionBackendTargetSynced: true });
      setStatus(`Target photos ready: ${summaryNames}`);
      console.log("[WA Vision] Target synced to backend", payload);
    } catch (error) {
      setStatus(`Target stored locally, backend sync failed: ${error instanceof Error ? error.message : String(error)}`);
      console.warn("[WA Vision] Target sync request failed.", error);
    }
  }

  async function sendMessageToActiveTab(type) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab || typeof tab.id !== "number") {
      throw new Error("No active tab found.");
    }

    return chrome.tabs.sendMessage(tab.id, { type });
  }

  async function injectContentScriptIfNeeded() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab || typeof tab.id !== "number") {
      throw new Error("No active tab found.");
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      console.log("[WA Vision] Content script injected on demand.");
    } catch (error) {
      console.warn("[WA Vision] On-demand injection failed.", error);
    }
  }

  async function sendCommandWithInjectionFallback(type) {
    try {
      return await sendMessageToActiveTab(type);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("Receiving end does not exist")) {
        throw error;
      }

      console.warn("[WA Vision] No content script detected, injecting now and retrying.");
      await injectContentScriptIfNeeded();
      await new Promise((resolve) => setTimeout(resolve, 150));
      return sendMessageToActiveTab(type);
    }
  }

  targetImageInput.addEventListener("change", async () => {
    const files = targetImageInput.files;
    if (!files || files.length === 0) {
      return;
    }
    await storeTargetImages(files);
  });

  modeSelect.addEventListener("change", async () => {
    renderModeState();
    saveModeState();
    const presetApplied = applyPersonModePresetIfNeeded();
    setStatus(
      presetApplied
        ? "Person mode preset applied: threshold lowered to 0.45."
        : getMode() === "person"
          ? "Same-person mode selected."
          : "Legacy image similarity mode selected."
    );
  });

  thresholdInput.addEventListener("input", renderThresholdLabel);
  thresholdInput.addEventListener("change", saveThreshold);

  findButton.addEventListener("click", async () => {
    try {
      setStatus("Scanning visible photos for this person...");
      const response = await sendCommandWithInjectionFallback("WA_VISION_FIND_VISIBLE_PERSONS");
      if (response && response.ok) {
        setStatus(
          `Scan finished. Threshold ${Number(response.thresholdUsed || thresholdInput.value).toFixed(2)}, processed ${response.count} images, matches ${response.matchedCount}, best score ${Number(response.bestScore || 0).toFixed(2)}, faces detected ${response.facesDetected || 0}.`
        );
      } else {
        setStatus(`Scan failed: ${response && response.error ? response.error : "unknown error"}`);
      }
    } catch (error) {
      setStatus(`Scan failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  resetButton.addEventListener("click", async () => {
    try {
      setStatus("Resetting highlights...");
      const response = await sendCommandWithInjectionFallback("WA_VISION_RESET_HIGHLIGHTS");
      if (response && response.ok) {
        setStatus("Highlights reset.");
      } else {
        setStatus(`Reset failed: ${response && response.error ? response.error : "unknown error"}`);
      }
    } catch (error) {
      setStatus(`Reset failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  showOnlyButton.addEventListener("click", async () => {
    try {
      setStatus("Showing only matches...");
      const response = await sendCommandWithInjectionFallback("WA_VISION_SHOW_ONLY_MATCHES");
      if (response && response.ok) {
        setStatus("Only matches are visible.");
      } else {
        setStatus(`Action failed: ${response && response.error ? response.error : "unknown error"}`);
      }
    } catch (error) {
      setStatus(`Action failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  restoreButton.addEventListener("click", async () => {
    try {
      setStatus("Restoring all images...");
      const response = await sendCommandWithInjectionFallback("WA_VISION_RESTORE_ALL_IMAGES");
      if (response && response.ok) {
        setStatus("All images restored.");
      } else {
        setStatus(`Action failed: ${response && response.error ? response.error : "unknown error"}`);
      }
    } catch (error) {
      setStatus(`Action failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  chrome.storage.local.get(["waVisionThreshold", "waVisionTargetImageNames", "waVisionMatchMode"], (items) => {
    if (typeof items.waVisionThreshold === "number") {
      thresholdInput.value = String(items.waVisionThreshold);
    }
    if (items.waVisionMatchMode === "image") {
      modeSelect.value = "image";
    }
    renderThresholdLabel();
    renderModeState();
    if (items.waVisionTargetImageNames && items.waVisionTargetImageNames.length) {
      const names = items.waVisionTargetImageNames.join(", ");
      setTargetSummary(`${items.waVisionTargetImageNames.length} target photos loaded.`);
      setStatus(`Stored targets: ${names}`);
    } else {
      setTargetSummary("Upload 3-5 clear photos of the same person for best results.");
      checkBackendHealth();
    }
    const presetApplied = applyPersonModePresetIfNeeded();
    if (presetApplied && !items.waVisionTargetImageNames?.length) {
      setStatus("Person mode preset applied: threshold lowered to 0.45.");
    }
  });
})();
