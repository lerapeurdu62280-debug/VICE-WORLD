// Générateur des bâtiments détaillés (sans rendu, testable avec node). L'emprise et la hauteur IGN ne changent jamais.
// Les matériaux et le toit suivent les attributs IGN ; les couleurs et le décor sont une interprétation.
import * as THREE from 'three'
import { heightAt, type Sector } from './data.ts'
import { lilleFacade } from './lille.ts'
import { lot1, lot1On, pignon518 } from './lille-lot1.ts'

export type Attributes = { usage: string; nature: string; murs: string | null; toit: string | null; etages: number | null; logements: number | null; annee: number | null; leger: boolean; faitage: number | null } | null
export type Family = 'boulonnaise' | 'brique' | 'ancien' | 'contemporain' | 'commerce' | 'industriel' | 'portuaire' | 'public' | 'annexe'
export type WallMaterial = 'brique' | 'pierre' | 'enduit' | 'beton' | 'metal'
export type RoofMaterial = 'tuile' | 'ardoise' | 'zinc' | 'plat'
export type Surface = { positions: number[]; uvs: number[]; colors: number[] }
// boîte orientée : centre, taille (largeur le long du mur, hauteur, épaisseur), angle, couleur
export type Box = [x: number, y: number, z: number, w: number, h: number, d: number, angle: number, color: string]
export type Door = { x: number; z: number; nx: number; nz: number; tx: number; tz: number; angle: number; y: number; h: number; color: string } // porte d'entrée : centre au nu du mur, normale vers la rue, tangente, hauteur
export type Mesh = { surfaces: Map<string, Surface>; boxes: Box[]; glass: Box[]; discs: Box[]; doors?: Door[]; own?: Mesh } // own : matières à lumière d'ombre neutre (rue de la photo 22)
type P = { x: number; y: number }

export const emptyMesh = (): Mesh => ({ surfaces: new Map(), boxes: [], glass: [], discs: [], doors: [] })

// hasard reproductible : le même bâtiment a toujours la même allure
export const seeded = (a: number, b: number) => {
  let s = Math.imul(a ^ 0x5bd1e995, 2654435761) ^ Math.imul(b + 0x1b873593, 1597334677)
  return () => { s = Math.imul(s ^ (s >>> 15), 2246822519) ^ (s >>> 13); return ((s >>> 0) % 100000) / 100000 }
}
const pick = <T>(random: () => number, list: readonly T[]) => list[Math.floor(random() * list.length)]!

export function area(points: P[]) {
  return points.reduce((sum, a, i) => { const b = points[(i + 1) % points.length]!; return sum + a.x * b.y - b.x * a.y }, 0) / 2
}

export function family(a: Attributes, height: number, surface: number, nearWater: boolean, random: () => number): Family {
  const nature = a?.nature ?? '', usage = a?.usage ?? ''
  if (/Eglise|Chapelle|Monument|Tour|Château|Fort|Arc/.test(nature) || usage === 'Religieux' || usage === 'Sportif') return 'public'
  if (/Industriel|Silo|Serre/.test(nature) || usage === 'Industriel' || usage === 'Agricole') return nearWater ? 'portuaire' : 'industriel'
  if (usage === 'Annexe' || a?.leger || height < 3.2 || surface < 22) return 'annexe'
  if (usage === 'Commercial et services') return surface > 700 && height < 9 ? (nearWater ? 'portuaire' : 'industriel') : 'commerce'
  if ((a?.logements ?? 0) >= 8 && ((a?.annee ?? 0) >= 1950 || /^3|^0?3/.test(a?.murs ?? ''))) return 'contemporain'
  if (height >= 17) return 'contemporain'
  if (height >= 10.5) return 'ancien'
  if (a?.murs?.includes('4')) return 'brique'
  return random() < 0.5 ? 'boulonnaise' : 'brique'
}

