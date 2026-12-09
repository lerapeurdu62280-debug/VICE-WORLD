import * as THREE from 'three'
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

// Voiture procédurale partagée : l'avant regarde -Z, le sol est à y = 0.
export type BaseStyle = 'sport' | 'sedan' | 'compact' | 'suv' | 'wagon' | 'van'
// variantes : autres modèles (autre couleur d'origine) de la même carrosserie ; mêmes cotes, même physique, même son
export const VARIANTS = { sedan2: 'sedan', sedan3: 'sedan', compact2: 'compact', compact3: 'compact', suv2: 'suv', suv3: 'suv', suv4: 'suv' } as const satisfies Record<string, BaseStyle>
export type CarStyle = BaseStyle | keyof typeof VARIANTS
export const baseStyle = (style: CarStyle): BaseStyle => (VARIANTS as Record<string, BaseStyle>)[style] ?? (style as BaseStyle)
export type Part = 'paint' | 'glass' | 'dark' | 'chrome' | 'tire' | 'head' | 'tail' | `model:${CarStyle}`

type Spec = {
  width: number; length: number; wheel: number; axle: number
  nose: number; hood: number; belt: number; roof: number; deck: number
  // z de la base du pare-brise, début et fin du toit, base de la lunette
  cabin: [number, number, number, number]
}

// Cotes de véhicules courants d'aujourd'hui (longueur, largeur sans rétros, empattement = 2 × axle), carrosseries génériques sans marque :
// citadine 4,05 m · berline 4,70 m · break 4,65 m · SUV compact 4,50 m · coupé 4,50 m · fourgon 5,40 m
const BASE_SPECS: Record<BaseStyle, Spec> = {
  sport: { width: 1.88, length: 4.5, wheel: 0.35, axle: 1.35, nose: 0.66, hood: 0.88, belt: 0.98, roof: 1.28, deck: 0.98, cabin: [-0.7, 0.1, 0.7, 1.6] },
  sedan: { width: 1.84, length: 4.7, wheel: 0.35, axle: 1.4, nose: 0.74, hood: 0.92, belt: 1.02, roof: 1.46, deck: 1.0, cabin: [-0.95, -0.3, 0.9, 1.6] },
  compact: { width: 1.76, length: 4.05, wheel: 0.32, axle: 1.28, nose: 0.72, hood: 0.88, belt: 0.98, roof: 1.46, deck: 1.0, cabin: [-0.85, -0.1, 0.95, 1.7] },
  wagon: { width: 1.84, length: 4.65, wheel: 0.35, axle: 1.4, nose: 0.74, hood: 0.92, belt: 1.02, roof: 1.5, deck: 1.3, cabin: [-0.95, -0.25, 1.55, 2.2] },
  suv: { width: 1.86, length: 4.5, wheel: 0.37, axle: 1.35, nose: 0.9, hood: 1.08, belt: 1.12, roof: 1.65, deck: 1.15, cabin: [-0.9, -0.35, 1.4, 2.1] },
  van: { width: 2.05, length: 5.4, wheel: 0.36, axle: 1.7, nose: 0.9, hood: 1.05, belt: 1.3, roof: 2.3, deck: 2.25, cabin: [-1.6, -1.1, -0.2, 0.0] },
}
export const CAR_SPECS = { ...BASE_SPECS, ...Object.fromEntries(Object.entries(VARIANTS).map(([name, base]) => [name, BASE_SPECS[base]])) } as Record<CarStyle, Spec>

export const carMaterials = {
  glass: new THREE.MeshPhysicalMaterial({ color: '#0b151b', roughness: 0.03, metalness: 0.55, clearcoat: 1, transparent: true, opacity: 0.9, envMapIntensity: 1.6, side: THREE.DoubleSide }),
  dark: new THREE.MeshStandardMaterial({ color: '#0c0e10', roughness: 0.55, metalness: 0.2 }),
  chrome: new THREE.MeshStandardMaterial({ color: '#d9dde0', roughness: 0.16, metalness: 1 }),
  tire: new THREE.MeshStandardMaterial({ color: '#111213', roughness: 0.88 }),
  head: new THREE.MeshStandardMaterial({ color: '#eef4ff', emissive: '#dce9ff', emissiveIntensity: 2.2, roughness: 0.1 }),
  tail: new THREE.MeshStandardMaterial({ color: '#7a0b08', emissive: '#ff2416', emissiveIntensity: 1.8, roughness: 0.15 }),
}

