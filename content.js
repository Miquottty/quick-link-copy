(() => {
  "use strict";

  const TWEET_SELECTOR = 'article[data-testid="tweet"]';
  const STATUS_PATH_PATTERN = /^\/([^/]+)\/status\/(\d+)(?:\/|$)/;
  const TOAST_ID = "quick-link-copy-toast";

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
        event.key.toLowerCase() !== "c" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.repeat
      ) {
        return;
      }

      const tweet = findSelectedTweet();
      if (!tweet || !permalinkFromTweet(tweet)) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      void copySelectedPermalink();
    },
    true
  );
})();