// codes des fichiers fonciers : murs 1 pierre, 2 meulière, 3 béton, 4 brique, 5 aggloméré ; toit 1 tuile, 2 ardoise, 3 zinc, 4 béton
export function materials(f: Family, a: Attributes, random: () => number): { wall: WallMaterial; roof: RoofMaterial } {
  const walls = (a?.murs ?? '').replace(/0/g, ''), roofs = (a?.toit ?? '').replace(/0/g, '')
  const wall: WallMaterial = f === 'industriel' || f === 'portuaire' ? 'metal'
    : walls.includes('4') || f === 'brique' ? 'brique'
    : walls.startsWith('3') || walls.startsWith('5') || f === 'contemporain' ? (random() < 0.5 ? 'beton' : 'enduit')
    : walls.startsWith('1') || walls.startsWith('2') || f === 'public' ? (f === 'public' || random() < 0.45 ? 'pierre' : 'enduit')
    // matière inconnue (35 % des bâtiments) : le centre ancien est en pierre claire, les commerces en enduit, le reste mêle brique et enduit
    : f === 'ancien' ? pick(random, ['pierre', 'pierre', 'enduit'] as const)
    : f === 'commerce' ? pick(random, ['pierre', 'enduit', 'enduit'] as const)
    : pick(random, ['brique', 'enduit', 'brique', 'enduit'] as const)
  const flat = f === 'contemporain' || ((f === 'commerce' || f === 'industriel' || f === 'portuaire') && (a?.faitage ?? 0) < 1.2)
  const roof: RoofMaterial = flat || roofs.startsWith('4') ? 'plat'
    : roofs.startsWith('2') ? 'ardoise' : roofs.startsWith('1') ? 'tuile' : roofs.startsWith('3') ? 'zinc'
    : f === 'industriel' || f === 'portuaire' || f === 'annexe' ? 'zinc' : f === 'ancien' || f === 'commerce' ? 'ardoise' : random() < 0.55 ? 'tuile' : 'ardoise'
  return { wall, roof }
}

const TINTS: Record<WallMaterial, readonly string[]> = {
  brique: ['#ffffff', '#e8d4cc', '#d9b8a8', '#f4e2d2', '#c9a597'],
  pierre: ['#fff6e0', '#f4e9cf', '#ece0c6', '#f7efdc'], // calcaire crème des immeubles de Boulogne
  enduit: ['#f3efe6', '#e8ddc6', '#d8d6cf', '#e9d3bd', '#cfd8da', '#f1e3b8', '#dfc4b4'],
  beton: ['#ffffff', '#e6e2d8', '#d5dade', '#eee7da'],
  metal: ['#c9ccd0', '#9fb0bd', '#b9b4a4', '#a7bcae'],
}
const SHUTTERS = ['#f4f2ec', '#3f5f6f', '#6d2f2b', '#35523f', '#8a8f94', '#2f4a73']
const DOORS = ['#4a2f22', '#26425c', '#5e2420', '#2f4936', '#d9d5cb', '#33353a']

export function surfaceOf(mesh: Mesh, name: string) {
  let s = mesh.surfaces.get(name)
  if (!s) mesh.surfaces.set(name, s = { positions: [], uvs: [], colors: [] })
  return s
}
const color = new THREE.Color()
function vertex(s: Surface, x: number, y: number, z: number, u: number, v: number, tint: string, shade = 1) {
  s.positions.push(x, y, z)
  s.uvs.push(u, v)
  color.set(tint).multiplyScalar(shade)
  s.colors.push(color.r, color.g, color.b)
}

export function inside(points: P[], x: number, y: number) {
  let hit = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!, b = points[j]!
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) hit = !hit
  }
  return hit
}

export type Footprint = { points: P[]; box: [number, number, number, number] }
export function footprint(ring: number[]): Footprint {
  const points = Array.from({ length: ring.length / 2 }, (_, i) => ({ x: ring[i * 2]! / 10, y: ring[i * 2 + 1]! / 10 }))
  if (area(points) < 0) points.reverse() // toujours le même sens : la normale extérieure d'une arête est (dy, -dx)
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y)
  return { points, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
}

// Index des emprises : savoir si un point est chez un voisin (mur mitoyen : ni fenêtre ni balcon).
export function occupancy(prints: Footprint[]) {
  const cells = new Map<string, number[]>()
  prints.forEach((p, id) => {
    for (let i = Math.floor(p.box[0] / 25); i <= Math.floor(p.box[2] / 25); i++) for (let j = Math.floor(p.box[1] / 25); j <= Math.floor(p.box[3] / 25); j++) {
      const key = `${i},${j}`
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key)!.push(id)
    }
  })
  return (x: number, y: number, self: number) => (cells.get(`${Math.floor(x / 25)},${Math.floor(y / 25)}`) ?? []).filter((id) => id !== self && inside(prints[id]!.points, x, y))
}

