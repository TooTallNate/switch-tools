/** View one named collision object at a time; the objects use local coordinates. */
import { useMemo, useState } from "react"
import { BoxGeometry, SphereGeometry, type BufferGeometry } from "three"
import type { readCol } from "@tootallnate/gta3"
import { MeshViewer, type RenderableMesh } from "./mesh-viewer"

type Models = ReturnType<typeof readCol>

function collisionMesh(model: Models[number]): RenderableMesh {
  const positions = model.vertices.flat()
  const indices = model.faces.flatMap(face => face.indices)
  function append(geometry: BufferGeometry) {
    const first = positions.length / 3
    for (const value of geometry.getAttribute("position").array) positions.push(value)
    for (const index of geometry.index!.array) indices.push(first + index)
    geometry.dispose()
  }
  for (const { min, max } of model.boxes) {
    const size = min.map((x, i) => max[i] - x)
    const center = min.map((x, i) => (max[i] + x) / 2)
    append(new BoxGeometry(...size).translate(center[0], center[1], center[2]))
  }
  for (const { radius, center } of model.spheres) {
    append(new SphereGeometry(radius, 16, 10).translate(center[0], center[1], center[2]))
  }
  return { upAxis: "z-up", lods: [{
    positions: Float32Array.from(positions), indices: Uint32Array.from(indices), numVertices: positions.length / 3,
    sections: [{ firstIndex: 0, numTriangles: indices.length / 3, materialIndex: 0 }],
  }] }
}

export function GtaCollisionPreview({ models }: { models: Models }) {
  const [index, setIndex] = useState(0)
  const model = models[index]
  const mesh = useMemo(() => model && collisionMesh(model), [model])
  if (!model) return <p>No collision records.</p>
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b px-4 py-2 text-xs">
        <label>Collision model <select className="rounded border bg-background p-1" value={index} onChange={e => setIndex(Number(e.target.value))}>
          {models.map((m, i) => <option value={i} key={i}>{i + 1}. {m.name}</option>)}
        </select></label>
        {model.spheres.length} spheres · {model.boxes.length} boxes · {model.faces.length} triangles
        {model.invalidFaces > 0 && ` · ${model.invalidFaces} invalid faces omitted`}
      </div>
      <div className="min-h-0 flex-1 p-3">
        {mesh.lods[0].indices.length
          ? <MeshViewer key={index} mesh={mesh} baseName={model.name} />
          : <p>Bounds only: {model.bounds.min.join(", ")} → {model.bounds.max.join(", ")}</p>}
      </div>
    </div>
  )
}
