import { describe, expect, it } from 'vitest';
import type { RoleMapping, Segment } from '@/common/types';
import { toTranscript } from './speakers';

describe('speaker role mapping', () => {
  it('maps diarization ids to agent and customer roles', () => {
    const segments: Segment[] = [
      { speaker_id: 'SPEAKER_01', start: 1, end: 2, text: 'Welcome to the example service desk.' },
      { speaker_id: 'SPEAKER_00', start: 2, end: 3, text: 'I need a quote.' },
    ];
    const mapping: RoleMapping = {
      agent_speaker_id: 'SPEAKER_01',
      customer_speaker_id: 'SPEAKER_00',
      confidence: 'high',
      reasoning: 'Opening greeting',
    };

    expect(toTranscript(segments, mapping).map((turn) => turn.speaker)).toEqual(['Agent', 'Customer']);
  });
});