export type Context = {
  sector: Sector; attributes: Attributes[]; prints: Footprint[]
  neighbours: ReturnType<typeof occupancy>
  nearWater: (x: number, y: number) => boolean
  streets: number[][] // segments de rue [ax, az, bx, bz] en mètres
}

export function plan(context: Context, index: number) {
  const { sector } = context, building = sector.buildings[index]!, a = context.attributes[index] ?? null
  const { points } = context.prints[index]!
  const random = seeded(building.ring[0]!, building.ring[1]!)
  const ground = building.base ?? Math.min(...points.map((p) => heightAt(sector, p.x, p.y)))
  const height = building.h ?? 6, surface = Math.abs(area(points))
  const f = family(a, height, surface, context.nearWater(points[0]!.x, points[0]!.y), random)
  const m = materials(f, a, random)
  // faîtage : hauteur IGN quand elle existe
  const rise = m.roof === 'plat' ? 0 : Math.min(6, a?.faitage ?? (f === 'annexe' ? 0.8 : 2.2))
  // axe du faîtage : direction du plus long côté, au milieu de la largeur
  let ux = 1, uy = 0, longest = 0
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!, d = Math.hypot(q.x - p.x, q.y - p.y)
    if (d > longest) { longest = d; ux = (q.x - p.x) / d; uy = (q.y - p.y) / d }
  })
  const across = points.map((p) => -uy * p.x + ux * p.y)
  const middle = (Math.min(...across) + Math.max(...across)) / 2, half = Math.max(0.5, (Math.max(...across) - Math.min(...across)) / 2)
  const side = (p: P) => -uy * p.x + ux * p.y - middle
  const eave = ground + height
  const top = (p: P) => eave + rise * Math.max(0, 1 - Math.abs(side(p)) / half)
  const tint = pick(random, TINTS[m.wall]), seen = lilleFacade(sector.id, index) // matière relevée sur photo
  const dressed = seen && (f === 'brique' || f === 'boulonnaise') ? 'ancien' : f // ni chaînages ni bandeaux rouges inventés
  return { building, a, points, random, ground, height, eave, rise, ux, uy, middle, half, side, top, ...m, tint, ...seen, f: dressed as Family, seen: Boolean(seen) }
}
type Plan = ReturnType<typeof plan>

function walls(mesh: Mesh, p: Plan, sector: Sector) {
  const s = surfaceOf(mesh, p.wall)
  const bottom = Math.min(p.ground, ...p.points.map((q) => heightAt(sector, q.x, q.y))) - 1 // jamais flottant sur une pente
  let travelled = 0
  p.points.forEach((from, i) => {
    const to = p.points[(i + 1) % p.points.length]!
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    // un mur pignon est coupé au faîtage pour suivre la pente du toit
    const a = p.side(from), b = p.side(to)
    const cuts = p.rise && a * b < 0 ? [0, a / (a - b), 1] : [0, 1]
    for (let k = 1; k < cuts.length; k++) {
      const at = (t: number) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t })
      const q = at(cuts[k - 1]!), r = at(cuts[k]!)
      const u0 = travelled + length * cuts[k - 1]!, u1 = travelled + length * cuts[k]!
      const quad: Array<[P, number, number, number]> = [[q, bottom, u0, 0.7], [r, bottom, u1, 0.7], [r, p.top(r), u1, 1], [q, bottom, u0, 0.7], [r, p.top(r), u1, 1], [q, p.top(q), u0, 1]]
      for (const [c, y, u, shade] of quad) vertex(s, c.x, y, c.y, u, y - p.ground, p.tint, shade) // pied du mur plus sombre
    }
    travelled += length
  })
}