// Garde les reflets du ciel mais atténue la tache du soleil, qui saturait l'image en blanc.
export function tameSpecular<T extends THREE.Material>(material: T, strength: number): T {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      reflectedLight.directSpecular *= ${strength.toFixed(3)};
      #ifdef USE_CLEARCOAT
        clearcoatSpecularDirect *= ${strength.toFixed(3)};
      #endif`)
  }
  material.customProgramCacheKey = () => `vice-tame-${strength}`
  return material
}

export const carPaint = (color: string) =>
  tameSpecular(new THREE.MeshPhysicalMaterial({ color, metalness: 0.6, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.03 }), 0.3)

type Bucket = Partial<Record<Part, THREE.BufferGeometry[]>>

function put(bucket: Bucket, part: Part, geometry: THREE.BufferGeometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone()
  flat.deleteAttribute('uv')
  flat.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)))
  ;(bucket[part] ??= []).push(flat)
}

const merge = (bucket: Bucket) =>
  Object.entries(bucket).map(([part, list]) => [part as Part, mergeGeometries(list)!] as const)

// Interpolation douce d'une courbe [z, valeur] (z croissants).
function curve(points: Array<[number, number]>, z: number) {
  let i = 0
  while (i < points.length - 2 && z > points[i + 1]![0]) i++
  const [az, av] = points[i]!, [bz, bv] = points[i + 1]!
  const t = THREE.MathUtils.clamp((z - az) / (bz - az), 0, 1)
  return av + (bv - av) * t * t * (3 - 2 * t)
}

// Surface tendue entre des sections de même nombre de points.
function loft(sections: THREE.Vector3[][], capEnds: boolean) {
  const positions: number[] = []
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)
  for (let i = 0; i < sections.length - 1; i++) {
    const a = sections[i]!, b = sections[i + 1]!
    for (let j = 0; j < a.length - 1; j++) {
      tri(a[j]!, a[j + 1]!, b[j]!)
      tri(a[j + 1]!, b[j + 1]!, b[j]!)
    }
  }
  if (capEnds) for (const [section, front] of [[sections[0]!, true], [sections[sections.length - 1]!, false]] as const) {
    const centre = section.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(section.length)
    for (let j = 0; j < section.length - 1; j++) {
      if (front) tri(centre, section[j + 1]!, section[j]!)
      else tri(centre, section[j]!, section[j + 1]!)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  return toCreasedNormals(geometry, THREE.MathUtils.degToRad(42))
}

function beam(bucket: Bucket, part: Part, from: THREE.Vector3, to: THREE.Vector3, radius: number) {
  const direction = to.clone().sub(from)
  const length = direction.length()
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize())
  const e = new THREE.Euler().setFromQuaternion(q)
  const mid = from.clone().add(to).multiplyScalar(0.5)
  put(bucket, part, new THREE.CylinderGeometry(radius, radius, length, 6), mid.x, mid.y, mid.z, e.x, e.y, e.z)
}

const bodies = new Map<CarStyle, ReturnType<typeof merge>>()

