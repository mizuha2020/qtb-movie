import Hls from 'hls.js';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isFilm4kStreamUrl(url?: string | null): boolean {
  if (!url) return false;
  return url.includes('film4k.net') || url.includes('film4k.pl');
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

/**
 * Find the byte offset immediately after the PNG IEND chunk.
 * Returns:
 * - `offset > 0` when a full PNG wrapper (up through IEND + CRC) was found
 * - `0` when the buffer does NOT start with a PNG signature
 * - `-1` when the buffer starts with PNG magic bytes but IEND is not complete yet
 */
function findPngPayloadOffset(bytes: Uint8Array): number {
  if (bytes.byteLength < 8) return -1;
  if (!hasPngSignature(bytes)) return 0;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const chunkLen = view.getUint32(offset, false);
    const totalChunkBytes = 12 + chunkLen;
    if (offset + totalChunkBytes > bytes.byteLength) {
      return -1;
    }
    // Check chunk type === 'IEND' (73, 69, 78, 68)
    if (
      bytes[offset + 4] === 73 &&
      bytes[offset + 5] === 69 &&
      bytes[offset + 6] === 78 &&
      bytes[offset + 7] === 68
    ) {
      return offset + totalChunkBytes;
    }
    offset += totalChunkBytes;
  }
  return -1;
}

/**
 * Strip PNG wrapper bytes prepended to Film4K fMP4 init/media segments.
 * Non-PNG buffers are returned as-is with zero copy.
 */
export function stripPngHeader(data: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(data);
  if (bytes.byteLength < 8 || !hasPngSignature(bytes)) {
    return data;
  }
  const endOffset = findPngPayloadOffset(bytes);
  if (endOffset > 0) {
    return data.slice(endOffset);
  }
  return data;
}

function toArrayBuffer(data: unknown): ArrayBuffer | null {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }
  return null;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Creates an hls.js fragment loader (`fLoader`) that transparently unwraps
 * PNG-disguised fMP4 segments (e.g. film4k.pl) before passing bytes to MSE.
 */
export function createFilm4kFragLoader(BaseLoader: typeof Hls.DefaultConfig.loader) {
  return class Film4kFragLoader {
    private inner: InstanceType<typeof BaseLoader>;

    constructor(config: ConstructorParameters<typeof BaseLoader>[0]) {
      this.inner = new BaseLoader(config);
    }

    get stats() {
      return this.inner.stats;
    }

    set stats(val: any) {
      this.inner.stats = val;
    }

    get context() {
      return this.inner.context;
    }

    set context(val: any) {
      this.inner.context = val;
    }

    getCacheAge() {
      return this.inner.getCacheAge ? this.inner.getCacheAge() : null;
    }

    getResponseHeader(name: string) {
      return this.inner.getResponseHeader ? this.inner.getResponseHeader(name) : null;
    }

    getNetworkDetails() {
      return typeof (this.inner as any).getNetworkDetails === 'function'
        ? (this.inner as any).getNetworkDetails()
        : null;
    }

    destroy() {
      this.inner.destroy();
    }

    abort() {
      this.inner.abort();
    }

    load(context: any, config: any, callbacks: any) {
      let headerHandled = false;
      let pendingChunks: Uint8Array[] = [];

      const wrappedCallbacks = {
        ...callbacks,
        onProgress: callbacks.onProgress
          ? (stats: any, ctx: any, data: string | ArrayBuffer, networkDetails: any) => {
              if (headerHandled) {
                callbacks.onProgress(stats, ctx, data, networkDetails);
                return;
              }
              const buf = toArrayBuffer(data);
              if (!buf) {
                callbacks.onProgress(stats, ctx, data, networkDetails);
                return;
              }
              pendingChunks.push(new Uint8Array(buf));
              const combined = pendingChunks.length === 1 ? pendingChunks[0] : concatUint8Arrays(pendingChunks);

              if (combined.byteLength < 8) {
                return;
              }
              if (!hasPngSignature(combined)) {
                headerHandled = true;
                pendingChunks = [];
                const cleanBuf = combined.byteOffset === 0 && combined.byteLength === combined.buffer.byteLength
                  ? combined.buffer
                  : combined.slice().buffer;
                callbacks.onProgress(stats, ctx, cleanBuf, networkDetails);
                return;
              }

              const payloadOffset = findPngPayloadOffset(combined);
              if (payloadOffset < 0) {
                return;
              }
              headerHandled = true;
              pendingChunks = [];
              if (payloadOffset < combined.byteLength) {
                const sliced = combined.slice(payloadOffset).buffer;
                callbacks.onProgress(stats, ctx, sliced, networkDetails);
              }
            }
          : undefined,
        onSuccess: (response: any, stats: any, ctx: any, networkDetails: any) => {
          pendingChunks = [];
          if (response && response.data) {
            const buf = toArrayBuffer(response.data);
            if (buf) {
              response.data = stripPngHeader(buf);
            }
          }
          callbacks.onSuccess(response, stats, ctx, networkDetails);
        },
        onError: (error: any, ctx: any, networkDetails: any, stats: any) => {
          pendingChunks = [];
          callbacks.onError(error, ctx, networkDetails, stats);
        },
        onTimeout: (stats: any, ctx: any, networkDetails: any) => {
          pendingChunks = [];
          callbacks.onTimeout(stats, ctx, networkDetails);
        },
        onAbort: callbacks.onAbort
          ? (stats: any, ctx: any, networkDetails: any) => {
              pendingChunks = [];
              callbacks.onAbort(stats, ctx, networkDetails);
            }
          : undefined,
      };

      this.inner.load(context, config, wrappedCallbacks);
    }
  };
}