function roof(mesh: Mesh, p: Plan) {
  const s = surfaceOf(mesh, p.roof)
  const tint = pick(p.random, p.roof === 'tuile' ? ['#ffffff', '#c9a290', '#e0b9a0', '#a8887c'] : ['#ffffff', '#d8dbe0', '#c4c0bb'])
  const halves = p.rise ? [1, -1] : [0]
  for (const half of halves) {
    // moitié du contour d'un côté du faîtage : un pan plan, exactement sur l'emprise
    let outline = p.points
    if (half) {
      const out: P[] = []
      outline.forEach((a, i) => {
        const b = outline[(i + 1) % outline.length]!, da = p.side(a) * half, db = p.side(b) * half
        if (da >= 0) out.push(a)
        if ((da >= 0) !== (db >= 0)) out.push({ x: a.x + (b.x - a.x) * da / (da - db), y: a.y + (b.y - a.y) * da / (da - db) })
      })
      outline = out
    }
    if (outline.length < 3) continue
    const faces = THREE.ShapeUtils.triangulateShape(outline.map((q) => new THREE.Vector2(q.x, q.y)), [])
    for (const face of faces) for (const i of [face[0]!, face[2]!, face[1]!]) {
      const q = outline[i]!
      vertex(s, q.x, p.top(q), q.y, q.x * p.ux + q.y * p.uy, p.side(q) * 1.2, tint)
    }
  }
}

// Bâtiment à moyenne distance : volume, vrai toit, matériaux (les fenêtres viennent de la texture de façade).
export function simple(mesh: Mesh, context: Context, index: number) {
  if (lot1On(context.sector.id, index)) return lot1(mesh, context, index, false)
  pignon518(mesh, context, index, false)
  const p = plan(context, index)
  walls(mesh, p, context.sector)
  roof(mesh, p)
}

