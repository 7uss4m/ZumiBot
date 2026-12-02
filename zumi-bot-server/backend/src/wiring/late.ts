/**
 * A service that an earlier one calls back into, but that can only be built after it (a cycle broken by timing). The earlier
 * one gets the slot and reads it at call time; startServer fills it once the service exists.
 */
export interface Late<T> {
  set(value: T): void
  // Throws when still empty: a call that comes too early fails loudly rather than reaching nothing.
  get(): T
  // Undefined when still empty, for the callers that skip an early call on purpose.
  peek(): T | undefined
}

export function late<T>(name: string): Late<T> {
  let value: T | undefined
  let filled = false
  return {
    set: (v) => {
      value = v
      filled = true
    },
    get: () => {
      if (!filled) throw new Error(`${name} used before it was wired`)
      return value as T
    },
    peek: () => value
  }
}
