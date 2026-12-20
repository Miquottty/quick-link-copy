(() => {
  "use strict";

  // X serves a redesigned DOM without data-testid attributes. The legacy
  // selectors are kept for sessions that still receive the previous markup.
  // Quoted posts are separate navigation stops, so they count as posts too.
  const TWEET_SELECTOR =
    ':is([data-navigation-stop]:has(> article), [data-slot="embedded-tweet-frame"], article[data-testid="tweet"])';
  const PHOTO_SELECTOR = 'img[src*="pbs.twimg.com/media/"]';
  const BOOKMARK_SELECTOR =
    '[data-engagement-action="bookmark"] button, button[data-testid="bookmark"], button[data-testid="removeBookmark"]';
  const COPY_BUTTON_ATTRIBUTE = "data-quick-link-copy-button";
  const COPY_SLOT_ATTRIBUTE = "data-quick-link-copy-slot";
  const IMAGE_BUTTON_ATTRIBUTE = "data-quick-link-copy-image-button";
  const IMAGE_SLOT_ATTRIBUTE = "data-quick-link-copy-image-slot";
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

  function parseStatusUrl(value) {
    try {
      const { pathname } = new URL(value, location.origin);
      const match = pathname.match(STATUS_PATH_PATTERN);
      return match
        ? { username: match[1], statusId: match[2], isExact: match[0] === pathname }
        : null;
    } catch {
      return null;
    }
  }

  function permalinkFromTweet(tweet) {
    // Timeline posts carry their own permalink; the main post on a detail page
    // does not, so fall back to the links inside it.
    let status = parseStatusUrl(tweet.getAttribute("data-href") || "");

    if (!status) {
      const links = Array.from(tweet.querySelectorAll('a[href*="/status/"]'))
        .filter((link) => link.closest(TWEET_SELECTOR) === tweet)
        .map((link) => ({
          ...parseStatusUrl(link.href),
          hasTime: Boolean(link.querySelector("time"))
        }))
        .filter((link) => link.statusId);
      const pageStatusId = parseStatusUrl(location.href)?.statusId;

      status =
        links.find((link) => link.hasTime) ||
        links.find((link) => link.statusId === pageStatusId) ||
        links.find((link) => link.isExact) ||
        links[0];
    }

    return status
      ? `https://x.com/${status.username}/status/${status.statusId}`
      : null;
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

  async function copyPermalinkForTweet(tweet) {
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

  async function copySelectedPermalink() {
    await copyPermalinkForTweet(findSelectedTweet());
  }

  function replaceWithLinkIcon(button) {
    let svg = button.querySelector("svg");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("width", "20");
      svg.setAttribute("height", "20");
      button.replaceChildren(svg);
    }

    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.style.fill = "none";
    svg.style.stroke = "currentColor";

    const upperLink = document.createElementNS("http://www.w3.org/2000/svg", "path");
    upperLink.setAttribute(
      "d",
      "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"
    );
    const lowerLink = document.createElementNS("http://www.w3.org/2000/svg", "path");
    lowerLink.setAttribute(
      "d",
      "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
    );
    svg.replaceChildren(upperLink, lowerLink);
  }

  function replaceWithImageIcon(button) {
    let svg = button.querySelector("svg");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("width", "20");
      svg.setAttribute("height", "20");
      button.replaceChildren(svg);
    }

    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.style.fill = "none";
    svg.style.stroke = "currentColor";

    const frame = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    frame.setAttribute("x", "3");
    frame.setAttribute("y", "4");
    frame.setAttribute("width", "18");
    frame.setAttribute("height", "16");
    frame.setAttribute("rx", "2");
    const sun = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    sun.setAttribute("cx", "8.5");
    sun.setAttribute("cy", "9.5");
    sun.setAttribute("r", "1.5");
    const landscape = document.createElementNS("http://www.w3.org/2000/svg", "path");
    landscape.setAttribute("d", "m21 15-5-5L5 20");
    svg.replaceChildren(frame, sun, landscape);
  }

  function customizeActionButton(button, attribute, label, replaceIcon, onClick) {
    button.removeAttribute("data-testid");
    button.removeAttribute("aria-describedby");
    button.removeAttribute("aria-expanded");
    button.removeAttribute("aria-haspopup");
    button.removeAttribute("aria-pressed");
    button.removeAttribute("data-base-ui-tooltip-trigger");
    button.setAttribute(attribute, "");
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
    button.setAttribute("type", "button");
    replaceIcon(button);
    // Drop the bookmark count and the "bookmarked" color copied from the source.
    // Keep the wrappers around the icon because they define its size.
    let iconNode = button.querySelector("svg");
    while (iconNode !== button) {
      iconNode.parentElement.replaceChildren(iconNode);
      iconNode = iconNode.parentElement;
    }
    button.classList.remove("text-brand");

    button.addEventListener("mousedown", (event) => {
      event.stopPropagation();
    });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
  }

  function cloneActionSlot(bookmarkSlot, slotAttribute) {
    const slot = bookmarkSlot.cloneNode(true);
    slot.setAttribute(slotAttribute, "");
    for (const element of [slot, ...slot.querySelectorAll("*")]) {
      element.removeAttribute("data-testid");
      element.removeAttribute("data-engagement-action");
      element.removeAttribute("id");
    }

    const button = slot.matches("button") ? slot : slot.querySelector("button");
    return button ? { slot, button } : null;
  }

  function ownSlot(tweet, attribute) {
    return Array.from(tweet.querySelectorAll(`[${attribute}]`)).find(
      (slot) => slot.closest(TWEET_SELECTOR) === tweet
    );
  }

  function addCopyButton(tweet) {
    const bookmarkButton = Array.from(tweet.querySelectorAll(BOOKMARK_SELECTOR)).find(
      (button) => button.closest(TWEET_SELECTOR) === tweet
    );
    if (!bookmarkButton) {
      return;
    }

    const actionGroup = bookmarkButton.closest('[role="group"]');
    if (!actionGroup || actionGroup.closest(TWEET_SELECTOR) !== tweet) {
      return;
    }

    // Climb to the outermost wrapper holding only the bookmark button. X may
    // nest it together with the share button inside one action group child.
    let bookmarkSlot = bookmarkButton;
    while (
      bookmarkSlot.parentElement !== actionGroup &&
      bookmarkSlot.parentElement.querySelectorAll("button").length === 1
    ) {
      bookmarkSlot = bookmarkSlot.parentElement;
    }
    const slotParent = bookmarkSlot.parentElement;

    let imageSlot = ownSlot(tweet, IMAGE_SLOT_ATTRIBUTE);
    if (!ownSlot(tweet, COPY_SLOT_ATTRIBUTE)) {
      const copyAction = cloneActionSlot(bookmarkSlot, COPY_SLOT_ATTRIBUTE);
      if (copyAction) {
        customizeActionButton(
          copyAction.button,
          COPY_BUTTON_ATTRIBUTE,
          "リンクをコピー",
          replaceWithLinkIcon,
          () => void copyPermalinkForTweet(tweet)
        );
        slotParent.insertBefore(copyAction.slot, imageSlot || bookmarkSlot);
      }
    }

    if (!imageSlot) {
      const imageAction = cloneActionSlot(bookmarkSlot, IMAGE_SLOT_ATTRIBUTE);
      if (imageAction) {
        customizeActionButton(
          imageAction.button,
          IMAGE_BUTTON_ATTRIBUTE,
          "添付画像をコピー",
          replaceWithImageIcon,
          () => void copyAttachedImages(tweet)
        );
        slotParent.insertBefore(imageAction.slot, bookmarkSlot);
        imageSlot = imageAction.slot;
      }
    }
  }

  function addCopyButtons(root = document) {
    const tweets = [];
    if (root instanceof Element && root.matches(TWEET_SELECTOR)) {
      tweets.push(root);
    }
    tweets.push(...root.querySelectorAll(TWEET_SELECTOR));

    for (const tweet of tweets) {
      addCopyButton(tweet);
    }
  }

  let copyButtonUpdateQueued = false;
  function scheduleCopyButtonUpdate() {
    if (copyButtonUpdateQueued) {
      return;
    }

    copyButtonUpdateQueued = true;
    window.requestAnimationFrame(() => {
      copyButtonUpdateQueued = false;
      addCopyButtons();
    });
  }

  function startCopyButtonObserver() {
    addCopyButtons();
    const observer = new MutationObserver(scheduleCopyButtonUpdate);
    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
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

  if (document.body) {
    startCopyButtonObserver();
  } else {
    window.addEventListener("DOMContentLoaded", startCopyButtonObserver, {
      once: true
    });
  }
})();
