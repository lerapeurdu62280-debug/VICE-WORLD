// Rendu des bâtiments détaillés : matériaux partagés, détail près du joueur, volumes texturés plus loin.
import * as THREE from 'three'
import type { Ground, Sector } from './data.ts'
import { detailed, emptyMesh, footprint, inside, occupancy, simple, type Attributes, type Context, type Door, type Mesh } from './batiments.ts'
import { drivable, furnish, solids, world, type Decor } from './amenagements.ts'
import { createNature } from './nature.ts'
import { dayGlow, glow, litWindows, night, weather } from './graphismes.ts'
import { realCrossings, urbanise, type Lamp, type Osm, type Sign } from './urbain.ts'
import { details, gambetta, inZone, manualOn } from './gambetta.ts'
import { LOT1, lot1Obstacles, lot1On, lot1Signs, shade } from './lille-lot1.ts'
import { ROAD, frame, street, streetNetwork, type Obstacle, type Road } from './rues.ts'

const CHUNK = 80 // m : taille d'un îlot de chargement
export const HD_NEAR = 130, MID_FAR = 420 // détail sous 130 m, volumes texturés jusqu'à 420 m, silhouettes au-delà

// Textures dessinées : couleur + relief (carte de normales calculée depuis les hauteurs). Aucune image externe.
function texture(size: number, draw: (c: CanvasRenderingContext2D, h: CanvasRenderingContext2D, random: () => number) => void, strength: number) {
  const canvas = () => { const e = document.createElement('canvas'); e.width = e.height = size; return e.getContext('2d', { willReadFrequently: true })! }
  const c = canvas(), h = canvas()
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  h.fillStyle = '#808080'
  h.fillRect(0, 0, size, size)
  draw(c, h, random)
  // grain et salissures : rien n'est parfaitement uni
  for (let i = 0; i < size * 14; i++) { const x = random() * size, y = random() * size; c.fillStyle = random() < 0.5 ? 'rgba(0,0,0,0.09)' : 'rgba(255,255,255,0.07)'; c.fillRect(x, y, 2, 2) }
  for (let i = 0; i < 26; i++) {
    const x = random() * size, y = random() * size, r = 10 + random() * size / 7, g = c.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, `rgba(40,32,22,${0.04 + random() * 0.07})`)
    g.addColorStop(1, 'rgba(40,32,22,0)')
    c.fillStyle = g
    c.fillRect(x - r, y - r, r * 2, r * 2)
  }
  const src = h.getImageData(0, 0, size, size).data, normal = canvas(), image = normal.createImageData(size, size)
  const at = (x: number, y: number) => src[(((y + size) % size) * size + ((x + size) % size)) * 4]! / 255
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = (at(x - 1, y) - at(x + 1, y)) * strength, ny = (at(x, y + 1) - at(x, y - 1)) * strength, l = Math.hypot(nx, ny, 1), i = (y * size + x) * 4
    image.data[i] = (nx / l * 0.5 + 0.5) * 255
    image.data[i + 1] = (ny / l * 0.5 + 0.5) * 255
    image.data[i + 2] = (1 / l * 0.5 + 0.5) * 255
    image.data[i + 3] = 255
  }
  normal.putImageData(image, 0, 0)
  const make = (e: HTMLCanvasElement, srgb: boolean) => {
    const t = new THREE.CanvasTexture(e)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = 8
    if (srgb) t.colorSpace = THREE.SRGBColorSpace
    return t
  }
  return { map: make(c.canvas, true), normalMap: make(normal.canvas, false) }
}

// lignes de blocs décalés (brique, pierre, tuile, ardoise)
function courses(c: CanvasRenderingContext2D, h: CanvasRenderingContext2D, random: () => number, o: { rows: number; cols: number; joint: string; gap: number; colors: string[]; slope?: boolean }) {
  const size = c.canvas.width, rh = size / o.rows, cw = size / o.cols
  c.fillStyle = o.joint
  c.fillRect(0, 0, size, size)
  h.fillStyle = '#404040'
  h.fillRect(0, 0, size, size)
  for (let r = 0; r < o.rows; r++) for (let k = -1; k < o.cols; k++) {
    const x = (k + (r % 2) / 2) * cw, y = r * rh, color = o.colors[Math.floor(random() * o.colors.length)]!
    for (const dx of [0, size]) {
      c.fillStyle = color
      c.fillRect(x + dx + o.gap, y + o.gap, cw - o.gap, rh - o.gap)
      if (o.slope) {
        // recouvrement : chaque rang remonte sous le suivant
        const g = h.createLinearGradient(0, y, 0, y + rh)
        g.addColorStop(0, '#505050')
        g.addColorStop(1, '#e0e0e0')
        h.fillStyle = g
      } else { const v = 190 + random() * 40 | 0; h.fillStyle = `rgb(${v},${v},${v})` }
      h.fillRect(x + dx + o.gap, y + o.gap, cw - o.gap, rh - o.gap)
    }
  }
}

