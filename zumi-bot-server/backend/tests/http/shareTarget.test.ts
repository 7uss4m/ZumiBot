import { afterEach, describe, expect, it } from 'vitest'
import { LOGIN } from '@zumibot/shared/appPaths'
import { allowGate, startRig, type Rig } from './helpers'

let rig: Rig | null = null
afterEach(async () => {
  await rig?.close()
  rig = null
})

describe('Web Share Target HTTP routes', () => {
  it('redirects unauthenticated POST /share-target with 303 to /', async () => {
    rig = await startRig({ gate: allowGate(false) })
    const res = await fetch(`${rig.base}/share-target`, {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
      body: '--x--\r\n',
      redirect: 'manual'
    })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/')
    expect(res.headers.get('content-length')).toBe('0')
  })

  it('lets non-POST requests on /share-target fall through unchanged', async () => {
    rig = await startRig({ gate: allowGate(false) })
    const unauthGet = await fetch(`${rig.base}/share-target`, { redirect: 'manual' })
    expect(unauthGet.status).toBe(302)
    expect(unauthGet.headers.get('location')).toBe(LOGIN)

    const unauthDel = await fetch(`${rig.base}/share-target`, { method: 'DELETE', redirect: 'manual' })
    expect(unauthDel.status).toBe(401)

    await rig.close()
    rig = await startRig({ gate: allowGate(true) })
    const authGet = await fetch(`${rig.base}/share-target`, { redirect: 'manual' })
    expect(authGet.status).toBe(200)
  })

  it('preserves ?shared= in login redirect next param for root path only', async () => {
    rig = await startRig({ gate: allowGate(false) })
    const shared = await fetch(`${rig.base}/?shared=abc-123`, { redirect: 'manual' })
    expect(shared.status).toBe(302)
    expect(shared.headers.get('location')).toBe(`${LOGIN}?next=%2F%3Fshared%3Dabc-123`)

    // Unrelated queries on / or ?shared= on other non-chat paths do not keep next.
    const otherQuery = await fetch(`${rig.base}/?other=1`, { redirect: 'manual' })
    expect(otherQuery.status).toBe(302)
    expect(otherQuery.headers.get('location')).toBe(LOGIN)

    const nonRoot = await fetch(`${rig.base}/other?shared=abc-123`, { redirect: 'manual' })
    expect(nonRoot.status).toBe(302)
    expect(nonRoot.headers.get('location')).toBe(LOGIN)

    // Existing chat path behavior stays unchanged.
    const chat = await fetch(`${rig.base}/chat/abc?popout=1`, { redirect: 'manual' })
    expect(chat.status).toBe(302)
    expect(chat.headers.get('location')).toBe(`${LOGIN}?next=%2Fchat%2Fabc%3Fpopout%3D1`)
  })
})
