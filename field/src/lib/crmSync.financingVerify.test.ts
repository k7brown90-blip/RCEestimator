/**
 * "Verify financing" from the job site (Kyle, 2026-11-28): the request shapes, and that a server
 * refusal - "Collect the deposit first, or switch to no deposit." - reaches the tech in the server's
 * own words. Online only (no queue): the server decides whether the deposit is in, and the tech must
 * read its answer standing next to the customer.
 */

import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function stubBrowser() {
  const store = new Map<string, string>([
    ['rce_crm_base_url', 'https://rce.example.com'],
    ['rce_crm_tech_token', 'tok'],
  ])
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  vi.stubGlobal('window', {
    location: { hash: '', origin: 'https://rce.example.com', pathname: '/field/', search: '' },
    addEventListener: vi.fn(),
  })
}

let crmSync: typeof import('./crmSync')

beforeEach(async () => {
  stubBrowser()
  vi.resetModules()
  crmSync = await import('./crmSync')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('verifyVisitFinancing', () => {
  it('POSTs the option, the plan and the approval number to the visit\'s financing/verify route, with the tech token', async () => {
    const data = { planNumber: '965', approvalNumber: 'SYN-APPR-1' }
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 201, json: () => Promise.resolve({ success: true, data }) })
    vi.stubGlobal('fetch', fetchMock)

    const r = await crmSync.verifyVisitFinancing('visit-1', { option: 'no_deposit', planNumber: '965', approvalNumber: 'SYN-APPR-1' })

    expect(r).toEqual(data)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://rce.example.com/api/health-record/visits/visit-1/financing/verify')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(JSON.parse(String(init.body))).toEqual({ option: 'no_deposit', planNumber: '965', approvalNumber: 'SYN-APPR-1' })
  })

  it('a refusal reaches the screen with the server\'s own sentence', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 409,
      json: () => Promise.resolve({ success: false, error: { code: 'financing_refused', message: 'Collect the deposit first, or switch to no deposit.' } }),
    }))
    await expect(crmSync.verifyVisitFinancing('visit-1', { option: 'with_deposit', planNumber: '965', approvalNumber: 'A' }))
      .rejects.toThrow('Collect the deposit first, or switch to no deposit.')
  })
})

describe('removeVisitFinancing', () => {
  it('POSTs the reason to the financing/remove route - the exit for the verification', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({ success: true, data: { ok: true } }) })
    vi.stubGlobal('fetch', fetchMock)

    await crmSync.removeVisitFinancing('visit-1', 'Customer changed their mind')

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://rce.example.com/api/health-record/visits/visit-1/financing/remove')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ reason: 'Customer changed their mind' })
  })
})