// rangs de pavés bombés de largeurs inégales (le motif se raccorde d'un bord à l'autre)
function setts(c: CanvasRenderingContext2D, h: CanvasRenderingContext2D, random: () => number, joint: string, colors: string[], rows: number, min: number, max: number) {
  const size = c.canvas.width, rh = size / rows
  c.fillStyle = joint
  c.fillRect(0, 0, size, size)
  h.fillStyle = '#303030'
  h.fillRect(0, 0, size, size)
  for (let row = 0; row < rows; row++) {
    for (let x = random() * min, end = x + size; x < end - 8;) {
      let w = min + random() * (max - min)
      if (end - x - w < min) w = end - x
      const y = row * rh + (random() - 0.5) * 4, tall = rh - 4 - random() * 3, color = colors[Math.floor(random() * colors.length)]!, v = 170 + random() * 70 | 0
      for (const dx of [0, -size]) {
        c.fillStyle = color
        c.beginPath(); c.roundRect(x + dx + 2, y + 2, w - 4, tall, 7); c.fill()
        h.fillStyle = `rgb(${v - 60},${v - 60},${v - 60})`
        h.beginPath(); h.roundRect(x + dx + 2, y + 2, w - 4, tall, 7); h.fill()
        h.fillStyle = `rgb(${v},${v},${v})`
        h.beginPath(); h.roundRect(x + dx + 6, y + 6, w - 12, tall - 8, 6); h.fill()
      }
      x += w
    }
  }
}

// moellons : rangs de hauteurs inégales, pierres aux angles irréguliers, joints de mortier clair
function rubble(c: CanvasRenderingContext2D, h: CanvasRenderingContext2D, random: () => number) {
  const size = c.canvas.width, rows: number[] = []
  for (let sum = 0; sum < size;) { const v = 70 + random() * 75; rows.push(v); sum += v }
  const scale = size / rows.reduce((a, b) => a + b)
  c.fillStyle = '#a79f8b'
  c.fillRect(0, 0, size, size)
  h.fillStyle = '#383838'
  h.fillRect(0, 0, size, size)
  let y = 0
  for (const row of rows) {
    const tall = row * scale
    for (let x = random() * 90, end = x + size; x < end - 8;) {
      let w = 80 + random() * 190
      if (end - x - w < 90) w = end - x
      const colour = ['#b9aa86', '#9b8f74', '#cbbd9a', '#857c66', '#ada28a', '#a39070'][Math.floor(random() * 6)]!, v = 150 + random() * 100 | 0
      const j = () => random() * 16, q = [[4 + j(), 4 + j()], [w * 0.5, 3 + j() * 0.5], [w - 4 - j(), 4 + j()], [w - 4 - j() * 0.5, tall * 0.5], [w - 4 - j(), tall - 4 - j()], [w * 0.5, tall - 3 - j() * 0.5], [4 + j(), tall - 4 - j()], [4 + j() * 0.5, tall * 0.5]]
      const speckles = Array.from({ length: 14 }, () => [random() * w * 0.8 + w * 0.1, random() * tall * 0.7 + tall * 0.15, 2 + random() * 6, random()])
      for (const dx of [0, -size]) {
        for (const [ctx, fill] of [[c, colour], [h, `rgb(${v},${v},${v})`]] as const) {
          ctx.fillStyle = fill
          ctx.beginPath()
          q.forEach(([a, b], i) => i ? ctx.lineTo(x + dx + a!, y + b!) : ctx.moveTo(x + dx + a!, y + b!))
          ctx.fill()
        }
        for (const [a, b, s, tone] of speckles) { c.fillStyle = tone! < 0.5 ? 'rgba(60,52,38,0.22)' : 'rgba(235,225,200,0.2)'; c.fillRect(x + dx + a!, y + b!, s!, s!) }
      }
      x += w
    }
    y += tall
  }
  patina(c, random, 46)
}

// salissures : taches larges et coulures verticales, répétées sans raccord
function patina(c: CanvasRenderingContext2D, random: () => number, count: number, strength = 1) {
  const size = c.canvas.width
  for (let i = 0; i < count; i++) {
    const x = random() * size, y = random() * size, r = size * (0.03 + random() * 0.1), dark = random() < 0.7
    for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) {
      const g = c.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r)
      g.addColorStop(0, dark ? `rgba(52,45,34,${0.2 * strength})` : `rgba(232,222,198,${0.14 * strength})`); g.addColorStop(1, 'rgba(52,45,34,0)')
      c.fillStyle = g; c.fillRect(x + dx - r, y + dy - r, r * 2, r * 2)
    }
    if (i % 3 === 0) { c.fillStyle = `rgba(55,48,36,${0.1 * strength})`; c.fillRect(x, y, size * (0.004 + random() * 0.01), r * 2.5) }
  }
}

// matière photographique CC0 (ambientCG, voir public/textures/pbr/LICENCES.md) : couleur, relief et rugosité réels
async function photo(name: string) {
  const loader = new THREE.TextureLoader()
  const load = async (kind: string, srgb: boolean) => {
    const t = await loader.loadAsync(`/textures/pbr/${name}-${kind}.jpg`)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = 8
    if (srgb) t.colorSpace = THREE.SRGBColorSpace
    return t
  }
  const [map, normalMap, roughnessMap] = await Promise.all([load('Color', true), load('NormalGL', false), load('Roughness', false)])
  return { map, normalMap, roughnessMap }
}

