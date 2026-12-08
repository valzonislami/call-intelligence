import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  download: vi.fn(),
  probe: vi.fn(),
  normalize: vi.fn(),
  transcribe: vi.fn(),
  labelSpeakers: vi.fn(),
  extractEntities: vi.fn(),
}));

vi.mock('@/storage', () => ({
  storage: { download: mocks.download },
}));
vi.mock('./preprocess', () => ({ probe: mocks.probe, normalize: mocks.normalize }));
vi.mock('./transcribe', () => ({ transcribe: mocks.transcribe }));
vi.mock('./speaker-labelling', () => ({
  diarizationFailed: () => true,
  labelSpeakers: mocks.labelSpeakers,
}));
vi.mock('./extract', () => ({ extractEntities: mocks.extractEntities }));

import { processCall } from './index';

describe('pipeline orchestration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.download.mockImplementation(async (_key: string, destination: string) => destination);
    mocks.probe.mockResolvedValue({ duration_seconds: 42, sample_rate: 8000, channels: 2, codec: 'pcm' });
    mocks.normalize.mockResolvedValue({ duration_seconds: 42, sample_rate: 16000, channels: 1, codec: 'pcm' });
    mocks.transcribe.mockResolvedValue({
      duration_seconds: 42,
      language: 'en',
      segments: [
        { speaker_id: 'SPEAKER_00', start: 1, end: 2, text: 'Hello' },
        { speaker_id: 'SPEAKER_00', start: 2, end: 3, text: 'Hi' },
      ],
    });
    mocks.labelSpeakers.mockResolvedValue(['Agent', 'Customer']);
    mocks.extractEntities.mockResolvedValue({
      agent_name: 'Avery',
      customer_name: 'Riley',
      customer_phone_number: '+12025550147',
    });
  });

  it('assembles the analysis result through all stages', async () => {
    const outcome = await processCall({
      call_id: 'test_call',
      audio_key: 'calls/test_call/audio.wav',
      metadata: { call_id: 'test_call', language: 'en', country_code: 'US' },
    });

    expect(outcome.result).toEqual({
      call_id: 'test_call',
      call_duration_seconds: 42,
      extracted_metadata: {
        agent_name: 'Avery',
        customer_name: 'Riley',
        customer_phone_number: '+12025550147',
      },
      transcript: [
        { speaker: 'Agent', start_time: '00:00:01', end_time: '00:00:02', text: 'Hello' },
        { speaker: 'Customer', start_time: '00:00:02', end_time: '00:00:03', text: 'Hi' },
      ],
    });
    expect(Object.keys(outcome.timings)).toEqual(['download', 'preprocess', 'transcribe', 'speakers', 'extract']);
  });
});