export function carBody(style: CarStyle, withoutWheels = false) {
  const real = models.get(style)
  if (real) return [[`model:${style}` as Part, withoutWheels && real.wheels.length ? real.body : real.geometry]] as ReturnType<typeof merge>
  const cached = bodies.get(style)
  if (cached) return cached
  const s = CAR_SPECS[style]
  const half = s.length / 2, w = s.width / 2
  const [c0, c1, c2, c3] = s.cabin
  const b: Bucket = {}

  const halfWidth = (z: number) => curve([[-half, w * 0.74], [-half + 0.28, w * 0.94], [-s.axle, w], [0, w * 0.95], [s.axle, w * 1.01], [half - 0.28, w * 0.95], [half, w * 0.8]], z)
  const top = (z: number) => curve([[-half, s.nose - 0.03], [-half + 0.22, s.nose + 0.05], [-s.axle, s.hood], [c0, s.belt], [c3, s.deck], [half - 0.12, s.deck - 0.02], [half, s.deck - 0.16]], z)
  const arch = s.wheel + 0.05
  const sill = (z: number) => curve([[-half, 0.4], [-half + 0.3, 0.26], [half - 0.35, 0.28], [half, 0.46]], z)
  const bottom = (z: number) => {
    let y = sill(z)
    for (const axle of [-s.axle, s.axle]) {
      const d = Math.abs(z - axle)
      if (d < arch) y = Math.max(y, s.wheel + Math.sqrt(arch * arch - d * d))
    }
    return y
  }

  const sections: THREE.Vector3[][] = []
  const stations = 96
  for (let i = 0; i <= stations; i++) {
    const z = -half + (i / stations) * s.length
    const hw = halfWidth(z), t = top(z), y0 = Math.min(bottom(z), t - 0.07), h = t - sill(z)
    // les flancs gardent leur galbe ; l'arche de roue ne fait que les rogner
    const side = (f: number) => Math.max(y0, sill(z) + h * f)
    const right: Array<[number, number]> = [
      [hw * 0.9, y0], [hw * 0.985, side(0.14)], [hw, side(0.45)], [hw * 0.965, side(0.6)],
      [hw * 0.995, side(0.74)], [hw * 0.94, t - 0.045], [hw * 0.8, t - 0.004], [hw * 0.42, t + 0.028],
    ]
    const ring = [...right, [0, t + 0.036] as [number, number], ...[...right].reverse().map(([x, y]) => [-x, y] as [number, number]), right[0]!]
    sections.push(ring.map(([x, y]) => new THREE.Vector3(x, y, z)))
  }
  put(b, 'paint', loft(sections, true))

  // Habitacle : pare-brise, vitres, lunette en verre ; toit et montants peints.
  const baseW = w * 0.86, roofW = w * 0.64
  const station = (z: number, y: number, topW: number) => {
    const base = top(z) - 0.02
    return [
      new THREE.Vector3(baseW, base, z), new THREE.Vector3(topW, y - 0.05, z), new THREE.Vector3(topW * 0.62, y, z),
      new THREE.Vector3(-topW * 0.62, y, z), new THREE.Vector3(-topW, y - 0.05, z), new THREE.Vector3(-baseW, base, z),
    ]
  }
  const front = station(c0, top(c0) + 0.02, baseW * 0.96)
  const roofFront = station(c1, s.roof, roofW)
  const roofMid = station((c1 + c2) / 2, s.roof + 0.045, roofW)
  const roofBack = station(c2, s.roof, roofW)
  const back = station(c3, top(c3) + 0.02, baseW * 0.96)
  put(b, 'glass', loft([front, roofFront, roofMid, roofBack, back], false))
  const lift = (p: THREE.Vector3) => p.clone().setY(p.y + 0.014)
  put(b, 'paint', loft([roofFront, roofMid, roofBack].map((r) => r.slice(1, 5).map(lift)), false))
  for (const side of [0, 1]) {
    const edge = side ? 4 : 1, low = side ? 5 : 0
    for (const [from, to] of [[front[low]!, roofFront[edge]!], [roofFront[edge]!, roofMid[edge]!], [roofMid[edge]!, roofBack[edge]!], [roofBack[edge]!, back[low]!]]) beam(b, 'paint', from!, to!, 0.042)
    beam(b, 'dark', roofMid[low]!, roofMid[edge]!, 0.045)
    beam(b, 'chrome', front[low]!, back[low]!, 0.016)
  }

  for (const side of [-1, 1]) {
    // passages de roues
    for (const axle of [-s.axle, s.axle]) {
      put(b, 'dark', new THREE.TorusGeometry(arch, 0.035, 6, 24, Math.PI), side * (halfWidth(axle) - 0.015), s.wheel, axle, 0, Math.PI / 2, 0)
      put(b, 'dark', new THREE.BoxGeometry(0.06, arch - 0.08, arch * 1.9), side * (w - 0.52), s.wheel + (arch - 0.08) / 2, axle)
    }
    // phares, feux, prises d'air
    put(b, 'dark', new THREE.BoxGeometry(0.52, 0.16, 0.1), side * w * 0.46, s.nose - 0.13, -half - 0.005)
    put(b, 'head', new THREE.BoxGeometry(0.44, 0.065, 0.06), side * w * 0.47, s.nose - 0.11, -half - 0.05)
    put(b, 'tail', new THREE.BoxGeometry(w * 0.52, 0.075, 0.07), side * w * 0.45, s.deck - 0.25, half + 0.015)
    put(b, 'dark', new THREE.BoxGeometry(0.4, 0.15, 0.1), side * w * 0.52, 0.47, -half + 0.01)
    put(b, 'chrome', new THREE.CylinderGeometry(0.085, 0.085, 0.12, 14), side * w * 0.44, 0.45, half, Math.PI / 2)
    // bas de caisse, rétroviseurs, poignées
    put(b, 'dark', new THREE.BoxGeometry(0.1, 0.14, (s.axle - arch) * 2), side * (w * 0.93), 0.31, 0)
    put(b, 'dark', new THREE.BoxGeometry(0.2, 0.05, 0.08), side * (baseW + 0.08), s.belt + 0.05, c0 + 0.12)
    put(b, 'paint', new THREE.SphereGeometry(0.13, 14, 10).scale(0.95, 0.65, 1.15), side * (baseW + 0.2), s.belt + 0.1, c0 + 0.14)
    put(b, 'chrome', new THREE.BoxGeometry(0.025, 0.035, 0.2), side * (halfWidth(0.45) * 0.995), s.belt - 0.16, 0.45)
  }
  put(b, 'dark', new THREE.BoxGeometry(w * 0.7, 0.2, 0.1), 0, 0.5, -half + 0.005)
  for (let i = 0; i < 3; i++) put(b, 'chrome', new THREE.BoxGeometry(w * 0.64, 0.012, 0.03), 0, 0.44 + i * 0.06, -half - 0.048)
  put(b, 'dark', new THREE.BoxGeometry(w * 1.5, 0.16, 0.18), 0, 0.4, half - 0.07)
  put(b, 'tail', new THREE.BoxGeometry(w * 0.42, 0.022, 0.04), 0, s.deck - 0.25, half + 0.02)
  put(b, 'chrome', new THREE.BoxGeometry(0.46, 0.13, 0.02), 0, s.deck - 0.42, half + 0.012)
  put(b, 'dark', new THREE.BoxGeometry(w * 1.55, 0.12, s.length - 1.1), 0, 0.33, 0)
  if (style === 'sport') put(b, 'paint', new THREE.BoxGeometry(w * 1.6, 0.045, 0.24), 0, s.deck + 0.05, half - 0.2, -0.12)

  const result = merge(b)
  bodies.set(style, result)
  return result
}

