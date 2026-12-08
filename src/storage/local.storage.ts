import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile, access, copyFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ObjectStorage } from './storage.interface';
import { config } from '@/config';

/**
 * Filesystem-backed object storage for local development and the demo.
 * Keys are treated as paths, so `calls/abc/audio.wav` nests naturally — which
 * keeps the key layout identical to what it would be in a real bucket.
 */
export class LocalStorage implements ObjectStorage {
  private readonly root: string;

  constructor(root: string = config.storage.localPath) {
    this.root = resolve(root);
  }

  /** Keys come from request payloads, so confine every resolved path to the root. */
  private pathFor(key: string): string {
    const full = resolve(join(this.root, key));
    if (full !== this.root && !full.startsWith(this.root + sep)) {
      throw new Error(`Storage key escapes root: ${key}`);
    }
    return full;
  }

  async put(key: string, data: Buffer | NodeJS.ReadableStream): Promise<string> {
    const target = this.pathFor(key);
    await mkdir(dirname(target), { recursive: true });

    if (Buffer.isBuffer(data)) {
      await writeFile(target, data);
    } else {
      await pipeline(data, createWriteStream(target));
    }
    return key;
  }

  async download(key: string, destinationPath: string): Promise<string> {
    const source = this.pathFor(key);
    await mkdir(dirname(destinationPath), { recursive: true });
    await copyFile(source, destinationPath);
    return destinationPath;
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async exists(key: string): Promise<boolean> {
    return access(this.pathFor(key)).then(() => true, () => false);
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}
