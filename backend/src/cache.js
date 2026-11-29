export function createCachedLoader({
  cache,
  key,
  ttlSeconds,
  load,
  serialize = value => value,
  deserialize = value => value,
}) {
  let inFlight = null

  return async function loadCached() {
    if (cache) {
      const cached = await cache.get(key)
      if (cached !== null) {
        try {
          return deserialize(cached)
        } catch {
          // Corrupted cache entry; fall through to fresh load.
        }
      }
    }

    if (inFlight) {
      return inFlight
    }

    inFlight = (async () => {
      const fresh = await load()
      if (cache) {
        await cache.set(key, serialize(fresh), ttlSeconds)
      }
      return fresh
    })()

    try {
      return await inFlight
    } finally {
      inFlight = null
    }
  }
}