const wheels = new Map<string, ReturnType<typeof merge>>()

// Roue d'axe +Y, face extérieure vers +Y.
export function carWheel(radius: number, width = 0.3) {
  const key = `${radius}:${width}`
  const cached = wheels.get(key)
  if (cached) return cached
  const b: Bucket = {}
  const h = width / 2
  const profile = [[radius * 0.68, -h * 0.9], [radius * 0.9, -h], [radius * 0.985, -h * 0.72], [radius, -h * 0.4], [radius, h * 0.4], [radius * 0.985, h * 0.72], [radius * 0.9, h], [radius * 0.68, h * 0.9]]
  put(b, 'tire', new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 32))
  for (const y of [-h * 0.2, h * 0.2]) put(b, 'dark', new THREE.TorusGeometry(radius * 1.001, 0.006, 4, 32), 0, y, 0, Math.PI / 2)
  put(b, 'dark', new THREE.CylinderGeometry(radius * 0.67, radius * 0.67, width * 0.5, 28), 0, -h * 0.2, 0)
  put(b, 'chrome', new THREE.TorusGeometry(radius * 0.66, radius * 0.04, 8, 36), 0, h * 0.9, 0, Math.PI / 2)
  put(b, 'chrome', new THREE.CylinderGeometry(radius * 0.17, radius * 0.19, 0.07, 18), 0, h * 0.85, 0)
  for (let i = 0; i < 5; i++) for (const spread of [-0.17, 0.17]) {
    const a = i * Math.PI * 2 / 5 + spread
    put(b, 'chrome', new THREE.BoxGeometry(radius * 0.52, 0.035, radius * 0.09), Math.cos(a) * radius * 0.4, h * 0.82, -Math.sin(a) * radius * 0.4, 0, a, 0)
  }
  const result = merge(b)
  wheels.set(key, result)
  return result
}

