import { describe, expect, it } from 'vitest';
import type { TranscriptTurn } from '@/common/types';
import { normalizePhone, selectIdentityTurns } from './extract';

describe('phone normalization', () => {
  it('normalizes North American numbers', () => {
    expect(normalizePhone('(202) 555-0147', 'US')).toBe('+12025550147');
  });

  it('uses country context for national-format numbers', () => {
    expect(normalizePhone('020 7946 0958', 'GB')).toBe('+442079460958');
  });

  it('rejects impossible values', () => {
    expect(normalizePhone('123', 'US')).toBeNull();
  });
});

describe('identity evidence selection', () => {
  const turn = (start: string, text: string): TranscriptTurn => ({
    speaker: 'Customer',
    start_time: start,
    end_time: start,
    text,
  });

  it('retains relevant evidence from the middle of a long call with context', () => {
    const transcript = [
      turn('00:00:01', 'Hello'),
      turn('00:10:00', 'Let us arrange the follow-up.'),
      turn('00:10:05', 'My callback number is 020 7946 0958.'),
      turn('00:10:10', 'Thank you, I have noted that.'),
      turn('00:30:00', 'Unrelated policy discussion.'),
      turn('00:59:00', 'Goodbye'),
    ];

    expect(selectIdentityTurns(transcript).map((item) => item.text)).toEqual([
      'Hello',
      'Let us arrange the follow-up.',
      'My callback number is 020 7946 0958.',
      'Thank you, I have noted that.',
      'Goodbye',
    ]);
  });

  it('keeps an hour-long noisy transcript bounded while prioritizing a callback number', () => {
    const transcript = Array.from({ length: 600 }, (_, index) => {
      const seconds = index * 6;
      const timestamp = `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
      return turn(
        timestamp,
        index % 2 === 0
          ? `This is policy discussion turn ${index}.`
          : 'My name is a repeated transcription artifact.',
      );
    });
    transcript[300] = turn('00:30:00', 'My callback number is 020 7946 0958.');
    transcript[400] = turn('00:40:00', 'Policy sections 1, 2, 3, 4, 5, 6 and 7 are unrelated.');

    const selected = selectIdentityTurns(transcript);

    expect(selected.map((item) => item.text)).toContain('My callback number is 020 7946 0958.');
    expect(selected.map((item) => item.text)).not.toContain(
      'Policy sections 1, 2, 3, 4, 5, 6 and 7 are unrelated.',
    );
    expect(selected.length).toBeLessThanOrEqual(96);
    expect(selected.length).toBeLessThan(transcript.length * 0.2);
  });
});
