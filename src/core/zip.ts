import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);
const U32_MAX = 0xffff_ffff;

/**
 * Stream known-size files, retaining only the central directory between entries.
 * Works in the dependency-free source and desktop runtimes (including Node 20).
 * Each input fits in one Buffer. ZIP64 offsets/counts allow large collections.
 */
export async function* zipEntries(entries: Iterable<{ name: string; data: Buffer }>): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const path = Buffer.from(name);
    if (!/^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(name) || name.split('/').some(s => s === '.' || s === '..') ||
        path.length > 0xffff || data.length >= U32_MAX) throw new Error('ZIP 条目无效或过大。');

    // Node's gzip without optional fields provides raw DEFLATE plus a CRC32 trailer,
    // including on Node versions that do not yet expose zlib.crc32.
    const gz = await compress(data, { level: 1 });
    if (gz[3] !== 0) throw new Error('不支持的 gzip 头。');
    const deflated = gz.subarray(10, -8);
    const body = deflated.length < data.length ? deflated : data;
    const wide = offset >= U32_MAX;
    const local = Buffer.alloc(30 + path.length);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(wide ? 45 : 20, 4);
    local.writeUInt16LE(0x800, 6); // UTF-8
    local.writeUInt16LE(body === data ? 0 : 8, 8);
    local.writeUInt16LE(0x21, 12); // 1980-01-01, stable DOS timestamp
    local.writeUInt32LE(gz.readUInt32LE(gz.length - 8), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    path.copy(local, 30);

    const central = Buffer.alloc(46 + path.length + (wide ? 12 : 0));
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(45, 4);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(wide ? U32_MAX : offset, 42);
    path.copy(central, 46);
    if (wide) {
      central.writeUInt16LE(12, 30);
      central.writeUInt16LE(1, 46 + path.length); // ZIP64 extended information
      central.writeUInt16LE(8, 48 + path.length);
      central.writeBigUInt64LE(BigInt(offset), 50 + path.length);
    }
    directory.push(central);
    offset += local.length + body.length;
    yield local;
    yield body;
  }

  const size = directory.reduce((sum, b) => sum + b.length, 0);
  yield* directory;
  const count = directory.length;
  if (count >= 0xffff || size >= U32_MAX || offset >= U32_MAX) {
    const end64 = Buffer.alloc(56 + 20);
    end64.writeUInt32LE(0x06064b50);
    end64.writeBigUInt64LE(44n, 4);
    end64.writeUInt16LE(45, 12);
    end64.writeUInt16LE(45, 14);
    end64.writeBigUInt64LE(BigInt(count), 24);
    end64.writeBigUInt64LE(BigInt(count), 32);
    end64.writeBigUInt64LE(BigInt(size), 40);
    end64.writeBigUInt64LE(BigInt(offset), 48);
    end64.writeUInt32LE(0x07064b50, 56); // ZIP64 locator
    end64.writeBigUInt64LE(BigInt(offset + size), 64);
    end64.writeUInt32LE(1, 72);
    yield end64;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Math.min(0xffff, count), 8);
  end.writeUInt16LE(Math.min(0xffff, count), 10);
  end.writeUInt32LE(Math.min(U32_MAX, size), 12);
  end.writeUInt32LE(Math.min(U32_MAX, offset), 16);
  yield end;
}