// dalles de béton : la photo donne le grain, un quadrillage de joints et une teinte par dalle cassent la répétition
async function slabs() {
  const t = await photo('Concrete034'), image = t.map.image as HTMLImageElement
  const size = 1024, e = document.createElement('canvas')
  e.width = e.height = size
  const c = e.getContext('2d')!
  c.drawImage(image, 0, 0, size, size)
  const n = 6, cell = size / n
  let seed = 11
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) { c.fillStyle = random() < 0.5 ? `rgba(70,62,50,${0.04 + random() * 0.12})` : `rgba(255,250,240,${0.04 + random() * 0.08})`; c.fillRect(k * cell, r * cell, cell, cell) }
  c.strokeStyle = 'rgba(40,36,30,0.75)'
  c.lineWidth = 5
  for (let i = 0; i <= n; i++) { c.beginPath(); c.moveTo(i * cell, 0); c.lineTo(i * cell, size); c.moveTo(0, i * cell); c.lineTo(size, i * cell); c.stroke() }
  const map = new THREE.CanvasTexture(e)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.anisotropy = 8
  map.colorSpace = THREE.SRGBColorSpace
  return { map, normalMap: t.normalMap, roughnessMap: t.roughnessMap }
}

export async function createMaterials(renderer: THREE.WebGLRenderer) {
  const flat = (color: string, bump: number) => (c: CanvasRenderingContext2D, h: CanvasRenderingContext2D, random: () => number) => {
    c.fillStyle = color
    c.fillRect(0, 0, c.canvas.width, c.canvas.height)
    for (let i = 0; i < 2600; i++) { const v = 128 + (random() - 0.5) * bump | 0; h.fillStyle = `rgb(${v},${v},${v})`; h.fillRect(random() * c.canvas.width, random() * c.canvas.width, 4, 4) }
  }
  // chaque entrée : texture, taille réelle couverte (m), force du relief, rugosité
  const specs = {
    brique: [() => photo('Bricks105'), 2, 1],
    // pierre de taille calcaire : assises de 30 cm, blocs de 80 cm, tons crème variés, joints fins, coulures
    pierre: [() => texture(1024, (c, h, r) => { courses(c, h, r, { rows: 8, cols: 3, joint: '#8d897c', gap: 5, colors: ['#ddd5c3', '#d3cab7', '#e0d9c9', '#cbc2ae', '#d8cfbb', '#cfc5b1', '#e4ddcd'] }); patina(c, r, 70, 0.45) }, 1.5), 2.4, 0.95],
    enduit: [() => photo('Plaster001'), 2.5, 1],
    beton: [() => texture(512, (c, h, r) => { courses(c, h, r, { rows: 3, cols: 2, joint: '#8f8d87', gap: 3, colors: ['#bdbbb4', '#b6b4ad', '#c3c1ba'] }) }, 1.4), 6, 0.88],
    metal: [() => texture(256, (c, h) => { for (let x = 0; x < 256; x += 16) { c.fillStyle = '#d4d6d8'; c.fillRect(x, 0, 9, 256); c.fillStyle = '#b4b8bc'; c.fillRect(x + 9, 0, 7, 256); h.fillStyle = '#e0e0e0'; h.fillRect(x, 0, 9, 256); h.fillStyle = '#505050'; h.fillRect(x + 9, 0, 7, 256) } }, 2), 3, 0.55],
    tuile: [() => texture(512, (c, h, r) => courses(c, h, r, { rows: 14, cols: 18, joint: '#5c2e22', gap: 3, colors: ['#a4503a', '#95462f', '#b35c42', '#83402f'], slope: true }), 3), 4, 0.8],
    ardoise: [() => photo('RoofingTiles013A'), 2, 1],
    zinc: [() => texture(256, (c, h) => { c.fillStyle = '#8e969c'; c.fillRect(0, 0, 256, 256); for (let x = 0; x < 256; x += 42) { c.fillStyle = '#a9b0b5'; c.fillRect(x, 0, 4, 256); h.fillStyle = '#f0f0f0'; h.fillRect(x, 0, 4, 256) } }, 2), 3, 0.45],
    plat: [() => texture(256, flat('#6f6d68', 160), 2), 4, 0.98],
    asphalte: [() => photo('Asphalt031'), 2.5, 1],
    trottoir: [slabs, 3.6, 0.9], // béton photo (Concrete034) découpé en dalles de 60 cm : joints et teinte propre à chaque dalle
    enduit_vieux: [() => texture(1024, (c, h, r) => { flat('#e6e2d8', 90)(c, h, r); patina(c, r, 60, 0.28) }, 1.1), 3.2, 0.95],
    moellon: [() => texture(1024, (c, h, r) => { rubble(c, h, r) }, 3.4), 2.4, 0.93],
    // pavés usés : tailles, teintes et alignement irréguliers, joints sombres
    pave_lille: [() => texture(1024, (c, h, r) => { setts(c, h, r, '#3f3b35', ['#77736a', '#66635c', '#87817a', '#5b5852', '#726a5e', '#7d7a74'], 26, 30, 46) }, 3), 2.6, 0.84],
    bande_brique: [() => texture(1024, (c, h, r) => { setts(c, h, r, '#37302b', ['#6e463a', '#5f3d34', '#7a5043', '#56392f', '#68493d'], 30, 52, 78) }, 3), 2.6, 0.86],
    dalle_sombre: [() => texture(512, (c, h, r) => courses(c, h, r, { rows: 6, cols: 4, joint: '#3f3d3a', gap: 3, colors: ['#5a5753', '#524f4b', '#625e58'] }), 1.6), 2.4, 0.86],
    velo_rouge: [() => texture(256, flat('#8a4a42', 60), 1.2), 2, 0.92],
    pave_rouge: [() => texture(512, (c, h, r) => courses(c, h, r, { rows: 14, cols: 10, joint: '#8a7a72', gap: 3, colors: ['#a97a70', '#9d7066', '#b3857a', '#97716a'] }), 1.8), 2, 0.9],
    herbe: [() => texture(256, (c, h, r) => { c.fillStyle = '#6f8446'; c.fillRect(0, 0, 256, 256); for (let i = 0; i < 5000; i++) { c.fillStyle = ['#5f7539', '#7c9150', '#8a9a5c', '#667c40'][r() * 4 | 0]!; c.fillRect(r() * 256, r() * 256, 2, 4); h.fillStyle = '#c0c0c0'; h.fillRect(r() * 256, r() * 256, 2, 3) } }, 1), 2, 0.98],
    bordure: [() => texture(256, (c, h, r) => courses(c, h, r, { rows: 4, cols: 2, joint: '#6f6c66', gap: 3, colors: ['#c1beb5', '#b3b0a8', '#cac7bd'] }), 1.6), 2, 0.85],
    caniveau: [() => texture(256, flat('#6a6862', 90), 1.4), 2, 0.8],
    allee: [() => texture(256, flat('#9b8f7a', 190), 2.4), 3, 1],
    peinture: [() => texture(256, (c, _h, r) => { c.fillStyle = '#e6e4da'; c.fillRect(0, 0, 256, 256); for (let i = 0; i < 900; i++) { c.fillStyle = `rgba(70,70,70,${r() * 0.5})`; c.fillRect(r() * 256, r() * 256, 1 + r() * 6, 1 + r() * 3) } }, 0.4), 2, 0.7],
  } as const
  const near = new Map<string, THREE.Material>(), far = new Map<string, THREE.Material>()
  for (const [name, [make, metres, roughness]] of Object.entries(specs)) {
    await new Promise((done) => requestAnimationFrame(done)) // une texture par image : plus de blocage à l'ouverture
    const t = await make()
    for (const map of [t.map, t.normalMap, (t as { roughnessMap?: THREE.Texture }).roughnessMap]) map?.repeat.set(1 / metres, 1 / metres)
    const material = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughnessMap: (t as { roughnessMap?: THREE.Texture }).roughnessMap, roughness, metalness: name === 'zinc' || name === 'metal' ? 0.35 : 0, vertexColors: true, side: THREE.DoubleSide })
    if (name === 'pierre') { material.emissive.set('#ece3d0'); material.emissiveMap = t.map; material.emissiveIntensity = 0.22 * (1 - night.value); dayGlow.push(material) } // à l'ombre, seul le ciel bleu éclaire le mur : un reflet crème modulé par la texture garde les joints et neutralise la dominante
    near.set(name, material)
    // à moyenne distance, les fenêtres sont peintes dans la façade (une travée 2,4 m × 2,9 m)
    if (name === 'brique' || name === 'pierre' || name === 'enduit' || name === 'beton') { // moellon : lot 1, volume nu au loin
      const e = document.createElement('canvas')
      e.width = e.height = 256
      const c = e.getContext('2d')!
      const source = t.map.image as HTMLCanvasElement
      c.drawImage(source, 0, 0, source.width * Math.min(1, 2.4 / metres), source.height * Math.min(1, 2.9 / metres), 0, 0, 256, 256)
      c.fillStyle = '#efece4'
      c.fillRect(75, 60, 106, 128)
      c.fillStyle = '#2b3946'
      c.fillRect(82, 67, 92, 114)
      c.fillStyle = '#efece4'
      c.fillRect(126, 67, 5, 114)
      c.fillStyle = '#d9d3c4'
      c.fillRect(70, 188, 116, 9)
      const map = new THREE.CanvasTexture(e)
      map.wrapS = map.wrapT = THREE.RepeatWrapping
      map.colorSpace = THREE.SRGBColorSpace
      map.anisotropy = 8
      map.repeat.set(1 / 2.4, 1 / 2.9)
      far.set(name, new THREE.MeshStandardMaterial({ map, roughness: 0.9, vertexColors: true, side: THREE.DoubleSide }))
    } else far.set(name, material)
  }
  // ciel simple pour les reflets des vitres, sans soleil (pas d'éblouissement)
  const sky = new THREE.Scene()
  sky.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, vertexShader: 'varying float h; void main(){ h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }', fragmentShader: 'varying float h; void main(){ vec3 c = h > 0. ? mix(vec3(.75,.82,.88), vec3(.28,.46,.72), pow(h,.6)) : vec3(.16,.15,.13); gl_FragColor = vec4(c,1.); }' })))
  const pmrem = new THREE.PMREMGenerator(renderer)
  const environment = pmrem.fromScene(sky).texture
  pmrem.dispose()
  const glass = new THREE.MeshStandardMaterial({ color: '#7f98a8', roughness: 0.1, metalness: 0.2, envMap: environment, envMapIntensity: 1.1 })
  const trim = new THREE.MeshStandardMaterial({ roughness: 0.75 })
  // plaque d'égout
  const e = document.createElement('canvas')
  e.width = e.height = 128
  const c = e.getContext('2d')!
  c.fillStyle = '#3a3b3c'
  c.fillRect(0, 0, 128, 128)
  c.strokeStyle = '#6f7072'
  c.lineWidth = 5
  for (const r of [58, 42, 22]) { c.beginPath(); c.arc(64, 64, r, 0, 7); c.stroke() }
  for (let a = 0; a < 6.3; a += 0.52) { c.beginPath(); c.moveTo(64 + 22 * Math.cos(a), 64 + 22 * Math.sin(a)); c.lineTo(64 + 42 * Math.cos(a), 64 + 42 * Math.sin(a)); c.stroke() }
  const lid = new THREE.CanvasTexture(e)
  lid.colorSpace = THREE.SRGBColorSpace
  const manhole = new THREE.MeshStandardMaterial({ map: lid, roughness: 0.6, metalness: 0.5 })
  // relief plus marqué, textures nettes de biais, salissures ; le soleil et le ciel font le reste
  for (const material of new Set([...near.values(), ...far.values()]) as Set<THREE.MeshStandardMaterial>) {
    material.normalScale.setScalar(1.6)
    if (material.map) material.map.anisotropy = renderer.capabilities.getMaxAnisotropy()
    weather(material)
  }
  glass.envMap = null // les vitres reflètent le vrai ciel avec ses nuages
  glass.envMapIntensity = 1.6
  for (const set of [near, far]) (set.get('asphalte') as THREE.MeshStandardMaterial).color.multiply(new THREE.Color('#fff8f0')) // compense le bleu du ciel reflété
  for (const set of [near, far]) for (const name of ['trottoir', 'paves', 'pave_gres', 'pave_lille', 'pave_rouge', 'dalle_sombre', 'trottoir_enrobe']) (set.get(name) as THREE.MeshStandardMaterial | undefined)?.color.multiply(new THREE.Color('#fffaf2')) // le sol reflétait trop le ciel bleu
  for (const set of [near, far]) { const stone = set.get('pierre') as THREE.MeshStandardMaterial | undefined; if (stone) stone.normalScale.setScalar(0.9) } // pierre moins bruitée
  litWindows(glass)
  const paint = near.get('peinture') as THREE.MeshStandardMaterial
  paint.polygonOffset = true
  paint.polygonOffsetFactor = -2
  return { near, far, glass, trim, manhole, nature: createNature(), lights: createLights() }
}
export type Materials = Awaited<ReturnType<typeof createMaterials>>

