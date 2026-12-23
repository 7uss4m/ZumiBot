import { describe, expect, it } from 'vitest'
import type { PreviewView } from '@zumibot/shared/preview'
import { chipView, publicDialogView, linkRows, previewOfferView } from '../../src/state/preview'
const p: PreviewView = {
  id: 'pv_0123456789',
  processId: 'p',
  chatId: 'c',
  port: 5173,
  main: true,
  state: 'live',
  url: 'https://zumi.test/preview/pv_0123456789',
  publicLinks: []
}
describe('preview', () => {
  it('keeps the port and exact setup and down copy', () => {
    expect(chipView(p, 'off', 5173)).toEqual({ label: ':5173', action: 'setup', note: 'Set up preview links' })
    expect(chipView(p, 'direct', 5173)).toEqual({ label: ':5173', action: 'open', note: null })
    expect(chipView({ ...p, state: 'down' }, 'subdomain', 5173).note).toBe("The dev server isn't answering. It may be restarting.")
    expect(chipView(undefined, 'off', null).action).toBe('none')
  })
  it('explains unavailable slots', () => {
    expect(chipView({ ...p, url: null }, 'port', 5173, 2)).toEqual({
      label: ':5173',
      action: 'none',
      note: 'No preview slot free (2 in use)'
    })
  })
  it('requires TTL and acknowledgement and validates optional normalized password', () => {
    expect(publicDialogView({ ttl: null, ack: true, password: '' }).canSubmit).toBe(false)
    expect(publicDialogView({ ttl: '1h', ack: false, password: '' }).error).toBe(
      'I understand anyone with this link can use the running app.'
    )
    expect(publicDialogView({ ttl: '4h', ack: true, password: 'short' }).error).toBe('Use at least 16 characters.')
    for (const ttl of ['1h', '4h', 'process'] as const)
      expect(publicDialogView({ ttl, ack: true, password: '' })).toEqual({ canSubmit: true, error: null })
    expect(publicDialogView({ ttl: '1h', ack: true, password: 'ﬀ'.repeat(8) }).canSubmit).toBe(true)
  })
  it('keeps expired and revoked links visible without revoke', () => {
    expect(
      linkRows(
        {
          ...p,
          publicLinks: [
            { id: 'a', createdAt: 0, expiresAt: 60001, hasPassword: false, revoked: false },
            { id: 'b', createdAt: 0, expiresAt: 1, hasPassword: false, revoked: false },
            { id: 'c', createdAt: 0, expiresAt: 60001, hasPassword: true, revoked: true }
          ]
        },
        1
      )
    ).toEqual([
      { id: 'a', createdAt: 0, expiresText: 'Expires in 1 min', canRevoke: true },
      { id: 'b', createdAt: 0, expiresText: 'Expired', canRevoke: false },
      { id: 'c', createdAt: 0, expiresText: 'Revoked', canRevoke: false }
    ])
  })
})

it('blocks submission when the tunnel binary is missing', () => {
  expect(publicDialogView({ ttl: '1h', ack: true, password: '', publicVia: 'tunnel', tunnelAvailable: false }).error).toBe(
    'cloudflared not found'
  )
})

it('derives offer status and sharing availability from the current preview list', () => {
  const offer = { processId: 'p', previewId: p.id }
  expect(previewOfferView(offer, [], 'proxy', true)).toMatchObject({ ended: true })
  expect(previewOfferView(offer, [{ ...p, processId: 'other' }], 'proxy', true)).toMatchObject({ ended: true })
  expect(previewOfferView(offer, [{ ...p, state: 'down' }], 'proxy', true)).toMatchObject({ ended: false, canOpen: false })
  expect(previewOfferView(offer, [p], 'proxy', false)).toMatchObject({ ended: false, canOpen: true, publicReason: null })
  expect(previewOfferView(offer, [p], 'tunnel', false).publicReason).toBe('cloudflared not found')
  expect(previewOfferView(offer, [p], null, false).publicReason).toBe('Set up preview links')
})
