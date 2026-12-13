import { expect, it, vi } from 'vitest'
import { buildRootNode } from '~/lib/archive'
import * as sevenzip from '~/lib/sevenzip'

it('lists an ISO from a single cached prefix, deferring distant payloads until open', async () => {
  const sector = 2048
  const prefix = new Uint8Array(21 * sector)
  const view = new DataView(prefix.buffer)
  const pvd = 16 * sector
  prefix.set([1, 67, 68, 48, 48, 49, 1], pvd)
  view.setUint32(pvd + 156 + 2, 20, true)
  view.setUint32(pvd + 156 + 10, sector, true)
  const record = 20 * sector
  prefix[record] = 44
  view.setUint32(record + 2, 200000, true)
  view.setUint32(record + 10, 4, true)
  prefix[record + 32] = 10
  prefix.set(new TextEncoder().encode('DEMO.XYZ;1'), record + 33)
  const read = vi.fn(async () => new Blob([prefix]))
  const data = vi.fn(async () => ({
    slice: (start: number) => {
      expect(start).toBe(200000 * sector)
      return new Blob(['test'])
    },
  } as unknown as Blob))
  const mock = vi.spyOn(sevenzip, 'sevenZipEntries').mockResolvedValue([{
    name: 'disc.iso', size: 4_640_997_376, isDirectory: false,
    data, prefix: { size: prefix.length, read },
  }])
  try {
    const root = await buildRootNode(new Blob(['fixture']), 'disc.7z', {
      getKeys: () => null, requestKeys: () => {},
    })
    const [iso] = await root.getChildren!()
    const [leaf] = await iso.getChildren!()
    expect(leaf.name).toBe('DEMO.XYZ')
    expect(read).toHaveBeenCalledTimes(1)
    expect(data).not.toHaveBeenCalled()
    expect(await (await leaf.blob!()).text()).toBe('test')
    expect(data).toHaveBeenCalledTimes(1)
  } finally {
    mock.mockRestore()
  }
})

it('keeps absolute sector offsets above 2 GiB when slicing nested archive members', async () => {
  const slice = vi.fn(() => new Blob(['data']))
  const size = 4_640_997_376
  const mock = vi.spyOn(sevenzip, 'sevenZipEntries').mockResolvedValue([{
    name: 'disc.iso', size, isDirectory: false,
    data: async () => ({ size, slice } as unknown as Blob),
  }])
  try {
    const root = await buildRootNode(new Blob(['fixture']), 'disc.7z', {
      getKeys: () => null, requestKeys: () => {},
    })
    const [iso] = await root.getChildren!()
    const file = await iso.blob!()
    const offset = 2_352_642_048
    await file.slice(offset, offset + 4).arrayBuffer()
    expect(slice).toHaveBeenCalledWith(offset, offset + 4, undefined)
    expect(file.slice(-4).size).toBe(4)
  } finally {
    mock.mockRestore()
  }
})
