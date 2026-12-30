import { deleteRecipe } from '../src/cookbook/cookbookApi';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: { miseApiOrigin: 'http://cookbook.example:8080' } } } }));

const originalFetch = globalThis.fetch;

afterEach(() => { globalThis.fetch = originalFetch; jest.restoreAllMocks(); });

it('uses no-store and the quoted revision on the private same-origin DELETE', async () => {
  const request = jest.fn(async () => ({ status: 204 } as Response));
  globalThis.fetch = request as unknown as typeof fetch;

  await expect(deleteRecipe('synthetic-id', 12)).resolves.toBeUndefined();

  expect(request).toHaveBeenCalledWith('http://cookbook.example:8080/api/recipes/synthetic-id', expect.objectContaining({
    method: 'DELETE',
    cache: 'no-store',
    headers: { 'If-Match': '"12"', Origin: 'http://cookbook.example:8080' },
  }));
});

it('preserves explicit stale and missing outcomes for review', async () => {
  const request = jest.fn().mockResolvedValueOnce({ status: 409 }).mockResolvedValueOnce({ status: 404 });
  globalThis.fetch = request as unknown as typeof fetch;

  await expect(deleteRecipe('synthetic-id', 12)).rejects.toMatchObject({ status: 409 });
  await expect(deleteRecipe('synthetic-id', 12)).rejects.toMatchObject({ status: 404 });
});

it('does not report a network failure as a deletion', async () => {
  globalThis.fetch = jest.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch;
  await expect(deleteRecipe('synthetic-id', 12)).rejects.toThrow('Could not reach the cookbook service');
});