export function detailed(mesh: Mesh, context: Context, index: number) {
  if (lot1On(context.sector.id, index)) return lot1(mesh, context, index, true)
  pignon518(mesh, context, index, true)
  const p = plan(context, index), { sector } = context, { random } = p
  walls(mesh, p, sector)
  roof(mesh, p)
  const { points, f } = p
  const house = f === 'boulonnaise' || f === 'brique'
  const industrial = f === 'industriel' || f === 'portuaire'
  const trim = f === 'contemporain' ? '#c8ccce' : p.wall === 'brique' ? pick(random, ['#e9e2d0', '#d8d0bc', '#f2efe8']) : '#f1ede2'
  const frame = f === 'contemporain' || industrial ? '#4a4f55' : '#f4f3ee'
  const shutters = (f === 'boulonnaise' && random() < 0.75) || (f === 'brique' && random() < 0.3) ? pick(random, SHUTTERS) : null
  const balconies = !p.seen && ((f === 'contemporain' && random() < 0.7) || (f === 'ancien' && random() < 0.35))
  const door = pick(random, DOORS), gutter = pick(random, ['#6d7377', '#8b8f8e', '#4f4a45'])
  const floors = Math.max(1, p.a?.etages || Math.round(p.height / 2.9)), storey = p.height / floors

  const edges = points.map((from, i) => {
    const to = points[(i + 1) % points.length]!, length = Math.hypot(to.x - from.x, to.y - from.y)
    const dx = (to.x - from.x) / (length || 1), dz = (to.y - from.y) / (length || 1)
    const nx = dz, nz = -dx // vers l'extérieur
    const at = (u: number, out: number) => ({ x: from.x + dx * u + nx * out, z: from.y + dz * u + nz * out })
    // libre à la hauteur y : un voisin plus bas ne bouche pas les étages au-dessus de lui
    const higher = (id: number, y: number) => (sector.buildings[id]!.base ?? p.ground) + (sector.buildings[id]!.h ?? 6) > y
    const free = (u: number, out = 0.5, y = p.ground + 1.5) => {
      const q = at(u, out), r = at(u, -0.15)
      return !inside(points, q.x, q.z) && !context.neighbours(q.x, q.z, index).some((id) => higher(id, y))
        && !context.neighbours(r.x, r.z, index).some((id) => id < index && higher(id, y)) // emprises superposées : un seul décore
    }
    const middle = at(length / 2, 0)
    const street = context.streets.reduce((best, [ax, az, bx, bz]) => {
      const vx = bx! - ax!, vz = bz! - az!, t = Math.max(0, Math.min(1, ((middle.x - ax!) * vx + (middle.z - az!) * vz) / (vx * vx + vz * vz || 1)))
      const px = ax! + vx * t - middle.x, pz = az! + vz * t - middle.z
      return px * nx + pz * nz > 0 ? Math.min(best, Math.hypot(px, pz)) : best
    }, Infinity)
    return { from, length, at, free, nx, nz, dx, dz, angle: Math.atan2(-dz, dx), street: length > 2 && free(length / 2) ? street : Infinity, open: (y: number) => [0.2, 0.5, 0.8].some((t) => free(length * t, 0.5, y)) }
  })
  const front = edges.reduce((best, e, i) => e.street < edges[best]!.street ? i : best, 0)

  edges.forEach((e, edge) => {
    const { length, at, free, angle, nx, nz, dx, dz } = e
    const add = (list: Box[], u: number, y: number, out: number, w: number, h: number, d: number, tone: string) => { const q = at(u, out); list.push([q.x, y, q.z, w, h, d, angle, tone]) }
    if (length <= 0.6 || !e.open(p.eave - 0.3)) return
    // corniche et gouttière sous l'égout du toit, soubassement en pierre au pied
    if (f !== 'annexe' && !industrial) add(mesh.boxes, length / 2, p.eave - 0.22, 0.08, length, 0.22, 0.16, trim)
    if (p.rise) add(mesh.boxes, length / 2, p.eave - 0.02, 0.19, length, 0.12, 0.14, gutter)
    else add(mesh.boxes, length / 2, p.eave + 0.2, -0.06, length, 0.45, 0.22, f === 'contemporain' ? '#b9bcbc' : '#8d8a84')
    const soil = (u: number) => { const q = at(u, 0.3); return heightAt(sector, q.x, q.z) }
    if (house || f === 'ancien' || f === 'public') add(mesh.boxes, length / 2, Math.max(p.ground, soil(length / 2)) + 0.25, 0.04, length, 0.6, 0.08, p.wall === 'brique' ? '#6e655c' : '#a49d8f')
    if (!p.rise && length > 5 && floors > 1) { const u = length - 0.12, y0 = Math.max(p.ground, soil(u)); add(mesh.boxes, u, (y0 + p.eave) / 2, 0.09, 0.09, p.eave - y0, 0.09, gutter) } // descente d'eau pluviale
    if (p.rise && length > 3) { const u = 0.12; add(mesh.boxes, u, (Math.max(p.ground, soil(u)) + p.eave) / 2, 0.09, 0.09, p.eave - Math.max(p.ground, soil(u)), 0.09, gutter) }
    if (f === 'public') {
      // édifices publics et religieux : hautes baies sobres, aucun décor inventé
      for (let u = 2.5; u < length - 1.5; u += 4) if (free(u) && p.height > 5) {
        const h = Math.min(4.5, p.height * 0.5), y = Math.max(p.ground, soil(u)) + 1.6 + h / 2
        add(mesh.glass, u, y, 0.03, 1.1, h, 0.04, '#ffffff')
        add(mesh.boxes, u, y + h / 2 + 0.1, 0.07, 1.4, 0.2, 0.14, trim)
        add(mesh.boxes, u, y - h / 2 - 0.08, 0.1, 1.4, 0.16, 0.2, trim)
      }
      return
    }
    if (industrial || f === 'annexe') {
      if (edge === front && length > 3.5) {
        const w = Math.min(industrial ? 4 : 2.6, length - 1), h = Math.min(industrial ? 4 : 2.2, p.height - 0.4), y = Math.max(p.ground, soil(length / 2)) + h / 2
        add(mesh.boxes, length / 2, y, 0.04, w, h, 0.08, pick(random, ['#5d6b73', '#8a3c30', '#cfcdc6']))
        for (let k = 1; k < 5; k++) add(mesh.boxes, length / 2, y - h / 2 + h * k / 5, 0.09, w, 0.04, 0.02, '#3d4144')
      }
      if (industrial) for (let u = 2; u < length - 2; u += 3.2) if (p.height > 4.5) add(mesh.glass, u, p.eave - 1.3, 0.03, 2.2, 0.8, 0.04, '#ffffff')
      return
    }
    const bays = Math.floor((length - 0.5) / (f === 'contemporain' ? 2.9 : 2.2))
    if (bays < 1) return
    const spacing = length / bays
    const shop = f === 'commerce' && e.street < 25
    const doorBay = edge === front ? Math.floor(random() * bays) : -1
    const taken = new Map<number, number>() // haut de la porte ou vitrine de chaque travée
    for (let floor = 0; floor < floors; floor++) for (let bay = 0; bay < bays; bay++) {
      const u = spacing * (bay + 0.5)
      if (!free(u, 0.4, p.ground + floor * storey + 1.2)) continue
      const base = soil(u), level = p.ground + floor * storey // le rez-de-chaussée part du trottoir, même en pente
      if (floor === 0 && bay === doorBay) {
        const h = Math.min(2.25, p.eave - base - 0.3)
        if (h < 1.8) continue
        taken.set(bay, base + h + 0.18)
        add(mesh.boxes, u, base + h / 2, 0.03, 1.0, h, 0.06, door)
        mesh.doors?.push({ ...at(u, 0), nx, nz, tx: dx, tz: dz, angle, y: base, h, color: door })
        add(mesh.boxes, u, base + h + 0.09, 0.12, 1.4, 0.18, 0.24, trim)
        for (const s of [-0.6, 0.6]) add(mesh.boxes, u + s, base + h / 2, 0.09, 0.16, h, 0.18, trim)
        add(mesh.boxes, u, base + 0.07, 0.2, 1.4, 0.3, 0.4, '#8f8a80') // seuil : rattrape la pente
        add(mesh.boxes, u + 0.33, base + 1.05, 0.08, 0.07, 0.07, 0.04, '#c9a84a')
        if (h > 2) add(mesh.glass, u, base + h - 0.3, 0.07, 0.7, 0.3, 0.03, '#ffffff')
        continue
      }
      if (floor === 0 && shop) {
        const w = spacing - 0.35, h = Math.min(2.4, p.eave - base - 0.8)
        if (h < 1.6) continue
        taken.set(bay, base + h + 0.75)
        add(mesh.glass, u, base + 0.35 + h / 2, 0.03, w, h, 0.04, '#ffffff')
        add(mesh.boxes, u, base + 0.18, 0.07, w + 0.1, 0.36, 0.12, '#3a3d42')
        for (const s of [-w / 2, 0, w / 2]) add(mesh.boxes, u + s, base + 0.35 + h / 2, 0.08, 0.07, h, 0.08, '#2f3338')
        add(mesh.boxes, u, base + h + 0.55, 0.1, spacing, 0.38, 0.18, pick(seeded(index, 7), ['#203b57', '#6b2430', '#2e4b3b', '#d8d3c6']))
        continue
      }
      const w = Math.min(f === 'contemporain' ? 1.6 : f === 'ancien' ? 1.15 : 1.05, spacing - (shutters ? 1.15 : 0.55))
      const h = Math.min(f === 'ancien' ? 1.85 : 1.45, storey - 1.05)
      if (w < 0.5 || h < 0.7) continue
      const y = level + 0.9 + h / 2
      if (y - h / 2 < Math.max(base + 0.25, (taken.get(bay) ?? -Infinity) + 0.1) || y + h / 2 > p.eave - 0.25) continue // enterrée par la pente ou plus haute que le mur
      add(mesh.glass, u, y, 0.025, w, h, 0.03, '#ffffff')
      // tableau de baie : jambages, linteau et appui de 16 cm de profondeur, la vitre reste au fond
      for (const s of [-w / 2 - 0.06, w / 2 + 0.06]) add(mesh.boxes, u + s, y, 0.08, 0.12, h + 0.2, 0.16, frame)
      add(mesh.boxes, u, y + h / 2 + 0.05, 0.08, w, 0.1, 0.16, frame)
      add(mesh.boxes, u, y, 0.055, 0.05, h, 0.04, frame)
      add(mesh.boxes, u, y + h * 0.2, 0.055, w, 0.04, 0.04, frame)
      add(mesh.boxes, u, y - h / 2 - 0.07, 0.14, w + 0.34, 0.1, 0.28, trim)
      if (f !== 'contemporain') add(mesh.boxes, u, y + h / 2 + 0.17, 0.06, w + 0.24, 0.17, 0.12, p.wall === 'brique' && random() < 0.5 ? '#8c4a38' : trim)
      if (house) add(mesh.boxes, u, y + h / 2 + 0.2, 0.09, 0.16, 0.26, 0.12, '#d9d2c0') // clé de linteau
      if (shutters) for (const s of [-1, 1]) {
        const sw = w / 2, su = u + s * (w / 2 + 0.1 + sw / 2)
        add(mesh.boxes, su, y, 0.07, sw, h, 0.05, shutters)
        for (const k of [-0.3, 0.3]) add(mesh.boxes, su, y + h * k, 0.1, sw * 0.85, 0.06, 0.02, shutters)
      }
      if (balconies && floor > 0 && bay % 2 === 0 && free(u, 1.1, level + 1)) {
        add(mesh.boxes, u, level + 0.82, 0.45, w + 0.9, 0.12, 0.9, '#bdb8ad')
        add(mesh.boxes, u, level + 1.8, 0.87, w + 0.9, 0.06, 0.05, '#34373a')
        for (let k = -(w + 0.9) / 2; k <= (w + 0.9) / 2 + 0.01; k += (w + 0.9) / 8) add(mesh.boxes, u + k, level + 1.34, 0.87, 0.03, 0.92, 0.03, '#34373a')
      }
    }
    if (house && length > 2.5) {
      // maisons du littoral : chaînage d'angle en pierre claire et bandeau à chaque étage
      const foot = Math.max(p.ground, soil(0.2))
      if (index % 3 !== 0) for (let y = foot + 0.75, k = 0; y < p.eave - 0.5; y += 0.42, k++) add(mesh.boxes, k % 2 ? 0.19 : 0.27, y, 0.035, k % 2 ? 0.34 : 0.5, 0.3, 0.07, trim)
      if (index % 2 === 0) for (let floor = 1; floor < floors; floor++) add(mesh.boxes, length / 2, p.ground + floor * storey + 0.3, 0.035, length, 0.12, 0.07, p.wall === 'brique' ? trim : '#8c4a38')
    }
    if (floors > 1 && f === 'ancien') add(mesh.boxes, length / 2, p.ground + storey + 0.05, 0.06, length, 0.14, 0.12, trim)
  })

  // cheminées sur le faîtage, lucarnes sur les pans : seulement à l'intérieur de l'emprise
  if (p.rise > 0.9 && (house || f === 'ancien' || f === 'commerce')) {
    const along = points.map((q) => q.x * p.ux + q.y * p.uy), a = Math.min(...along), b = Math.max(...along)
    const angle = Math.atan2(-p.uy, p.ux)
    const world = (u: number, v: number) => ({ x: p.ux * u - p.uy * (p.middle + v), y: p.uy * u + p.ux * (p.middle + v) })
    for (const t of random() < 0.5 ? [0.1] : [0.1, 0.9]) {
      const q = world(a + (b - a) * t, 0)
      if (!inside(points, q.x, q.y)) continue
      const y = p.top(q)
      mesh.boxes.push([q.x, y + 0.4, q.y, 0.85, 1.4, 0.45, angle, p.wall === 'brique' ? '#8a4636' : '#a89a86'])
      mesh.boxes.push([q.x, y + 1.15, q.y, 0.97, 0.12, 0.57, angle, '#6f6a63'])
      for (const s of [-0.22, 0.22]) mesh.boxes.push([q.x + p.ux * s, y + 1.36, q.y + p.uy * s, 0.18, 0.32, 0.18, angle, '#b0603c'])
    }
    if (p.rise > 1.8 && b - a > 6 && random() < 0.45) {
      const v = (random() < 0.5 ? 1 : -1) * p.half * 0.55, q = world((a + b) / 2, v)
      if (inside(points, q.x, q.y)) {
        const y = p.top(q), out = Math.sign(v)
        mesh.boxes.push([q.x, y + 0.45, q.y, 1.3, 1.1, 0.9, angle, trim])
        mesh.boxes.push([q.x, y + 1.08, q.y, 1.55, 0.16, 1.15, angle, p.roof === 'ardoise' ? '#4c525b' : '#8d4a35'])
        const g = world((a + b) / 2, v + out * 0.46)
        mesh.glass.push([g.x, y + 0.52, g.y, 0.85, 0.7, 0.03, angle, '#ffffff'])
      }
    }
  }
}
