import { expect, it, vi } from 'vitest'
import { buildRootNode } from '~/lib/archive'
import * as sevenzip from '~/lib/sevenzip'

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
