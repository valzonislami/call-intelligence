import { config } from '@/config';
import { LocalStorage } from './local.storage';
import type { ObjectStorage } from './storage.interface';

export type { ObjectStorage } from './storage.interface';
export { LocalStorage } from './local.storage';

function build(): ObjectStorage {
  switch (config.storage.driver) {
    case 'local':
      return new LocalStorage();
    case 's3':
      // Deliberately not implemented for the demo. The interface is the point:
      // an S3Storage class implementing ObjectStorage drops in here unchanged.
      throw new Error('S3 storage driver is not implemented in this build');
    default:
      throw new Error(`Unknown storage driver: ${config.storage.driver}`);
  }
}

export const storage: ObjectStorage = build();

export function audioKey(callId: string, extension = 'wav'): string {
  return `calls/${callId}/audio.${extension}`;
}

export function resultKey(callId: string): string {
  return `calls/${callId}/result.json`;
}
