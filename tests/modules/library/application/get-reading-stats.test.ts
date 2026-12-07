import { describe, expect, it } from 'vitest';
import { aggregateTopModelRows } from '@/modules/library/application/get-reading-stats';

describe('aggregateTopModelRows', () => {
  it('dedupes repeated read events before summing model reads', () => {
    expect(
      aggregateTopModelRows([
        { episodeId: 'episode-1', modelName: 'model/a' },
        { episodeId: 'episode-1', modelName: 'model/a' },
        { episodeId: 'episode-2', modelName: 'model/a' },
        { episodeId: 'episode-2', modelName: 'model/b' },
      ])
    ).toEqual([
      { modelName: 'model/a', episodesRead: 2 },
      { modelName: 'model/b', episodesRead: 1 },
    ]);
  });

  it('applies the result limit after aggregation', () => {
    expect(
      aggregateTopModelRows(
        [
          { episodeId: 'episode-1', modelName: 'model/a' },
          { episodeId: 'episode-2', modelName: 'model/b' },
        ],
        1
      )
    ).toEqual([{ modelName: 'model/a', episodesRead: 1 }]);
  });
});
