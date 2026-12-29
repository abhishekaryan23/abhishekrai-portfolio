/**
 * Persistent browser Cache Storage helper with streaming download progress and gzip unpack.
 */

const CACHE_NAME = "indic-live-static-v1";

async function openModelCache() {
  if (typeof caches === "undefined") {
    return null;
  }
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function fetchStreamedBuffer(url, { label, onProgress }) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}) for ${label || url}`);
  }

  const total = Number.parseInt(res.headers.get("Content-Length") || "0", 10) || 0;
  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = await res.arrayBuffer();
    onProgress?.({ label, loaded: buf.byteLength, total: buf.byteLength, pct: 100, cached: false });
    return buf;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  let lastPct = -1;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
    if (pct !== lastPct || total === 0) {
      lastPct = pct;
      onProgress?.({ label, loaded, total, pct, cached: false });
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress?.({ label, loaded, total: total || loaded, pct: 100, cached: false });
  return merged.buffer;
}

export async function fetchCachedArrayBuffer(
  url,
  { label = "", onProgress = null, fallbackUrls = [] } = {}
) {
  const cache = await openModelCache();
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        const buf = await hit.arrayBuffer();
        onProgress?.({
          label,
          loaded: buf.byteLength,
          total: buf.byteLength,
          pct: 100,
          cached: true,
        });
        return buf;
      }
    } catch {
      // Fall through to network fetch.
    }
  }

  const candidates = [url, ...fallbackUrls];
  let lastErr = null;
  for (const candidate of candidates) {
    try {
      const buf = await fetchStreamedBuffer(candidate, { label, onProgress });
      if (cache) {
        cache
          .put(
            url,
            new Response(buf.slice(0), {
              headers: { "Content-Type": "application/octet-stream" },
            })
          )
          .catch(() => {});
      }
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed to fetch ${label || url}`);
}

export async function fetchCachedJson(url, opts = {}) {
  const buf = await fetchCachedArrayBuffer(url, opts);
  const text = new TextDecoder("utf-8").decode(buf);
  return JSON.parse(text);
}

export async function gunzipIfNeeded(arrayBuffer) {
  const head = new Uint8Array(arrayBuffer, 0, Math.min(2, arrayBuffer.byteLength));
  if (head.length < 2 || head[0] !== 0x1f || head[1] !== 0x8b) {
    return arrayBuffer;
  }
  const stream = new Blob([arrayBuffer]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).arrayBuffer();
}