export function partMeshes(parts: ReturnType<typeof merge>, paint: THREE.Material) {
  return parts.map(([part, geometry]) => {
    const model = part.startsWith('model:')
    const mesh = new THREE.Mesh(geometry, model ? modelMaterial(part.slice(6) as CarStyle, paint) : part === 'paint' ? paint : carMaterials[part as keyof typeof carMaterials])
    mesh.castShadow = part !== 'glass' && part !== 'head' && part !== 'tail'
    mesh.receiveShadow = true
    return mesh
  })
}

// Voiture complète à roues fixes (trafic) : une géométrie par matériau.
const parked = new Map<CarStyle, ReturnType<typeof merge>>()
export function staticCar(style: CarStyle) {
  if (models.has(style)) return carBody(style) // les roues sont dans le modèle
  const cached = parked.get(style)
  if (cached) return cached
  const s = CAR_SPECS[style]
  const b: Bucket = {}
  for (const [part, geometry] of carBody(style)) put(b, part, geometry)
  for (const z of [-s.axle, s.axle]) for (const side of [-1, 1]) {
    for (const [part, geometry] of carWheel(s.wheel)) put(b, part, geometry, side * (s.width / 2 - 0.15), s.wheel, z, 0, 0, -side * Math.PI / 2)
  }
  const result = merge(b)
  parked.set(style, result)
  return result
}

tameSpecular(carMaterials.glass, 0.08)
tameSpecular(carMaterials.chrome, 0.3)

// Vrais modèles de véhicules (CC0, voir public/models/cars/LICENCES.md) : carrosserie et roues dans un seul maillage.
// Les styles sans modèle gardent la carrosserie générée plus haut. yaw : le modèle regarde +Z, la voiture du jeu -Z.
const FILES: Partial<Record<CarStyle, string>> = { sedan: 'silver-sedan-car', compact: 'blue-hatchback-car', wagon: 'gray-station-wagon', suv: 'gray-crossover-suv', van: 'white-delivery-van', sport: 'white-compact-coupe', sedan2: 'red-sedan-car', sedan3: 'navy-blue-sedan-car', compact2: 'burgundy-hatchback-car', compact3: 'beige-hatchback-car', suv2: 'red-crossover-suv', suv3: 'blue-crossover-suv', suv4: 'silver-crossover-suv' }
type ModelWheel = { geometry: THREE.BufferGeometry; x: number; y: number; z: number }
const models = new Map<CarStyle, { geometry: THREE.BufferGeometry; body: THREE.BufferGeometry; wheels: ModelWheel[]; material: THREE.MeshStandardMaterial }>()
export const carModelWheels = (style: CarStyle) => models.get(style)?.wheels ?? []

// le modèle est un seul maillage : on en détache les roues pour qu'elles tournent et braquent.
// Centre de chaque roue : milieu des points qui touchent le sol ; un triangle est une roue s'il est dans le disque de la roue, côté flanc
function splitWheels(source: THREE.BufferGeometry, radius: number) {
  const g = source.index ? source.toNonIndexed() : source.clone()
  const pos = g.attributes.position!, count = pos.count / 3
  const centres = new Map<number, { x: number; z: number; n: number }>()
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 0.07) continue
    const side = pos.getX(i) > 0 ? 1 : 0, end = pos.getZ(i) < 0 ? 0 : 1, c = centres.get(side * 2 + end) ?? { x: 0, z: 0, n: 0 }
    c.x += pos.getX(i); c.z += pos.getZ(i); c.n++
    centres.set(side * 2 + end, c)
  }
  if (centres.size !== 4) return null
  const wheels = [...centres.entries()].map(([key, c]) => ({ key, x: c.x / c.n, y: radius, z: c.z / c.n }))
  // tous les sommets du triangle doivent être dans le disque : un triangle de garde-boue dont seul le centre y tombe resterait à la caisse
  const reach = radius * 1.04, owner = new Int8Array(count).fill(-1)
  for (let t = 0; t < count; t++) {
    let cx = 0
    for (let k = 0; k < 3; k++) cx += pos.getX(t * 3 + k) / 3
    wheels.forEach((w, i) => {
      if (Math.sign(cx) !== Math.sign(w.x) || Math.abs(cx) <= Math.abs(w.x) - 0.32) return
      for (let k = 0; k < 3; k++) if (Math.hypot(pos.getY(t * 3 + k) - w.y, pos.getZ(t * 3 + k) - w.z) > reach) return
      owner[t] = i
    })
  }
  const names = Object.keys(g.attributes)
  const build = (pick: (t: number) => boolean, shift?: { x: number; y: number; z: number }) => {
    const out = new THREE.BufferGeometry()
    for (const name of names) {
      const a = g.attributes[name]! as THREE.BufferAttribute, size = a.itemSize, list: number[] = []
      for (let t = 0; t < count; t++) if (pick(t)) for (let k = 0; k < 3; k++) for (let c = 0; c < size; c++) list.push(a.array[(t * 3 + k) * size + c]!)
      out.setAttribute(name, new THREE.BufferAttribute(new Float32Array(list), size))
    }
    if (shift) out.translate(-shift.x, -shift.y, -shift.z)
    out.computeBoundingSphere()
    return out
  }
  return { body: build((t) => owner[t] === -1), wheels: wheels.map((w, i) => ({ geometry: build((t) => owner[t] === i, w), x: w.x, y: w.y, z: w.z })) }
}

