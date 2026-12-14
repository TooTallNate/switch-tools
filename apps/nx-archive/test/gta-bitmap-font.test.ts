import { expect, it } from 'vitest'
import { parseBmfont } from '@tootallnate/bmfont'
import { bitmapFontToBmfontZip, readBmfontZip } from '@tootallnate/bitmap-font'
import { txdNode } from '~/lib/gta3'
import { classifyNode } from '~/lib/media/classify'
import { bmfontBitmapFont, resolveBmfontPages } from '~/lib/preview'

function words(...values: number[]) {
  return new Uint8Array(Uint32Array.from(values).buffer)
}

function chunk(type: number, ...parts: Uint8Array[]) {
  const length = parts.reduce((sum, b) => sum + b.length, 0)
  const result = new Uint8Array(12 + length)
  result.set(words(type, length, 0x310))
  let at = 12
  for (const b of parts) {
    result.set(b, at)
    at += b.length
  }
  return result
}

it('opens a GTA bitmap as a real BMFont pointing to its original atlas and exports both case aliases', async () => {
  const pixels = new Uint8Array(512 * 512 / 2)
  // A: column 1, row 2, ink offset (2, 8). The middle pixel is
  // below the ink-bound threshold but should retain its coverage.
  pixels.set([0x21, 1], (88 * 512 + 34) / 2)
  const palette = new Uint8Array(64)
  palette.set([255, 255, 255, 128, 255, 255, 255, 20], 4)
  const header = words(512, 512, 4, 0x4504, ...Array(8).fill(0), pixels.length, palette.length, 0, 0)
  const txd = chunk(22, chunk(1, words(1)), chunk(21,
    chunk(1, words(0x325350)), chunk(2, new TextEncoder().encode('font1')), chunk(2),
    chunk(1, chunk(1, header), chunk(1, pixels, palette))))
  const root = txdNode('/FONTS.TXD', 'FONTS.TXD', new Blob([txd]))
  const nodes = await root.getChildren!()
  const node = nodes.find(n => n.name.endsWith('.fnt'))!
  expect(classifyNode(node, node.id)).toMatchObject({ kind: 'font', previewKind: 'bmfont-info' })
  const bytes = new Uint8Array(await (await node.blob!()).arrayBuffer())
  const descriptor = parseBmfont(bytes)
  expect(descriptor.pages).toEqual(['font1.png'])
  expect(descriptor.chars.find(c => c.id === 65)).toMatchObject({ x: 34, y: 88, width: 3, yoffset: 8 })
  const font = await bmfontBitmapFont(node.name, bytes, await resolveBmfontPages(node, root, descriptor))
  const exported = readBmfontZip(bitmapFontToBmfontZip(font))
  for (const cp of [65, 97]) {
    const glyph = exported.glyphs.find(g => g.codepoints.includes(cp))!
    expect([...glyph.coverage]).toEqual([255, 40, 255])
  }
})