// prépare les programmes graphiques avant leur première apparition, sans bloquer
export async function warmUp(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, materials: Materials, others: THREE.Material[]) {
  const group = new THREE.Group()
  const quad = new THREE.PlaneGeometry(1, 1)
  quad.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(12).fill(1), 3))
  for (const material of new Set([...materials.near.values(), ...materials.far.values(), ...others])) { const m = new THREE.Mesh(quad, material); m.receiveShadow = true; group.add(m) }
  for (const material of [materials.trim, materials.glass, materials.manhole]) {
    const m = new THREE.InstancedMesh(quad, material, 1)
    m.setColorAt(0, new THREE.Color())
    m.receiveShadow = true
    group.add(m)
  }
  const at = { x: 0, y: 0, z: 0 }
  group.add(materials.nature.build([0, 1, 2].map((kind) => ({ ...at, size: 1, kind, turn: 0 })), (['haie', 'banc'] as const).map((kind) => ({ ...at, angle: 0, kind })), [{ ...at, angle: 0, color: '#ffffff' }]))
  await renderer.compileAsync(group, camera, scene)
  group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose() })
  quad.dispose()
}

// lampadaires : mât, tête qui luit la nuit et flaque de lumière au sol (aucune vraie lampe : coût constant)
function createLights() {
  const pole = new THREE.CylinderGeometry(0.06, 0.09, 4.6, 6).translate(0, 2.3, 0)
  const arm = new THREE.BoxGeometry(0.07, 0.07, 0.8).translate(0, 4.55, 0.4)
  const head = new THREE.BoxGeometry(0.3, 0.13, 0.42).translate(0, 4.48, 0.85)
  const metal = new THREE.MeshStandardMaterial({ color: '#3c4247', roughness: 0.6, metalness: 0.4 })
  const lamp = new THREE.MeshStandardMaterial({ color: '#d8d4c4', roughness: 0.3 })
  glow(lamp, 'vice-lamp', 'vec3(3.4, 2.4, 1.2)')
  const e = document.createElement('canvas')
  e.width = e.height = 64
  const c = e.getContext('2d')!, g = c.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgba(255,196,120,0.75)')
  g.addColorStop(0.6, 'rgba(255,180,100,0.22)')
  g.addColorStop(1, 'rgba(255,170,90,0)')
  c.fillStyle = g
  c.fillRect(0, 0, 64, 64)
  const pool = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(e), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4 })
  const disc = new THREE.PlaneGeometry(11, 11).rotateX(-Math.PI / 2).translate(0, 0.22, 0.9)
  function build(lamps: Lamp[], dark: boolean) {
    const out: THREE.InstancedMesh[] = []
    if (!lamps.length) return out
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3()
    for (const [geometry, material] of [[pole, metal], [arm, metal], [head, lamp], ...(dark ? [[disc, pool] as const] : [])] as const) {
      const mesh = new THREE.InstancedMesh(geometry, material, lamps.length)
      lamps.forEach((l, i) => mesh.setMatrixAt(i, m.compose(v.set(l.x, l.y, l.z), q.setFromAxisAngle(up, l.angle), one)))
      mesh.computeBoundingSphere()
      mesh.userData = { shared: true, pool: material === pool, noAO: material === pool }
      if (material === pool) mesh.visible = false
      out.push(mesh)
    }
    return out
  }
  return { build }
}

