// @ts-check
// CekHarga ID — Perceptual 64-bit Difference Hash (dHash) via OffscreenCanvas (extension/visual_hash.js)
// 100% Standalone, Zero-AI API, runs in Service Worker or Window context.

const DHASH_WIDTH = 9;
const DHASH_HEIGHT = 8;
const DHASH_BITS = 64;

/**
 * Compute 64-bit dHash hex string (16 chars) from an ImageBitmap or Blob.
 * @param {Blob} blob
 * @returns {Promise<string|null>}
 */
export async function computeDHashFromBlob(blob) {
  if (!blob || blob.size === 0) return null;
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") {
    return null;
  }

  /** @type {ImageBitmap | null} */
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(DHASH_WIDTH, DHASH_HEIGHT);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(bitmap, 0, 0, DHASH_WIDTH, DHASH_HEIGHT);
    const imageData = ctx.getImageData(0, 0, DHASH_WIDTH, DHASH_HEIGHT).data;

    /** @type {number[]} */
    const gray = new Array(DHASH_WIDTH * DHASH_HEIGHT);
    for (let i = 0; i < DHASH_WIDTH * DHASH_HEIGHT; i += 1) {
      const offset = i * 4;
      const r = imageData[offset];
      const g = imageData[offset + 1];
      const b = imageData[offset + 2];
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }

    let hex = "";
    let nibble = 0;
    let bitCount = 0;

    for (let y = 0; y < DHASH_HEIGHT; y += 1) {
      const rowOffset = y * DHASH_WIDTH;
      for (let x = 0; x < DHASH_WIDTH - 1; x += 1) {
        const left = gray[rowOffset + x];
        const right = gray[rowOffset + x + 1];
        const bit = left > right ? 1 : 0;
        nibble = (nibble << 1) | bit;
        bitCount += 1;
        if (bitCount === 4) {
          hex += nibble.toString(16);
          nibble = 0;
          bitCount = 0;
        }
      }
    }

    return hex.length === 16 ? hex : null;
  } catch {
    return null;
  } finally {
    if (bitmap && typeof bitmap.close === "function") {
      bitmap.close();
    }
  }
}

/**
 * Fetch an image URL with credentials: "omit" and timeout, then compute 64-bit dHash.
 * @param {string} imageUrl
 * @param {number} [timeoutMs=3000]
 * @returns {Promise<string|null>}
 */
export async function computeDHashFromUrl(imageUrl, timeoutMs = 3000) {
  if (!imageUrl || typeof imageUrl !== "string" || !imageUrl.startsWith("http")) {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(imageUrl, {
      method: "GET",
      credentials: "omit",
      signal: controller.signal
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await computeDHashFromBlob(blob);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calculate Hamming distance (0..64) between two 16-char hex dHash strings.
 * @param {string|null} hashA
 * @param {string|null} hashB
 * @returns {number}
 */
export function hammingDistance(hashA, hashB) {
  if (!hashA || !hashB || hashA.length !== hashB.length) {
    return DHASH_BITS;
  }
  let dist = 0;
  for (let i = 0; i < hashA.length; i += 1) {
    const xorVal = parseInt(hashA[i], 16) ^ parseInt(hashB[i], 16);
    if (Number.isNaN(xorVal)) return DHASH_BITS;
    let v = xorVal;
    while (v > 0) {
      dist += v & 1;
      v >>= 1;
    }
  }
  return dist;
}

/**
 * Calculate normalized visual similarity (0..1) from two 64-bit dHash strings.
 * @param {string|null} hashA
 * @param {string|null} hashB
 * @returns {number}
 */
export function visualSimilarity(hashA, hashB) {
  const dist = hammingDistance(hashA, hashB);
  const sim = 1 - dist / DHASH_BITS;
  return Math.max(0, Math.min(1, Math.round(sim * 1000) / 1000));
}
