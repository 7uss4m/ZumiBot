import { expect, test, vi } from 'vitest'
import { createWrappedHandlers } from '../../src/rpc/handlers/wrappedHandlers'

test('wrapped:get checks the period and passes the zone', async () => {
  const get = vi.fn(async () => 'report')
  const h = createWrappedHandlers({ wrapped: { get } as never })
  await expect(h['wrapped:get']('year', 'Asia/Tokyo')).resolves.toBe('report')
  expect(get).toHaveBeenCalledWith('year', 'Asia/Tokyo')
  await h['wrapped:get']('week', 42)
  expect(get).toHaveBeenLastCalledWith('week', 'UTC')
  await expect(h['wrapped:get']('decade', 'UTC')).rejects.toThrow("period must be 'week', 'month' or 'year'")
})

test('wrapped:get refuses without the service', async () => {
  await expect(createWrappedHandlers({})['wrapped:get']('year', 'UTC')).rejects.toThrow('Wrapped is off')
})
