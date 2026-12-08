export interface ObjectStorage {
  /** Stores bytes under `key` and returns the key. */
  put(key: string, data: Buffer | NodeJS.ReadableStream): Promise<string>;

  /** Materialises an object on local disk, because ffmpeg and Whisper need a real path. */
  download(key: string, destinationPath: string): Promise<string>;

  get(key: string): Promise<Buffer>;

  exists(key: string): Promise<boolean>;

  delete(key: string): Promise<void>;
}
