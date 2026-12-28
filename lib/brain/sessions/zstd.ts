import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { decompress as fzstdDecompress } from 'fzstd';

/**
 * 共享的流式逐行读取器（支持纯文本 JSONL 与多帧 Zstandard `.zstd` / `.zst`）。
 *
 * 对齐 yetone/magpie 的 `internal/sessions/frames.go` 与 `openLines`：
 * - 打包桌面端内置 Node.js 20.19.0 缺少 `zlib.zstdDecompressSync`（Node 22.15+ 才支持），
 *   这里在原生 zstd 不可用时自动无缝回退纯 JS 的 `fzstd`；
 * - 对 `.zstd` / `.zst` 文件按标准帧（`0xFD2FB528`）与 Skippable 帧（`0x184D2A50..F`）逐帧解析与解压，
 *   支持多帧拼接与正在写入时的半截尾帧容错；
 * - 单行超长（如粘贴的超大 base64 图片）自动跳过，不丢弃整个会话文件；
 * - 回调返回 `false` 时立刻提前终止并关闭文件句柄（用于只读首行 header 快速筛选）。
 */

const ZSTD_MAGIC = 0xfd2fb528;
const ZSTD_SKIPPABLE_MASK = 0xfffffff0;
const ZSTD_SKIPPABLE_MAGIC = 0x184d2a50;

const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

export interface ScanLinesOptions {
  maxLineBytes?: number;
  maxDecompressedBytes?: number;
  /** 测试专用：强制绕过 Node 原生 zlib.zstdDecompressSync，验证 Node 20.19 打包环境纯 JS 路径 */
  forceJsZstdFallback?: boolean;
}

export function isPackedZstdPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.zstd') || lower.endsWith('.zst');
}

function readUInt32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)) >>>
    0
  );
}

function zstdFrameHeaderLen(fhd: number): number {
  const single = ((fhd >> 5) & 1) === 1;
  let extra = single ? 0 : 1; // window descriptor
  extra += [0, 1, 2, 4][fhd & 3]; // dictionary id
  switch ((fhd >> 6) & 3) {
    case 0:
      if (single) extra += 1;
      break;
    case 1:
      extra += 2;
      break;
    case 2:
      extra += 4;
      break;
    case 3:
      extra += 8;
      break;
  }
  return extra;
}

export function inspectZstdFrame(
  buf: Uint8Array,
  offset: number
):
  | { status: 'ok'; kind: 'zstd' | 'skippable'; length: number }
  | { status: 'incomplete' }
  | { status: 'invalid' } {
  if (offset + 4 > buf.length) return { status: 'incomplete' };
  const magic = readUInt32LE(buf, offset);

  if (((magic & ZSTD_SKIPPABLE_MASK) >>> 0) === ZSTD_SKIPPABLE_MAGIC) {
    if (offset + 8 > buf.length) return { status: 'incomplete' };
    const payloadLen = readUInt32LE(buf, offset + 4);
    const total = 8 + payloadLen;
    if (offset + total > buf.length) return { status: 'incomplete' };
    return { status: 'ok', kind: 'skippable', length: total };
  }

  if (magic !== ZSTD_MAGIC) {
    return { status: 'invalid' };
  }

  if (offset + 5 > buf.length) return { status: 'incomplete' };
  const fhd = buf[offset + 4];
  let pos = offset + 5 + zstdFrameHeaderLen(fhd);
  if (pos > buf.length) return { status: 'incomplete' };

  while (true) {
    if (pos + 3 > buf.length) return { status: 'incomplete' };
    const v = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16);
    const last = (v & 1) === 1;
    const blockType = (v >> 1) & 3;
    if (blockType === 3) return { status: 'invalid' };
    const blockSize = blockType === 1 ? 1 : v >>> 3;
    pos += 3 + blockSize;
    if (pos > buf.length) return { status: 'incomplete' };
    if (last) break;
  }

  if (((fhd >> 2) & 1) === 1) {
    pos += 4; // content checksum
    if (pos > buf.length) return { status: 'incomplete' };
  }

  return { status: 'ok', kind: 'zstd', length: pos - offset };
}

export function decompressSingleZstdFrame(
  frame: Uint8Array,
  options?: { forceJsZstdFallback?: boolean }
): Uint8Array {
  if (!options?.forceJsZstdFallback) {
    const nativeZstd = (zlib as unknown as {
      zstdDecompressSync?: (input: Uint8Array) => Buffer;
    }).zstdDecompressSync;
    if (typeof nativeZstd === 'function') {
      try {
        return nativeZstd(frame);
      } catch {
        // fallback to pure-JS fzstd
      }
    }
  }
  return fzstdDecompress(frame);
}

class ByteLineSplitter {
  private readonly maxLineBytes: number;
  private readonly onLine: (line: string) => boolean | void;
  private pendingChunks: Buffer[] = [];
  private pendingBytes = 0;
  private overflowed = false;
  private stopped = false;

