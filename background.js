"use strict";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function isAllowedMediaUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "pbs.twimg.com" &&
      url.pathname.startsWith("/media/")
    );
  } catch {
    return false;
  }
}

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = "";

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }

  return btoa(binary);
}

async function fetchMedia(url) {
  const response = await fetch(url, {
    credentials: "omit",
    cache: "force-cache"
  });

  if (!response.ok) {
    throw new Error(`Image request failed with status ${response.status}`);
  }

  const blob = await response.blob();
  if (!blob.type.startsWith("image/")) {
    throw new Error("The response was not an image");
  }

  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error("The image is too large");
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    mimeType: blob.type,
    base64: bytesToBase64(bytes)
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    message?.type !== "fetch-x-media" ||
    sender.id !== chrome.runtime.id ||
    !isAllowedMediaUrl(message.url)
  ) {
    return false;
  }

  fetchMedia(message.url)
    .then((image) => sendResponse({ ok: true, image }))
    .catch((error) => {
      console.error("[Quick Link Copy] Failed to fetch media", error);
      sendResponse({ ok: false, error: error.message });
    });

  return true;
});