// toutes les enseignes et plaques d'un secteur : une seule image et un seul appel de dessin
function signBoards(signs: Sign[]) {
  const list = signs.slice(0, 128)
  if (!list.length) return null
  const e = document.createElement('canvas')
  e.width = 2048
  e.height = Math.ceil(list.length / 4) * 64
  const c = e.getContext('2d')!
  const positions: number[] = [], uvs: number[] = []
  list.forEach((s, i) => {
    const u = (i % 4) * 512, v = Math.floor(i / 4) * 64
    const colour = s.kind === 'rue' ? '#1b3f7a' : s.kind === 'public' ? '#e8e4d8' : ['#203b57', '#6b2430', '#2e4b3b', '#2d2f33', '#7a4a1e'][s.text.length % 5]!
    c.fillStyle = colour
    c.fillRect(u, v, 512, 64)
    c.strokeStyle = '#d9d4c6'
    c.lineWidth = 3
    c.strokeRect(u + 4, v + 4, 504, 56)
    c.fillStyle = s.kind === 'public' ? '#22262b' : '#f4f1e8'
    c.font = '600 34px system-ui'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(s.text, u + 256, v + 34, 480)
    const w = s.width / 2, h = s.width / 16, cos = Math.cos(s.angle), sin = Math.sin(s.angle)
    // plaques de rue visibles des deux côtés
    for (const side of s.kind === 'rue' ? [1, -1] : [1]) {
      const corner = (a: number, b: number) => { positions.push(s.x + cos * a * w * side + sin * 0.05 * side, s.y + b * h, s.z - sin * a * w * side + cos * 0.05 * side); uvs.push((u + (a + 1) * 256) / 2048, 1 - (v + (1 - b) * 32) / e.height) }
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] as const) corner(a, b)
    }
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.computeVertexNormals()
  const map = new THREE.CanvasTexture(e)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 8
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.5 })
  glow(material, 'vice-sign', 'diffuseColor.rgb * 1.3')
  return new THREE.Mesh(geometry, material)
}

