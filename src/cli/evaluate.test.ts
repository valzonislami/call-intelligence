import { describe, expect, it } from 'vitest';
import type { CallAnalysisResult } from '@/common/types';
import { parseSpeakerReference, speakerTimeAccuracy } from './evaluate';

describe('speaker evaluation', () => {
  const result: CallAnalysisResult = {
    call_id: 'evaluation',
    call_duration_seconds: 20,
    extracted_metadata: { agent_name: null, customer_name: null, customer_phone_number: null },
    transcript: [
      { speaker: 'Agent', start_time: '00:00:00', end_time: '00:00:10', text: 'Agent turn' },
      { speaker: 'Customer', start_time: '00:00:10', end_time: '00:00:20', text: 'Customer turn' },
    ],
  };

  it('parses comments and labelled TSV rows', () => {
    expect(parseSpeakerReference('# header\n0\t10\tAgent\n10\t20\tCustomer\n')).toHaveLength(2);
  });

  it('scores time-weighted speaker assignment', () => {
    const reference = parseSpeakerReference('0\t10\tAgent\n10\t20\tCustomer\n');
    expect(speakerTimeAccuracy(reference, result)).toMatchObject({ accuracy: 1, correctSeconds: 20 });
  });

  it('rejects malformed reference rows', () => {
    expect(() => parseSpeakerReference('0\t0\tUnknown')).toThrow('Invalid speaker reference');
  });
});
