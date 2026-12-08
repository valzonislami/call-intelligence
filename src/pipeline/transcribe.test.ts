import { describe, expect, it } from 'vitest';
import { timeoutForAudioDuration } from './transcribe';

describe('speech-engine timeout scaling', () => {
  it('allows a five-minute model startup floor for short audio', () => {
    expect(timeoutForAudioDuration(30, 30 * 60_000)).toBe(5 * 60_000);
  });

  it('scales with audio duration without exceeding the configured ceiling', () => {
    expect(timeoutForAudioDuration(600, 30 * 60_000)).toBe(20 * 60_000);
    expect(timeoutForAudioDuration(3_600, 30 * 60_000)).toBe(30 * 60_000);
  });
});
