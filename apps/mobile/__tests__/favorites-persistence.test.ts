import { createFavoritesWriteQueue, removeDeletedFavorites } from '../src/cookbook/favoritesPersistence';

it('filters durable deleted recipe IDs from favorites during hydration', () => {
  expect(removeDeletedFavorites(['removed-recipe', 'kept-recipe'], new Set(['removed-recipe']))).toEqual(['kept-recipe']);
});

it('keeps the deleted favorite removal queued and retries it after storage recovers', async () => {
  let stored = JSON.stringify(['synthetic-recipe']);
  let unavailable = true;
  const failures: boolean[] = [];
  let queue: ReturnType<typeof createFavoritesWriteQueue>;
  queue = createFavoritesWriteQueue({
    setItem: async (_key, value) => {
      if (unavailable) throw new Error('storage unavailable');
      stored = value;
    },
  }, (failed) => {
    failures.push(failed);
    if (failed) {
      unavailable = false;
      queue.retry();
    }
  });

  queue.save([]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(stored).toBe('[]');
  expect(failures).toEqual([true, false]);
});
