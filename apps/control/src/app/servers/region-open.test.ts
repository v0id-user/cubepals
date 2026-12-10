// SPDX-FileCopyrightText: 2026 The Cubepals Authors
//
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, test } from 'bun:test'
import type { RegionCatalog } from '../ports/platform.ts'
import { regionOpen } from './new-server.ts'

const regions: RegionCatalog = {
  list: () => [
    { key: 'eu', label: 'Europe' },
    { key: 'us', label: 'North America', closed: true },
  ],
  label: (key) => ({ eu: 'Europe', us: 'North America' })[key] ?? null,
  defaultKey: 'eu',
}

describe('where a new server, or a move, may go', () => {
  test('an open region, and neither a closed one nor one that does not exist', () => {
    expect(regionOpen(regions, 'eu')).toBe(true)
    expect(regionOpen(regions, 'us')).toBe(false)
    expect(regionOpen(regions, 'nowhere')).toBe(false)
  })
})