const unit = new THREE.BoxGeometry(1, 1, 1)
const disc = new THREE.CylinderGeometry(0.5, 0.5, 1, 16)
const STREET = ['asphalte', 'trottoir', 'paves', 'pave_gres', 'trottoir_enrobe', 'velo_rouge', 'pave_rouge', 'herbe', 'caniveau', 'allee', 'peinture', 'bande_brique', 'dalle_sombre', 'pave_lille']
function toGroup(mesh: Mesh, materials: Materials, level: 'near' | 'far') {
  const group = new THREE.Group()
  for (const [name, s] of mesh.surfaces) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(s.positions, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(s.uvs, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(s.colors, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    const base = materials[level].get(name)!
    const m = new THREE.Mesh(g, name === 'pave_lille' || name === 'bande_brique' ? shade(base) : base) // sol de la rue : même lumière d'ombre
    m.castShadow = level === 'near' && !STREET.includes(name)
    m.receiveShadow = true
    group.add(m)
  }
  // fenêtres, cadres, volets, cheminées… : une seule boîte instanciée par îlot
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), color = new THREE.Color()
  const big = (b: Mesh['boxes'][number]) => Math.max(b[3], b[4]) > 0.8 && b[5] > 0.1 || b[4] > 2
  for (const [list, material, shape, shadow] of [[mesh.boxes.filter(big), materials.trim, unit, true], [mesh.boxes.filter((b) => !big(b)), materials.trim, unit, false], [mesh.glass, materials.glass, unit, false], [mesh.discs, materials.manhole, disc, false]] as const) {
    if (!list.length) continue
    const instances = new THREE.InstancedMesh(shape, material, list.length)
    list.forEach(([x, y, z, w, h, d, angle, tone], i) => {
      matrix.compose(new THREE.Vector3(x, y, z), turn.setFromAxisAngle(up, angle), new THREE.Vector3(w, h, d))
      instances.setMatrixAt(i, matrix)
      instances.setColorAt(i, color.set(tone))
    })
    instances.computeBoundingSphere()
    instances.castShadow = shadow && level === 'near'
    instances.receiveShadow = true
    group.add(instances)
  }
  if (mesh.own) { // façades reconstruites : mêmes matières, lumière d'ombre neutre
    const local = (map: Map<string, THREE.Material>) => new Map([...map].map(([k, m]) => [k, shade(m)]))
    group.add(toGroup(mesh.own, { ...materials, near: local(materials.near), far: local(materials.far), trim: shade(materials.trim) } as Materials, level))
  }
  return group
}

const release = (group: THREE.Group) => {
  for (const child of group.children as THREE.Mesh[]) {
    if (child.userData.shared && !(child instanceof THREE.InstancedMesh)) continue
    if (child instanceof THREE.InstancedMesh) child.dispose() // la géométrie « boîte » est partagée
    else child.geometry.dispose()
  }
  group.removeFromParent()
}

export async function createDistrict(sector: Sector, ground: Ground, attributes: Attributes[], materials: Materials, decor: Decor, reserve?: { x: number; z: number; count: number }, osm: Osm = { points: [], lines: [] }, pause: () => Promise<unknown> = async () => {}, site: { hidden: Set<number>; obstacles: Obstacle[] } = { hidden: new Set(), obstacles: [] }) {
  const root = new THREE.Group()
  const prints = sector.buildings.map((b) => footprint(b.ring))
  const water = ground.water.map((rings) => rings[0]!).map((r) => Array.from({ length: r.length / 2 }, (_, i) => ({ x: r[i * 2]! / 10, y: r[i * 2 + 1]! / 10 })))
  const context: Context = {
    sector, attributes, prints, neighbours: occupancy(prints),
    // « portuaire » : de l'eau à moins de 80 m
    nearWater: (x, y) => water.some((w) => [0, 1, 2, 3, 4, 5, 6, 7].some((k) => inside(w, x + 80 * Math.cos(k * Math.PI / 4), y + 80 * Math.sin(k * Math.PI / 4)))),
    streets: sector.roads.filter((r) => r.kind !== 'Sentier' && r.kind !== 'Escalier').flatMap((r) => Array.from({ length: r.pts.length / 3 - 1 }, (_, i) => [r.pts[i * 3]! / 10, r.pts[i * 3 + 2]! / 10, r.pts[i * 3 + 3]! / 10, r.pts[i * 3 + 5]! / 10])),
  }
  const net = streetNetwork(sector, context)
  type Slice = [Road, number, number]
  type Chunk = { x: number; z: number; ids: number[]; slices: Slice[]; far: THREE.Group | null; near: THREE.Group | null; obstacles: Obstacle[]; doors: Door[] }
  await pause() // préparation étalée sur plusieurs images : pas d'à-coup en roulant
  const crossingsRead = realCrossings(net, osm)
  const city = urbanise(sector, net, prints, osm)
  await pause()
  const items = furnish(sector, net, decor)
  await pause()
  items.trees.push(...city.trees)
  if (manualOn(sector.id)) {
    // rien d'automatique sur la chaussée du rond-point (voitures garées, poteaux, panneaux)
    const free = (x: number, z: number) => !inZone(sector.id, x, z)
    const added = details(sector)
    items.cars = items.cars.filter((c) => free(c.x, c.z))
    items.trees = items.trees.filter((c) => free(c.x, c.z))
    items.props = items.props.filter((c) => free(c.x, c.z))
    city.boxes.splice(0, city.boxes.length, ...city.boxes.filter((b) => free(b[0], b[2])))
    city.obstacles.splice(0, city.obstacles.length, ...city.obstacles.filter((o) => free(o[0], o[1])))
    items.cars.push(...added.cars)
    items.props.push(...added.hedges)
    items.trees.push(...added.trees)
    city.lamps.splice(0, city.lamps.length, ...city.lamps.filter((l) => free(l.x, l.z)), ...added.lamps)
    city.obstacles.push(...added.obstacles)
    const shape = emptyMesh()
    gambetta(shape, sector, ROAD)
    root.add(toGroup(shape, materials, 'near'))
  }
  // places laissées aux voitures conduisibles : retirées du décor fixe
  const reserved: typeof items.cars = []
  if (reserve) for (const car of [...items.cars].sort((a, b) => Math.hypot(a.x - reserve.x, a.z - reserve.z) - Math.hypot(b.x - reserve.x, b.z - reserve.z))) {
    if (reserved.length < reserve.count && reserved.every((other) => Math.hypot(other.x - car.x, other.z - car.z) > 11)) reserved.push(car)
  }
  // et de la place pour sortir : pas de voiture fixe devant, derrière ni à côté
  items.cars = items.cars.filter((car) => reserved.every((other) => Math.hypot(other.x - car.x, other.z - car.z) > 7.5))
  // contours d'eau IGN : les anneaux intérieurs sont des îles
  const lakes = ground.water.map((rings) => rings.map((r) => footprint(r).points))
  const ground3 = world(sector, context, net, [...solids(items), ...city.obstacles, ...site.obstacles, ...lot1Obstacles(sector.id)], (x, z) => lakes.some((rings) => rings.reduce((wet, ring) => inside(ring, x, z) ? !wet : wet, false)))
  const chunks = new Map<string, Chunk>()
  const chunkAt = (x: number, z: number) => {
    const i = Math.floor(x / CHUNK), j = Math.floor(z / CHUNK)
    let c = chunks.get(`${i},${j}`)
    if (!c) chunks.set(`${i},${j}`, c = { x: (i + 0.5) * CHUNK, z: (j + 0.5) * CHUNK, ids: [], slices: [], far: null, near: null, obstacles: [], doors: [] })
    return c
  }
  // les bâtiments remplacés par un monument ne sont pas redessinés (leurs collisions restent)
  prints.forEach((p, id) => site.hidden.has(id) || chunkAt((p.box[0] + p.box[2]) / 2, (p.box[1] + p.box[3]) / 2).ids.push(id))
  // rues coupées en tranches de 20 m au plus
  for (const road of net.roads) for (let from = 0; from < road.length - 0.1; from += 20) {
    const to = Math.min(road.length, from + 20), middle = frame(road, (from + to) / 2)
    chunkAt(middle.x, middle.z).slices.push([road, from, to])
  }
  for (const q of [...items.trees, ...items.cars, ...city.lamps]) chunkAt(q.x, q.z)
  for (const b of city.boxes) chunkAt(b[0], b[2])
  await pause()
  // lot 1 de la rue de Lille : pas de panneau automatique plaqué sur les façades reconstruites
  const rebuilt = LOT1.filter((i) => lot1On(sector.id, i)).map((i) => footprint(sector.buildings[i]!.ring).points)
  const boards = signBoards(city.signs.filter((s) => s.kind === 'rue' || !rebuilt.some((r) => r.some((q, i) => { const n = r[(i + 1) % r.length]!, dx = n.x - q.x, dz = n.y - q.y, t = Math.max(0, Math.min(1, ((s.x - q.x) * dx + (s.z - q.y) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(s.x - q.x - dx * t, s.z - q.y - dz * t) < 0.6 }))))
  if (boards) root.add(boards)
  const shopSigns = lot1Signs({ sector }, materials.glass.envMap)
  if (shopSigns) root.add(shopSigns)
  type Job = { chunk: Chunk; level: 'near' | 'far'; mesh: Mesh; obstacles: Obstacle[]; next: number }
  let job: Job | null = null
  // travaille environ 4 ms puis rend la main ; vrai quand l'îlot est prêt à être envoyé à la carte graphique
  const work = (j: Job) => {
    const start = performance.now(), { chunk, level, mesh } = j, total = chunk.ids.length + chunk.slices.length
    while (j.next < total && performance.now() - start < 4) {
      if (j.next < chunk.ids.length) (level === 'near' ? detailed : simple)(mesh, context, chunk.ids[j.next]!)
      else { const [road, from, to] = chunk.slices[j.next - chunk.ids.length]!; street(mesh, j.obstacles, net, road, from, to, level === 'near') }
      j.next++
    }
    return j.next >= total
  }
  const built: number[] = []
  return {
    root, built, world: ground3, items, net, reserved, drivable: drivable(net, decor.parkings),
    changed: 0,
    counts: { ...city.counts, 'passages piétons relevés': crossingsRead }, lamps: city.lamps,
    get stats() { return { chunks: chunks.size, near: [...chunks.values()].filter((c) => c.near).length } },
    // un seul îlot en cours à la fois, le plus proche d'abord ; en vol rapide, pas de détail fin
    update(camera: THREE.Vector3, speed: number, close = HD_NEAR) {
      let todo: [Chunk, 'near' | 'far'] | null = null, best = Infinity
      for (const c of chunks.values()) {
        const d = Math.hypot(Math.max(0, Math.abs(camera.x - c.x) - CHUNK / 2), Math.max(0, camera.y - 40), Math.max(0, Math.abs(camera.z - c.z) - CHUNK / 2))
        const wanted = d < close && speed < 60 ? 'near' : 'far'
        if (!c[wanted] && !(wanted === 'far' && c.near) && d < best) { best = d; todo = [c, wanted] }
        if (c.near && d > close + 60) { release(c.near); c.near = null }
        if (c.near) c.near.visible = true
        if (c.far) c.far.visible = !c.near
      }
      if (!job && todo) job = { chunk: todo[0], level: todo[1], mesh: emptyMesh(), obstacles: [], next: 0 }
      if (!job) return
      const start = performance.now()
      if (work(job)) {
        const { chunk, level } = job
        const here = (q: { x: number; z: number }) => Math.floor(q.x / CHUNK) === Math.floor(chunk.x / CHUNK) && Math.floor(q.z / CHUNK) === Math.floor(chunk.z / CHUNK)
        // mobilier, murets et clôtures réels : de près seulement
        if (level === 'near') for (const b of city.boxes) if (here({ x: b[0], z: b[2] })) job.mesh.boxes.push(b)
        const group = toGroup(job.mesh, materials, level)
        // arbres et voitures à tous les niveaux ; haies et petit mobilier de près seulement
        const extra = materials.nature.build(items.trees.filter(here), level === 'near' ? items.props.filter(here) : [], items.cars.filter(here), level === 'near')
        for (const child of [...extra.children]) { if (level !== 'near') child.castShadow = false; child.userData.shared = true; group.add(child) }
        for (const mesh of materials.lights.build(city.lamps.filter(here), level === 'near')) group.add(mesh)
        root.add(group)
        chunk[level] = group
        if (level === 'near') { if (!chunk.obstacles.length) job.obstacles.forEach(ground3.add); chunk.obstacles = job.obstacles; chunk.doors = job.mesh.doors ?? []; if (chunk.far) chunk.far.visible = false }
        job = null
        this.changed++
      }
      built.push(performance.now() - start)
    },
    // obstacles du mobilier proche, pour les futures collisions
    obstacles: () => [...chunks.values()].filter((c) => c.near).flatMap((c) => c.obstacles),
    // portes d'entrée des îlots détaillés (les passants y rentrent)
    doors: () => [...chunks.values()].filter((c) => c.near).flatMap((c) => c.doors),
    // vrai quand tous les îlots ont au moins leur volume : on peut alors cacher les anciennes boîtes
    ready: () => [...chunks.values()].every((c) => c.far || c.near),
    // définitif : l'image et la géométrie des enseignes
    free() {
      shopSigns?.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); o.material.map?.dispose(); o.material.dispose() } })
      if (!boards) return
      boards.geometry.dispose()
      boards.material.map?.dispose()
      boards.material.dispose()
    },
    dispose() {
      // les maillages sont libérés ; le plan du quartier reste prêt pour un retour
      for (const c of chunks.values()) { if (c.near) release(c.near); if (c.far) release(c.far); c.near = c.far = null }
      job = null
      root.removeFromParent()
    },
  }
}
