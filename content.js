(() => {
  "use strict";

  const TWEET_SELECTOR = 'article[data-testid="tweet"]';
  const PHOTO_SELECTOR = '[data-testid="tweetPhoto"] img[src]';
  const STATUS_PATH_PATTERN = /^\/([^/]+)\/status\/(\d+)(?:\/|$)/;
  const TOAST_ID = "quick-link-copy-toast";
  const MAX_CANVAS_SIZE = 4096;

  let lastNavigatedTweet = null;
  let toastTimer = null;

  function isEditableTarget(target) {
    if (!(target instanceof Element)) {
      return false;
    }

    return Boolean(
      target.closest(
        'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"]'
      )
    );
  }

  function isVisible(element) {
    if (!(element instanceof Element) || !element.isConnected) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function tweetContaining(element) {
    if (!(element instanceof Element)) {
      return null;
    }

    const tweet = element.closest(TWEET_SELECTOR);
    return tweet && isVisible(tweet) ? tweet : null;
  }

  function findFocusedTweet() {
    const focusedTweet = tweetContaining(document.activeElement);
    if (focusedTweet) {
      return focusedTweet;
    }

    const focusedDescendant = document.querySelector(
      `${TWEET_SELECTOR}:focus-within`
    );
    return isVisible(focusedDescendant) ? focusedDescendant : null;
  }

  function rememberNavigatedTweet() {
    const focusedTweet = findFocusedTweet();
    if (focusedTweet) {
      lastNavigatedTweet = focusedTweet;
    }
  }

  function findSelectedTweet() {
    const focusedTweet = findFocusedTweet();
    if (focusedTweet) {
      return focusedTweet;
    }

    if (isVisible(lastNavigatedTweet)) {
      return lastNavigatedTweet;
    }

    return null;
  }

  function permalinkFromTweet(tweet) {
    const timestampLinks = Array.from(tweet.querySelectorAll("a[href]"))
      .filter((link) => link.querySelector("time"));
    const remainingLinks = Array.from(tweet.querySelectorAll('a[href*="/status/"]'));

    for (const link of [...timestampLinks, ...remainingLinks]) {
      if (link.closest(TWEET_SELECTOR) !== tweet) {
        continue;
      }

      let url;
      try {
        url = new URL(link.href, location.origin);
      } catch {
        continue;
      }

      const match = url.pathname.match(STATUS_PATH_PATTERN);
      if (!match) {
        continue;
      }

      const [, username, statusId] = match;
      return `https://x.com/${username}/status/${statusId}`;
    }

    return null;
  }

  async function writeToClipboard(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // Fall through for environments where the Clipboard API is unavailable.
      }
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();

    const copied = document.execCommand("copy");
    textarea.remove();

    if (!copied) {
      throw new Error("Copy command failed");
    }
  }

  function attachedImageElements(tweet) {
    const seen = new Set();

    return Array.from(tweet.querySelectorAll(PHOTO_SELECTOR)).filter((image) => {
      const source = image.currentSrc || image.src;
      if (
        image.closest(TWEET_SELECTOR) !== tweet ||
        !isVisible(image) ||
        !source ||
        seen.has(source)
      ) {
        return false;
      }

      try {
        const url = new URL(source, location.origin);
        if (url.hostname !== "pbs.twimg.com" || !url.pathname.startsWith("/media/")) {
          return false;
        }
      } catch {
        return false;
      }

      seen.add(source);
      return true;
    });
  }

  function originalImageUrl(source) {
    const url = new URL(source, location.origin);
    url.protocol = "https:";
    url.hostname = "pbs.twimg.com";
    url.searchParams.set("name", "orig");
    return url.href;
  }

  function captureImageLayout(images) {
    const items = images.map((image) => {
      const rect = image.getBoundingClientRect();
      return {
        url: originalImageUrl(image.currentSrc || image.src),
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        objectFit: getComputedStyle(image).objectFit || "cover"
      };
    });

    const left = Math.min(...items.map((item) => item.left));
    const top = Math.min(...items.map((item) => item.top));
    const right = Math.max(...items.map((item) => item.left + item.width));
    const bottom = Math.max(...items.map((item) => item.top + item.height));

    return {
      width: right - left,
      height: bottom - top,
      items: items.map((item) => ({
        ...item,
        left: item.left - left,
        top: item.top - top
      }))
    };
  }

  function sendRuntimeMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        resolve(response);
      });
    });
  }

  function base64ToBlob(base64, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return new Blob([bytes], { type: mimeType });
  }

  async function loadImageBitmap(url) {
    const response = await sendRuntimeMessage({
      type: "fetch-x-media",
      url
    });

    if (!response?.ok || !response.image?.base64) {
      throw new Error(response?.error || "Failed to retrieve the image");
    }

    const blob = base64ToBlob(response.image.base64, response.image.mimeType);
    return createImageBitmap(blob);
  }

  function drawBitmap(context, bitmap, item, scale) {
    const destinationX = Math.round(item.left * scale);
    const destinationY = Math.round(item.top * scale);
    const destinationWidth = Math.max(1, Math.round(item.width * scale));
    const destinationHeight = Math.max(1, Math.round(item.height * scale));

    if (item.objectFit === "contain") {
      const containScale = Math.min(
        destinationWidth / bitmap.width,
        destinationHeight / bitmap.height
      );
      const width = bitmap.width * containScale;
      const height = bitmap.height * containScale;
      context.drawImage(
        bitmap,
        destinationX + (destinationWidth - width) / 2,
        destinationY + (destinationHeight - height) / 2,
        width,
        height
      );
      return;
    }

    const sourceRatio = bitmap.width / bitmap.height;
    const destinationRatio = destinationWidth / destinationHeight;
    let sourceX = 0;
    let sourceY = 0;
    let sourceWidth = bitmap.width;
    let sourceHeight = bitmap.height;

    if (sourceRatio > destinationRatio) {
      sourceWidth = bitmap.height * destinationRatio;
      sourceX = (bitmap.width - sourceWidth) / 2;
    } else {
      sourceHeight = bitmap.width / destinationRatio;
      sourceY = (bitmap.height - sourceHeight) / 2;
    }

    context.drawImage(
      bitmap,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      destinationX,
      destinationY,
      destinationWidth,
      destinationHeight
    );
  }

  function canvasToPng(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("Failed to create a PNG image"));
        }
      }, "image/png");
    });
  }

  async function writeCanvasToClipboard(canvas) {
    const png = await canvasToPng(canvas);
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": png })
    ]);
  }

  async function copySingleImage(image) {
    const bitmap = await loadImageBitmap(originalImageUrl(image.currentSrc || image.src));

    try {
      const scale = Math.min(
        1,
        MAX_CANVAS_SIZE / bitmap.width,
        MAX_CANVAS_SIZE / bitmap.height
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d", { alpha: false });

      if (!context) {
        throw new Error("Failed to create a canvas context");
      }

      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      await writeCanvasToClipboard(canvas);
      showToast(`添付画像を${canvas.width}×${canvas.height}pxでコピーしました`);
    } finally {
      bitmap.close();
    }
  }

  async function copyAttachedImages(tweet) {
    const images = attachedImageElements(tweet);
    if (images.length === 0) {
      showToast("このポストに添付画像はありません", "error");
      return;
    }

    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      showToast("このChromeでは画像コピーを利用できません", "error");
      return;
    }

    showToast("元画像を準備しています…");

    if (images.length === 1) {
      try {
        await copySingleImage(images[0]);
      } catch (error) {
        console.error("[Quick Link Copy] Failed to copy the attached image", error);
        showToast("添付画像をコピーできませんでした", "error");
      }
      return;
    }

    const layout = captureImageLayout(images);
    const scale = Math.max(
      0.25,
      Math.min(
        window.devicePixelRatio || 1,
        2,
        MAX_CANVAS_SIZE / layout.width,
        MAX_CANVAS_SIZE / layout.height
      )
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(layout.width * scale));
    canvas.height = Math.max(1, Math.round(layout.height * scale));
    const context = canvas.getContext("2d", { alpha: false });

    if (!context) {
      showToast("画像を作成できませんでした", "error");
      return;
    }

    try {
      context.fillStyle = getComputedStyle(tweet).backgroundColor || "#000000";
      context.fillRect(0, 0, canvas.width, canvas.height);

      const results = await Promise.allSettled(
        layout.items.map(async (item) => ({
          item,
          bitmap: await loadImageBitmap(item.url)
        }))
      );
      let drawnImages = 0;

      for (const result of results) {
        if (result.status !== "fulfilled") {
          console.error("[Quick Link Copy] Failed to load an attached image", result.reason);
          continue;
        }

        drawBitmap(context, result.value.bitmap, result.value.item, scale);
        result.value.bitmap.close();
        drawnImages += 1;
      }

      if (drawnImages === 0) {
        throw new Error("No attached images could be loaded");
      }

      await writeCanvasToClipboard(canvas);
      showToast(
        images.length > 1
          ? `${drawnImages}枚の添付画像をコピーしました`
          : "添付画像をコピーしました"
      );
    } catch (error) {
      console.error("[Quick Link Copy] Failed to copy attached images", error);
      showToast("添付画像をコピーできませんでした", "error");
    }
  }

  function showToast(message, kind = "success") {
    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement("div");
      toast.id = TOAST_ID;
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.documentElement.appendChild(toast);
    }

    toast.textContent = message;
    Object.assign(toast.style, {
      position: "fixed",
      left: "50%",
      bottom: "28px",
      zIndex: "2147483647",
      transform: "translateX(-50%)",
      padding: "10px 16px",
      borderRadius: "9999px",
      color: "#ffffff",
      background: kind === "error" ? "#f4212e" : "#1d9bf0",
      boxShadow: "0 4px 16px rgba(0, 0, 0, 0.25)",
      font: "600 14px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      lineHeight: "20px",
      opacity: "1",
      transition: "opacity 160ms ease",
      pointerEvents: "none"
    });

    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.style.opacity = "0";
    }, 1600);
  }

  async function copySelectedPermalink() {
    const tweet = findSelectedTweet();
    const permalink = tweet ? permalinkFromTweet(tweet) : null;

    if (!permalink) {
      showToast("コピー対象のポストが見つかりません", "error");
      return;
    }

    try {
      await writeToClipboard(permalink);
      showToast("ポストのリンクをコピーしました");
    } catch (error) {
      console.error("[Quick Link Copy] Failed to copy permalink", error);
      showToast("リンクをコピーできませんでした", "error");
    }
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.defaultPrevented || event.isComposing || isEditableTarget(event.target)) {
        return;
      }

      if (event.key === "j" || event.key === "k") {
        window.setTimeout(rememberNavigatedTweet, 0);
        window.setTimeout(rememberNavigatedTweet, 80);
        return;
      }

      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.repeat
      ) {
        return;
      }

      const shortcut = event.key.toLowerCase();
      if (shortcut !== "c" && shortcut !== "p") {
        return;
      }

      const tweet = findSelectedTweet();
      if (!tweet) {
        return;
      }

      if (shortcut === "c" && !permalinkFromTweet(tweet)) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();

      if (shortcut === "c") {
        void copySelectedPermalink();
      } else {
        void copyAttachedImages(tweet);
      }
    },
    true
  );
})();