  constructor(maxLineBytes: number, onLine: (line: string) => boolean | void) {
    this.maxLineBytes = maxLineBytes;
    this.onLine = onLine;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  private resetPending(): void {
    this.pendingChunks = [];
    this.pendingBytes = 0;
  }

  push(chunk: Uint8Array): boolean {
    if (this.stopped || chunk.length === 0) return !this.stopped;
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);

    let start = 0;
    while (start < buf.length) {
      const nl = buf.indexOf(0x0a, start);
      if (nl === -1) {
        const tail = buf.subarray(start);
        if (!this.overflowed) {
          const nextLen = this.pendingBytes + tail.length;
          if (nextLen > this.maxLineBytes) {
            this.resetPending();
            this.overflowed = true;
          } else {
            this.pendingChunks.push(Buffer.from(tail));
            this.pendingBytes = nextLen;
          }
        }
        break;
      }

      const segment = buf.subarray(start, nl);
      start = nl + 1;

      if (this.overflowed) {
        this.overflowed = false;
        this.resetPending();
        continue;
      }

      let lineBuf: Buffer;
      if (this.pendingBytes > 0) {
        if (this.pendingBytes + segment.length > this.maxLineBytes) {
          this.resetPending();
          continue;
        }
        this.pendingChunks.push(segment);
        lineBuf = Buffer.concat(this.pendingChunks, this.pendingBytes + segment.length);
        this.resetPending();
      } else {
        if (segment.length > this.maxLineBytes) continue;
        lineBuf = segment;
      }

      const line = lineBuf.toString('utf8').trim();
      if (!line) continue;
      if (this.onLine(line) === false) {
        this.stopped = true;
        return false;
      }
    }

    return !this.stopped;
  }

  flush(): void {
    if (this.stopped || this.overflowed || this.pendingBytes === 0) {
      this.resetPending();
      return;
    }
    const lineBuf =
      this.pendingChunks.length === 1
        ? this.pendingChunks[0]
        : Buffer.concat(this.pendingChunks, this.pendingBytes);
    const line = lineBuf.toString('utf8').trim();
    this.resetPending();
    if (line) {
      this.onLine(line);
    }
  }
}

export async function scanLinesStreaming(
  filePath: string,
  onLine: (line: string) => boolean | void,
  options: ScanLinesOptions = {}
): Promise<void> {
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  const maxDecompressedBytes = options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;
  const splitter = new ByteLineSplitter(maxLineBytes, onLine);

  let fh: fs.FileHandle | null = null;
  try {
    fh = await fs.open(filePath, 'r');
    const chunkBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);

    if (!isPackedZstdPath(filePath)) {
      let totalRead = 0;
      while (!splitter.isStopped && totalRead < maxDecompressedBytes) {
        const { bytesRead } = await fh.read(chunkBuf, 0, chunkBuf.length, null);
        if (bytesRead <= 0) break;
        totalRead += bytesRead;
        if (!splitter.push(chunkBuf.subarray(0, bytesRead))) break;
      }
      splitter.flush();
      return;
    }

    // 使用指数扩容缓冲区避免大帧读取时重复 Buffer.concat 导致 O(N^2) 拷贝
    let pending: Buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES * 2);
    let pendingLen = 0;
    let offset = 0;
    let totalDecompressed = 0;

    while (!splitter.isStopped && totalDecompressed < maxDecompressedBytes) {
      const { bytesRead } = await fh.read(chunkBuf, 0, chunkBuf.length, null);
      if (bytesRead > 0) {
        const unread = pendingLen - offset;
        if (unread === 0) {
          offset = 0;
          pendingLen = 0;
        } else if (offset > 0 && pendingLen + bytesRead > pending.length) {
          pending.copy(pending, 0, offset, pendingLen);
          offset = 0;
          pendingLen = unread;
        }

        if (pendingLen + bytesRead > pending.length) {
          let nextCap = Math.max(pending.length * 2, pendingLen + bytesRead);
          const nextBuf = Buffer.allocUnsafe(nextCap);
          if (pendingLen > offset) {
            pending.copy(nextBuf, 0, offset, pendingLen);
          }
          pendingLen -= offset;
          offset = 0;
          pending = nextBuf;
        }

        chunkBuf.copy(pending, pendingLen, 0, bytesRead);
        pendingLen += bytesRead;
      }

      const activeView = pending.subarray(0, pendingLen);
      let progressed = false;
      while (
        offset < pendingLen &&
        !splitter.isStopped &&
        totalDecompressed < maxDecompressedBytes
      ) {
        const info = inspectZstdFrame(activeView, offset);
        if (info.status === 'incomplete') {
          break;
        }
        if (info.status === 'invalid') {
          splitter.flush();
          return;
        }

        progressed = true;
        const frameSlice = activeView.subarray(offset, offset + info.length);
        offset += info.length;

        if (info.kind === 'skippable') {
          continue;
        }

        let decoded: Uint8Array;
        try {
          decoded = decompressSingleZstdFrame(frameSlice, {
            forceJsZstdFallback: options.forceJsZstdFallback,
          });
        } catch {
          splitter.flush();
          return;
        }

        totalDecompressed += decoded.byteLength;
        if (!splitter.push(decoded)) {
          return;
        }
      }

      if (bytesRead <= 0) {
        break;
      }

      if (!progressed && pendingLen - offset > DEFAULT_MAX_DECOMPRESSED_BYTES) {
        break;
      }
    }

    splitter.flush();
  } catch {
    // ignore missing / unreadable file
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

/**
 * 读取 JSONL 或 `.jsonl.zst` / `.jsonl.zstd` 文本内容（按最大解压字节数安全截断），
 * 适用于 Codex `.jsonl.zst` 等压缩会话文件。
 */
export async function readTextLinesMaybeZstd(
  filePath: string,
  options: ScanLinesOptions = {}
): Promise<string[]> {
  const lines: string[] = [];
  await scanLinesStreaming(
    filePath,
    (line) => {
      lines.push(line);
    },
    options
  );
  return lines;
}
