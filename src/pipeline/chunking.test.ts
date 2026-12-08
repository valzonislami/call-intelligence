import { describe, expect, it } from 'vitest';
import { chooseChunkBoundaries } from './chunking';

describe('chunk boundary selection', () => {
  it('snaps a target to the closest nearby silence', () => {
    expect(chooseChunkBoundaries(1300, [590, 605, 1190], 600, 20)).toEqual([0, 605, 1190, 1300]);
  });

  it('uses the target when no silence is nearby', () => {
    expect(chooseChunkBoundaries(1300, [], 600, 20)).toEqual([0, 600, 1200, 1300]);
  });
});