export const hasCarModel = (style: CarStyle) => models.has(style)

export async function loadCarModels(renderer: THREE.WebGLRenderer, base = '/models/cars/') {
  const loader = new GLTFLoader()
  // les modèles sont en rendu physique (métal + cartes de rugosité) : sans environnement à refléter, la carrosserie reste terne
  const pmrem = new THREE.PMREMGenerator(renderer)
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  pmrem.dispose()
  await Promise.all(Object.entries(FILES).map(async ([style, file]) => {
    try {
      const gltf = await loader.loadAsync(`${base}${file}.glb`)
      let mesh: THREE.Mesh | undefined
      gltf.scene.traverse((o) => { if (!mesh && o instanceof THREE.Mesh) mesh = o })
      if (!mesh) return
      const geometry = mesh.geometry.clone()
      geometry.applyMatrix4(mesh.matrixWorld)
      geometry.computeBoundingBox()
      const box = geometry.boundingBox!, spec = CAR_SPECS[style as CarStyle]
      const sz = spec.length / (box.max.z - box.min.z), sx = spec.width / (box.max.x - box.min.x)
      // pieds au sol, centré, mis à l'échelle des cotes de la fiche ; l'avant du modèle (+Z) tourne vers -Z
      geometry.translate(-(box.max.x + box.min.x) / 2, -box.min.y, -(box.max.z + box.min.z) / 2)
      geometry.scale(sx, sz * 0.97, sz)
      geometry.rotateY(Math.PI)
      geometry.computeBoundingSphere()
      const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial
      material.side = THREE.FrontSide
      material.envMap = environment
      material.envMapIntensity = 0.45 // la salle de reflet laissait des taches sombres sur le capot
      const split = splitWheels(geometry, spec.wheel)
      models.set(style as CarStyle, { geometry, body: split?.body ?? geometry, wheels: split?.wheels ?? [], material })
    } catch (error) { console.warn('modèle de véhicule indisponible, carrosserie générée conservée :', file, error) }
  }))
}

// couleurs d'origine du modèle : aucune teinte (une teinte par-dessus la texture donnait des bruns boueux)
// exception : une peinture presque noire donne un noir mat (texture assombrie, sans les cartes de brillance du modèle)
const mattes = new Map<CarStyle, THREE.MeshStandardMaterial>()
function modelMaterial(style: CarStyle, paint: THREE.Material) {
  const base = models.get(style)!.material, color = (paint as THREE.MeshStandardMaterial).color
  if (!color || color.r + color.g + color.b > 0.18) return base
  let matte = mattes.get(style)
  if (!matte) {
    matte = base.clone()
    matte.color.setScalar(0.07)
    matte.roughnessMap = null
    matte.metalnessMap = null
    matte.roughness = 0.82
    matte.metalness = 0.05
    matte.envMapIntensity = 0.35
    mattes.set(style, matte)
  }
  return matte
}

export const isCarModelPart = (part: string) => part.startsWith('model:')
// matière du modèle pour les voitures instanciées (la teinte par instance passe par softTint)
export const carModelMaterial = (style: CarStyle) => models.get(style)!.material
export const softTint = (_hex: string) => '#ffffff'
