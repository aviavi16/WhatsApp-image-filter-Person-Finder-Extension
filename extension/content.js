(function () {
  if (window.__waVisionInitialized) {
    console.log("[WA Vision] Content script already initialized.");
    return;
  }
  window.__waVisionInitialized = true;

  const logPrefix = "[WA Vision]";
  const backendUrl = "http://127.0.0.1:8000";
  const processedSignatures = new Set();
  const badgeByImage = new WeakMap();
  const state = {
    onlyMatches: false
  };

  function log(message, ...args) {
    console.log(`${logPrefix} ${message}`, ...args);
  }

  function warn(message, ...args) {
    console.warn(`${logPrefix} ${message}`, ...args);
  }

  function isElementVisible(element) {
    if (!element) {
      return false;
    }

    const style = window.getComputedStyle(element);
    if (!style || style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 100) {
      return false;
    }

    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < (window.innerHeight || document.documentElement.clientHeight) &&
      rect.left < (window.innerWidth || document.documentElement.clientWidth)
    );
  }

  function getVisibleImages() {
    return Array.from(document.querySelectorAll("img")).filter(isElementVisible);
  }

  function getImageSignature(image) {
    const source = image.currentSrc || image.src || "";
    const width = Math.round(image.getBoundingClientRect().width);
    const height = Math.round(image.getBoundingClientRect().height);
    return [source, width, height].join("|");
  }

  function badgeTextForMode(mode) {
    return mode === "person" ? "Person Found" : "Match";
  }

  function removeBadge(image) {
    const badge = badgeByImage.get(image);
    if (badge) {
      badge.remove();
      badgeByImage.delete(image);
    }
  }

  function resetImageState(image) {
    image.classList.remove(
      "wa-vision-match-image",
      "wa-vision-nonmatch-image",
      "wa-vision-hidden-nonmatch"
    );
    image.removeAttribute("data-wa-vision-match-state");
    removeBadge(image);
  }

  function resetAllHighlights() {
    document.querySelectorAll("img").forEach((image) => {
      resetImageState(image);
    });
    processedSignatures.clear();
    state.onlyMatches = false;
    log("Reset highlights and cleared scan state.");
  }

  function showOnlyMatches() {
    state.onlyMatches = true;
    document.querySelectorAll("img[data-wa-vision-match-state='non-match']").forEach((image) => {
      image.classList.add("wa-vision-hidden-nonmatch");
    });
    log("Non-matching images hidden.");
  }

  function restoreAllImages() {
    state.onlyMatches = false;
    document.querySelectorAll("img.wa-vision-hidden-nonmatch").forEach((image) => {
      image.classList.remove("wa-vision-hidden-nonmatch");
    });
    log("All images restored.");
  }

  function applyMatch(image, score, mode) {
    image.classList.remove("wa-vision-nonmatch-image", "wa-vision-hidden-nonmatch");
    image.classList.add("wa-vision-match-image");
    image.setAttribute("data-wa-vision-match-state", "match");

    removeBadge(image);
    const badge = document.createElement("div");
    badge.className = "wa-vision-match-badge";
    badge.textContent = badgeTextForMode(mode);

    const rect = image.getBoundingClientRect();
    badge.style.left = `${window.scrollX + rect.left + 8}px`;
    badge.style.top = `${window.scrollY + rect.top + 8}px`;
    document.body.appendChild(badge);
    badgeByImage.set(image, badge);
  }

  function applyNonMatch(image) {
    image.classList.remove("wa-vision-match-image");
    removeBadge(image);
    image.classList.add("wa-vision-nonmatch-image");
    image.setAttribute("data-wa-vision-match-state", "non-match");

    if (state.onlyMatches) {
      image.classList.add("wa-vision-hidden-nonmatch");
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => reject(new Error("Failed to convert blob to data URL"));
      reader.readAsDataURL(blob);
    });
  }

  async function fetchImageAsDataUrl(src) {
    const response = await fetch(src, { credentials: "omit" });
    if (!response.ok) {
      throw new Error(`Fetch failed with status ${response.status}`);
    }

    const blob = await response.blob();
    return blobToDataUrl(blob);
  }

  async function canvasImageToDataUrl(image) {
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;

    if (!width || !height) {
      throw new Error("Image has no natural size");
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");

    if (!context) {
      throw new Error("Canvas context unavailable");
    }

    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL("image/png");
  }

  async function imageElementToDataUrl(image) {
    const src = image.currentSrc || image.src || "";
    if (!src) {
      throw new Error("Image source is empty");
    }

    if (src.startsWith("data:")) {
      return src;
    }

    try {
      return await fetchImageAsDataUrl(src);
    } catch (fetchError) {
      warn("Fetch-based image extraction failed, trying canvas.", fetchError);
    }

    try {
      return await canvasImageToDataUrl(image);
    } catch (canvasError) {
      warn("Canvas image extraction failed.", canvasError);
    }

    throw new Error("Unable to read image bytes from this element");
  }

  async function postJson(url, payload) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const text = await response.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }

    if (!response.ok) {
      const detail = data.detail || data.message || data.raw || response.statusText;
      throw new Error(detail || `Request failed with status ${response.status}`);
    }

    return data;
  }

  async function syncTargetToBackend() {
    const items = await chrome.storage.local.get([
      "waVisionTargetImages",
      "waVisionBackendTargetSynced",
      "waVisionMatchMode"
    ]);

    if (!items.waVisionTargetImages || items.waVisionTargetImages.length === 0) {
      throw new Error("Upload one or more target face photos first.");
    }

    if (items.waVisionBackendTargetSynced) {
      return { status: "already-synced" };
    }

    const mode = items.waVisionMatchMode === "image" ? "image" : "person";
    log("Syncing target image to local backend...");
    const result = await postJson(`${backendUrl}/target`, {
      targetImages: items.waVisionTargetImages.map((entry) => ({
        imageData: entry.imageData,
        imageName: entry.imageName || null
      })),
      mode
    });
    await chrome.storage.local.set({ waVisionBackendTargetSynced: true });
    log("Target synced.", result);
    return result;
  }

  async function compareVisibleImages() {
    const storage = await chrome.storage.local.get([
      "waVisionThreshold",
      "waVisionTargetImages",
      "waVisionMatchMode"
    ]);

    const mode = storage.waVisionMatchMode === "image" ? "image" : "person";
    const threshold = typeof storage.waVisionThreshold === "number"
      ? storage.waVisionThreshold
      : mode === "person"
        ? 0.45
        : 0.8;

    if (!storage.waVisionTargetImages || storage.waVisionTargetImages.length === 0) {
      throw new Error("Upload one or more target face photos first.");
    }

    try {
      await syncTargetToBackend();
    } catch (error) {
      warn("Target sync failed before scan.", error);
      throw error;
    }

    const visibleImages = getVisibleImages();
    log(`Found ${visibleImages.length} visible <img> elements on the page.`);

    if (visibleImages.length === 0) {
      warn("No visible images found. Open a chat with image messages loaded, then scan again.");
      return { count: 0, matchedCount: 0 };
    }

    let processedCount = 0;
    let matchedCount = 0;
    let bestScoreSeen = 0;
    let facesDetectedTotal = 0;

    for (const image of visibleImages) {
      const signature = getImageSignature(image);
      if (processedSignatures.has(signature)) {
        continue;
      }

      processedSignatures.add(signature);
      processedCount += 1;

      try {
        resetImageState(image);
        const imageData = await imageElementToDataUrl(image);
        const result = await postJson(`${backendUrl}/compare`, {
          imageData,
          mode,
          threshold,
          imageName: image.alt || null
        });

        const bestScore = typeof result.bestScore === "number" ? result.bestScore : 0;
        const facesDetected = typeof result.facesDetected === "number" ? result.facesDetected : 0;
        const isMatch = Boolean(result.isMatch);
        bestScoreSeen = Math.max(bestScoreSeen, bestScore);
        facesDetectedTotal += facesDetected;

        if (isMatch) {
          matchedCount += 1;
          applyMatch(image, bestScore, mode);
          if (mode === "person") {
            log(
              `MATCH image #${processedCount} personFound=true faces=${facesDetected} bestScore=${bestScore.toFixed(2)}`
            );
          } else {
            log(`MATCH image #${processedCount} bestScore=${bestScore.toFixed(2)}`);
          }
        } else {
          applyNonMatch(image);
          if (mode === "person" && facesDetected === 0) {
            log(`SKIP image #${processedCount} reason=no_face_detected`);
          } else if (mode === "person") {
            log(`NON_MATCH image #${processedCount} bestScore=${bestScore.toFixed(2)} faces=${facesDetected}`);
          } else {
            log(`NON_MATCH image #${processedCount} bestScore=${bestScore.toFixed(2)}`);
          }
        }
      } catch (error) {
        warn(`SKIP image #${processedCount} reason=unreadable`, error);
      }
    }

    log(`Scan finished. Processed ${processedCount} new visible images, ${matchedCount} matches.`);
    return {
      count: processedCount,
      matchedCount,
      bestScore: Number(bestScoreSeen.toFixed(2)),
      facesDetected: facesDetectedTotal,
      thresholdUsed: Number(threshold.toFixed(2))
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return false;
    }

    if (message.type === "WA_VISION_FIND_VISIBLE_PERSONS" || message.type === "WA_VISION_SCAN_VISIBLE_IMAGES") {
      (async () => {
        try {
          const result = await compareVisibleImages();
          sendResponse({ ok: true, ...result });
        } catch (error) {
          console.error(`${logPrefix} Scan failed`, error);
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      })();
      return true;
    }

    if (message.type === "WA_VISION_RESET_HIGHLIGHTS") {
      try {
        resetAllHighlights();
        sendResponse({ ok: true });
      } catch (error) {
        console.error(`${logPrefix} Reset failed`, error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return false;
    }

    if (message.type === "WA_VISION_SHOW_ONLY_MATCHES") {
      try {
        showOnlyMatches();
        sendResponse({ ok: true });
      } catch (error) {
        console.error(`${logPrefix} Show-only failed`, error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return false;
    }

    if (message.type === "WA_VISION_RESTORE_ALL_IMAGES") {
      try {
        restoreAllImages();
        sendResponse({ ok: true });
      } catch (error) {
        console.error(`${logPrefix} Restore failed`, error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return false;
    }

    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }

    if (changes.waVisionTargetImages || changes.waVisionMatchMode || changes.waVisionThreshold) {
      resetAllHighlights();
      log("Scan settings changed. Cleared previous scan state.");
    }
  });

  log("Content script loaded. Ready to find people in visible WhatsApp photos.");
})();
