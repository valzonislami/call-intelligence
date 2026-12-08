import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableError, ValidationError } from '@/common/errors';

const mocks = vi.hoisted(() => ({
  probe: vi.fn(),
  put: vi.fn(),
  deleteObject: vi.fn(),
  create: vi.fn(),
  deleteRecord: vi.fn(),
  markFailed: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('@/pipeline/preprocess', () => ({ probe: mocks.probe }));
vi.mock('@/storage', () => ({
  audioKey: (callId: string, extension: string) => `calls/${callId}/audio.${extension}`,
  storage: { put: mocks.put, delete: mocks.deleteObject },
}));
vi.mock('@/queue/call.queue', () => ({ enqueueCall: mocks.enqueue }));
vi.mock('./calls.repository', () => ({
  callsRepository: {
    create: mocks.create,
    delete: mocks.deleteRecord,
    markFailed: mocks.markFailed,
  },
}));

import { callsService } from './calls.service';

const input = {
  metadata: { call_id: 'call_123', language: 'en', country_code: 'US' },
  audio: { path: '/dev/null', size: 1024, originalName: 'call.wav', mimeType: 'audio/wav' },
};

describe('call submission', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.probe.mockResolvedValue({ duration_seconds: 60, sample_rate: 16000, channels: 1, codec: 'pcm_s16le' });
    mocks.create.mockResolvedValue({
      call_id: 'call_123',
      status: 'queued',
      audio_key: 'calls/call_123/audio.wav',
      metadata: input.metadata,
      queued_at: new Date(0).toISOString(),
    });
    mocks.put.mockResolvedValue('calls/call_123/audio.wav');
    mocks.deleteObject.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue('call_123');
    mocks.deleteRecord.mockResolvedValue(undefined);
    mocks.markFailed.mockResolvedValue(undefined);
  });

  it('claims the database id before writing the shared storage key', async () => {
    await callsService.submit(input);
    expect(mocks.create.mock.invocationCallOrder[0]).toBeLessThan(mocks.put.mock.invocationCallOrder[0] as number);
    expect(mocks.put.mock.invocationCallOrder[0]).toBeLessThan(mocks.enqueue.mock.invocationCallOrder[0] as number);
  });

  it('rejects a recording longer than the duration limit before persistence', async () => {
    mocks.probe.mockResolvedValue({ duration_seconds: 3601, sample_rate: 16000, channels: 1, codec: 'pcm_s16le' });
    await expect(callsService.submit(input)).rejects.toBeInstanceOf(ValidationError);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('marks the record failed when queue insertion is unavailable', async () => {
    mocks.enqueue.mockRejectedValue(new Error('redis unavailable'));
    await expect(callsService.submit(input)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mocks.markFailed).toHaveBeenCalledWith('call_123', 'Queue submission failed');
  });

  it('compensates the database claim when storage fails', async () => {
    mocks.put.mockRejectedValue(new Error('disk unavailable'));
    await expect(callsService.submit(input)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mocks.deleteObject).toHaveBeenCalledWith('calls/call_123/audio.wav');
    expect(mocks.deleteRecord).toHaveBeenCalledWith('call_123');
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});
