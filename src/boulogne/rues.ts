// Rues du secteur détaillé (sans rendu, testable avec node). Le tracé et le relief IGN ne changent pas.
// L'IGN ne décrit ni trottoirs ni marquages : ils sont déduits de la largeur de chaussée, des bâtiments et des carrefours.
import { surfaceAt, type Sector } from './data.ts'
import { inZone, raisedAt } from './gambetta.ts'
import { lilleAt, lilleBands, pave22 } from './lille.ts'
import { seeded, surfaceOf, type Context, type Mesh } from './batiments.ts'

export const ROAD = 0.05, KERB = 0.12 // hauteur de la chaussée au-dessus du relief, hauteur de bordure
const STEP = 1.25, WALK = 2.2, FILL = 4 // pas d'échantillon, trottoir courant, largeur maximale jusqu'à la façade
export type Road = { id: number; pts: Array<[number, number, number]>; w: number; kind: string; oneway: number; level: number; sol?: string; index: number; lengths: number[]; length: number }
export type Obstacle = [x: number, z: number, radius: number]

export function streetNetwork(sector: Sector, context: Context) {
  const roads: Road[] = sector.roads.map((r, index) => ({ ...r, index })).filter((r) => r.level >= 0 && r.kind !== 'Escalier').map((r, id) => {
    const pts = Array.from({ length: r.pts.length / 3 }, (_, i) => [r.pts[i * 3]! / 10, r.pts[i * 3 + 1]! / 10, r.pts[i * 3 + 2]! / 10] as [number, number, number])
    const lengths = [0]
    for (let i = 1; i < pts.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![2] - pts[i - 1]![2]))
    return { id, pts, w: Math.max(r.kind === 'Sentier' ? 1.8 : 3, r.w), kind: r.kind, oneway: r.oneway, level: r.level, sol: r.sol, index: r.index, lengths, length: lengths.at(-1)! }
  })
  const cells = new Map<string, Array<[Road, number]>>()
  for (const road of roads) for (let i = 1; i < road.pts.length; i++) {
    const a = road.pts[i - 1]!, b = road.pts[i]!
    for (let x = Math.floor((Math.min(a[0], b[0]) - 8) / 20); x <= Math.floor((Math.max(a[0], b[0]) + 8) / 20); x++)
      for (let z = Math.floor((Math.min(a[2], b[2]) - 8) / 20); z <= Math.floor((Math.max(a[2], b[2]) + 8) / 20); z++) {
        const key = `${x},${z}`
        if (!cells.has(key)) cells.set(key, [])
        cells.get(key)!.push([road, i])
      }
  }
  // vrai si le point est sur la chaussée d'une voie (autre que `self`)
  const onRoad = (x: number, z: number, self = -1, margin = 0) => (cells.get(`${Math.floor(x / 20)},${Math.floor(z / 20)}`) ?? []).some(([r, i]) => {
    if (r.id === self || r.kind === 'Sentier' || r.level > 0) return false
    const a = r.pts[i - 1]!, b = r.pts[i]!, dx = b[0] - a[0], dz = b[2] - a[2]
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)))
    return Math.hypot(x - a[0] - dx * t, z - a[2] - dz * t) < r.w / 2 + margin
  })
  const inBuilding = (x: number, z: number) => context.neighbours(x, z, -1).length > 0
  // altitude du tablier d'un pont sous un point, sinon null (onRoad ne voit que les voies au sol)
  const deck = (x: number, z: number, margin = 0) => {
    for (const [r, i] of cells.get(`${Math.floor(x / 20)},${Math.floor(z / 20)}`) ?? []) {
      if (r.level <= 0) continue
      const a = r.pts[i - 1]!, b = r.pts[i]!, dx = b[0] - a[0], dz = b[2] - a[2]
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)))
      if (Math.hypot(x - a[0] - dx * t, z - a[2] - dz * t) < r.w / 2 + margin) return a[1] + (b[1] - a[1]) * t
    }
    return null
  }
  // carrefours : points partagés par au moins trois branches
  const nodes = new Map<string, Array<{ road: Road; at: number }>>()
  for (const road of roads) {
    if (road.kind === 'Sentier' || road.level > 0) continue
    road.pts.forEach((p, i) => {
      const key = `${Math.round(p[0])},${Math.round(p[2])}`
      if (!nodes.has(key)) nodes.set(key, [])
      const list = nodes.get(key)!
      if (i > 0) list.push({ road, at: road.lengths[i]! })
      if (i < road.pts.length - 1) list.push({ road, at: road.lengths[i]! })
    })
  }
  const junctions = new Map<number, number[]>() // abscisses des carrefours sur chaque voie
  type Crossing = { at: number; toward: number; stop: boolean; zebra?: boolean; yield?: boolean }
  const crossings = new Map<number, Crossing[]>()
  for (const list of nodes.values()) {
    if (list.length < 3) continue
    for (const { road, at } of list) {
      if (!junctions.has(road.id)) junctions.set(road.id, [])
      junctions.get(road.id)!.push(at)
    }
    for (const { road, at } of list) {
      if (sector.releves || road.kind !== 'Route à 1 chaussée' || road.w < 3) continue
      const widest = Math.max(0, ...list.filter((o) => o.road !== road).map((o) => o.road.w))
      if (!widest) continue
      for (const toward of [-1, 1]) {
        const s = at - toward * (widest / 2 + 3) // `toward` : sens de circulation qui mène au carrefour
        if (s < 3 || s > road.length - 3) continue
        const here = crossings.get(road.id) ?? []
        if (here.some((c) => Math.abs(c.at - s) < 8)) continue
        // ligne d'arrêt seulement sur une voie plus étroite que celle qu'elle rejoint, et dans un sens autorisé
        here.push({ at: s, toward, stop: road.w < widest && (road.oneway === 0 || road.oneway === toward) })
        crossings.set(road.id, here)
      }
    }
  }
  // secteur pilote : passages et lignes d'arrêt à leur place relevée, sur la voie la plus proche
  const nearest = (x: number, z: number) => {
    let best: { road: Road; at: number; d: number } | null = null
    for (const road of roads) {
      if (road.kind === 'Sentier' || road.level > 0) continue
      for (let i = 1; i < road.pts.length; i++) {
        const a = road.pts[i - 1]!, b = road.pts[i]!, dx = b[0] - a[0], dz = b[2] - a[2]
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)))
        const d = Math.hypot(x - a[0] - dx * t, z - a[2] - dz * t)
        if (d < road.w / 2 + 1.5 && (!best || d < best.d)) best = { road, d, at: road.lengths[i - 1]! + t * (road.lengths[i]! - road.lengths[i - 1]!) }
      }
    }
    return best
  }
  const add = (id: number, c: Crossing) => crossings.set(id, [...(crossings.get(id) ?? []), c])
  // sens de circulation : vers le carrefour le plus proche
  const towards = (id: number, at: number) => { const j = [...(junctions.get(id) ?? [])].sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0]; return j === undefined || j >= at ? 1 : -1 }
  for (const [x, z] of sector.releves?.passages ?? []) { const n = nearest(x!, z!); if (n) add(n.road.id, { at: n.at, toward: towards(n.road.id, n.at), stop: false, zebra: true }) }
  for (const [x, z, giveWay] of sector.releves?.arrets ?? []) { const n = nearest(x!, z!); if (n) add(n.road.id, { at: n.at, toward: towards(n.road.id, n.at), stop: true, zebra: false, yield: Boolean(giveWay) }) }
  // places de stationnement relevées qui tombent sur une chaussée en volume
  const spaces = new Map<number, Array<{ at: number; ring: number[] }>>()
  for (const ring of sector.releves?.places ?? []) {
    const n = nearest(ring[0]!, ring[1]!)
    if (n) spaces.set(n.road.id, [...(spaces.get(n.road.id) ?? []), { at: n.at, ring }])
  }
  const net = { roads, sector, onRoad, deck, inBuilding, junctions, crossings, onWalk, spaces }
  // hauteur du trottoir sous un point (0 hors trottoir)
  function onWalk(x: number, z: number): number {
    if (lilleAt(sector.id, x, z) || pave22(sector.id, x, z)) return 0 // sol plat
    if (inZone(sector.id, x, z)) { const h = raisedAt(x, z); return h ? h + ROAD : 0 }
    for (const [road, i] of cells.get(`${Math.floor(x / 20)},${Math.floor(z / 20)}`) ?? []) {
      const a = road.pts[i - 1]!, b = road.pts[i]!, dx = b[0] - a[0], dz = b[2] - a[2], l = dx * dx + dz * dz
      const t = l ? ((x - a[0]) * dx + (z - a[2]) * dz) / l : -1
      if (t < 0 || t > 1) continue
      const offset = ((x - a[0]) * -dz + (z - a[2]) * dx) / Math.sqrt(l), d = Math.abs(offset) - road.w / 2
      if (d < 0 || d > FILL) continue
      const s = road.lengths[i - 1]! + t * Math.sqrt(l)
      if (d <= walkWidth(net, road, s, Math.sign(offset))) return kerbAt(net, road, s) + ROAD
    }
    return 0
  }
  return net
}
export type Network = ReturnType<typeof streetNetwork>

// bordure abaissée à 2 cm au droit des passages, avec une pente d'un mètre de chaque côté
export function kerbAt(net: Network, road: Road, s: number) {
  const d = Math.min(Infinity, ...(net.crossings.get(road.id) ?? []).filter((c) => c.zebra !== false).map((c) => Math.abs(c.at - s)))
  return 0.02 + (KERB - 0.02) * Math.max(0, Math.min(1, d - 1.6))
}

export function frame(road: Road, s: number) {
  let i = 1
  while (i < road.pts.length - 1 && road.lengths[i]! < s) i++
  const a = road.pts[i - 1]!, b = road.pts[i]!, l = road.lengths[i]! - road.lengths[i - 1]! || 1
  const t = (s - road.lengths[i - 1]!) / l, dx = (b[0] - a[0]) / l, dz = (b[2] - a[2]) / l
  return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, z: a[2] + (b[2] - a[2]) * t, dx, dz, nx: -dz, nz: dx, angle: Math.atan2(-dz, dx) }
}

// Largeur de trottoir possible d'un côté (0 = pas de trottoir) : seulement en ville, jusqu'à la façade, jamais sur une chaussée.
export function walkWidth(net: Network, road: Road, s: number, side: number) {
  if (road.level > 0 || road.kind === 'Sentier' || road.kind === 'Route empierrée' || /autorout|Bretelle/.test(road.kind)) return 0
  const f = frame(road, s)
  const x = (d: number) => f.x + f.nx * side * (road.w / 2 + d), z = (d: number) => f.z + f.nz * side * (road.w / 2 + d)
  if (net.onRoad(x(0.05), z(0.05), road.id)) return 0
  let free = 0, wall = false
  const stop = (d: number) => net.inBuilding(x(d), z(d)) || net.onRoad(x(d), z(d), road.id, 0.02)
  for (let d = 0.1; d <= FILL; d += 0.2) {
    if (stop(d)) {
      for (let k = 0, high = d; k < 4; k++) { const middle = (free + high) / 2; if (stop(middle)) high = middle; else free = middle } // raccord précis
      wall = net.inBuilding(x(d), z(d))
      break
    }
    free = d
  }
  let urban = wall
  for (let d = FILL; !urban && d <= 9; d += 1) urban = net.inBuilding(x(d), z(d))
  if (!urban || free < 0.7) return 0
  return wall ? free : Math.min(WALK, free)
}

type Corner = [x: number, y: number, z: number]
function quad(mesh: Mesh, name: string, a: Corner, b: Corner, c: Corner, d: Corner, tint = 1, vertical = false, uv?: number[][]) {
  const s = surfaceOf(mesh, name)
  for (const [n, p] of [a, b, c, a, c, d].entries()) {
    s.positions.push(...p)
    const own = uv?.[[0, 1, 2, 0, 2, 3][n]!]
    if (own) s.uvs.push(own[0]!, own[1]!)
    else s.uvs.push(vertical ? p[0] + p[2] : p[0], vertical ? p[1] : p[2]) // plaquage à plat en coordonnées monde : pas de raccord visible
    s.colors.push(tint, tint, tint)
  }
}

// Une voie découpée en tranches [from, to] pour être fabriquée petit à petit.
export function street(mesh: Mesh, obstacles: Obstacle[], net: Network, road: Road, from: number, to: number, near: boolean) {
  const { sector } = net, random = seeded(road.id, Math.round(from))
  const point = (s: number, offset: number, lift: number): Corner => {
    const f = frame(road, s), x = f.x + f.nx * offset, z = f.z + f.nz * offset
    const outside = x * 10 < sector.x || x * 10 > sector.x + sector.size || z * 10 < sector.z || z * 10 > sector.z + sector.size
    return [x, (road.level > 0 || outside ? f.y : surfaceAt(sector, x, z)) + lift, z]
  }
  // les pavés suivent le sens de la rue : coordonnées (travers, longueur) au lieu de celles du monde
  // rond-point tracé à la main : rien d'automatique à l'intérieur
  const manual = (s: number, offset: number) => { const f = frame(road, s); return inZone(sector.id, f.x + f.nx * offset, f.z + f.nz * offset) }
  const paved = (s: number, offset: number) => { const f = frame(road, s); return pave22(sector.id, f.x + f.nx * offset, f.z + f.nz * offset) }
  const strip = (name: string, a: number, b: number, o1: number, o2: number, lift: number) => manual((a + b) / 2, (o1 + o2) / 2) || (paved((a + b) / 2, (o1 + o2) / 2) && (name === 'peinture' || name === 'caniveau' || !(name = 'pave_lille'))) || quad(mesh, name, point(a, o1, lift), point(a, o2, lift), point(b, o2, lift), point(b, o1, lift), 1, false, name === 'pave_gres' ? [[o1, a], [o2, a], [o2, b], [o1, b]] : undefined)
  const half = road.w / 2, path = road.kind === 'Sentier', stony = road.kind === 'Route empierrée'
  const surface = path || stony ? 'allee' : road.sol === 'paves' ? 'pave_gres' : 'asphalte'
  const columns = Math.max(1, Math.ceil(road.w / 2.5))
  const steps = Math.max(1, Math.ceil((to - from) / STEP))
  const crossings = net.crossings.get(road.id) ?? [], junctions = net.junctions.get(road.id) ?? []
  const clearOf = (s: number, d: number) => junctions.every((j) => Math.abs(j - s) > d) && crossings.every((c) => Math.abs(c.at - s) > d)
  // photos Panoramax du port et du front de mer : trottoirs en enrobé ; Haute-Ville (1203, 1204) sans photo, inchangée
    const pavement = !sector.sol && road.id % 3 === 2 ? 'paves' : sector.sol && !/^120[34]_/.test(sector.id) ? 'trottoir_enrobe' : 'trottoir'
  const widths = [-1, 1].map((side) => Array.from({ length: steps + 1 }, (_, i) => walkWidth(net, road, from + (to - from) * i / steps, side)))
  const top = ROAD + KERB
  const lifted = (v: number) => ROAD + kerbAt(net, road, v)
  for (let i = 0; i < steps; i++) {
    const a = from + (to - from) * i / steps, b = from + (to - from) * (i + 1) / steps
    const here = frame(road, (a + b) / 2)
    if (lilleAt(sector.id, here.x, here.z)) {
      // de façade à façade, d'un seul niveau ; u croît vers le sud-est
      const se = Math.sign(here.nx + here.nz) || 1, wall = (side: number) => half + walkWidth(net, road, (a + b) / 2, side)
      for (const [name, u1, u2] of lilleBands(-wall(-se), wall(se), here.z)) {
        const parts = Math.max(1, Math.ceil((u2 - u1) / 2))
        for (let k = 0; k < parts; k++) {
          const o1 = se * (u1 + (u2 - u1) * k / parts), o2 = se * (u1 + (u2 - u1) * (k + 1) / parts)
          quad(mesh, name, point(a, o1, ROAD), point(a, o2, ROAD), point(b, o2, ROAD), point(b, o1, ROAD), 1, false, [[o1, a], [o2, a], [o2, b], [o1, b]])
        }
      }
      continue
    }
    for (let k = 0; k < columns; k++) strip(surface, a, b, -half + road.w * k / columns, -half + road.w * (k + 1) / columns, path ? ROAD - 0.01 : ROAD)
    for (const [n, side] of [-1, 1].entries()) {
      let w1 = widths[n]![i]!, w2 = widths[n]![i + 1]!, from1 = a, to1 = b
      if (!w1 && !w2) continue
      if (!w1 || !w2) {
        // le trottoir s'arrête dans la tranche : on cherche où, au lieu de laisser un vide
        let inside = w1 ? a : b, outside = w1 ? b : a
        for (let k = 0; k < 5; k++) { const middle = (inside + outside) / 2; if (walkWidth(net, road, middle, side)) inside = middle; else outside = middle }
        const w = walkWidth(net, road, inside, side)
        if (w1) { to1 = inside; w2 = w } else { from1 = inside; w1 = w }
      }
      if (manual((from1 + to1) / 2, side * (half + 0.5))) continue
      const inner = side * (half + 0.15), la = lifted(from1), lb = lifted(to1)
      if (paved((from1 + to1) / 2, side * (half + 0.5))) { quad(mesh, 'pave_lille', point(from1, side * half, ROAD), point(from1, side * (half + w1), ROAD), point(to1, side * (half + w2), ROAD), point(to1, side * half, ROAD)); continue }
      quad(mesh, pavement, point(from1, inner, la), point(from1, side * (half + w1), la), point(to1, side * (half + w2), lb), point(to1, inner, lb))
      quad(mesh, 'bordure', point(from1, side * half, la), point(from1, inner, la + 0.002), point(to1, inner, lb + 0.002), point(to1, side * half, lb))
      if (!near) continue
      quad(mesh, 'bordure', point(from1, side * half, ROAD), point(to1, side * half, ROAD), point(to1, side * half, lb), point(from1, side * half, la), 0.8, true)
      strip('caniveau', from1, to1, side * (half - 0.3), side * half, ROAD + 0.006)
    }
  }
  // extrémités et coudes : un disque de chaussée comble les encoches
  if (road.level === 0) for (const s of road.lengths) {
    if (s < from || s > to || manual(s, 0)) continue
    const f = frame(road, s), lift = path ? ROAD - 0.012 : ROAD - 0.003
    const centre: Corner = [f.x, surfaceAt(sector, f.x, f.z) + lift, f.z]
    const rim = (angle: number): Corner => { const x = f.x + Math.cos(angle) * half, z = f.z + Math.sin(angle) * half; return [x, surfaceAt(sector, x, z) + lift, z] }
    for (let k = 0; k < 10; k++) quad(mesh, pave22(sector.id, f.x, f.z) ? 'pave_lille' : surface, centre, rim(k * Math.PI / 5), rim((k + 1) * Math.PI / 5), centre)
  }
  // carrefours des secteurs pilotes : un fond de chaussée comble les encoches entre les branches (forme estimée)
  if (sector.releves && road.level === 0) for (const s of net.junctions.get(road.id) ?? []) {
    if (s < from || s >= to || manual(s, 0)) continue
    const f = frame(road, s)
    const arms: number[][] = []
    for (const other of net.roads) {
      if (other.level > 0 || other.kind === 'Sentier') continue
      other.pts.forEach((p, i) => {
        if (Math.hypot(p[0] - f.x, p[2] - f.z) > 0.8) return
        for (const j of [i - 1, i + 1]) {
          const q = other.pts[j]
          if (!q) continue
          const l = Math.hypot(q[0] - p[0], q[2] - p[2]) || 1, dx = (q[0] - p[0]) / l, dz = (q[2] - p[2]) / l
          const d = Math.min(l, other.w / 2 + 2.5), h = other.w / 2
          arms.push([p[0] + dx * d - dz * h, p[2] + dz * d + dx * h], [p[0] + dx * d + dz * h, p[2] + dz * d - dx * h])
        }
      })
    }
    if (arms.length < 6) continue
    // polygone étoilé autour du nœud : les points triés par angle
    arms.sort((a, b) => Math.atan2(a[1]! - f.z, a[0]! - f.x) - Math.atan2(b[1]! - f.z, b[0]! - f.x))
    const at = (x: number, z: number): Corner => [x, surfaceAt(sector, x, z) + ROAD - 0.006, z]
    arms.forEach((a, k) => { const b = arms[(k + 1) % arms.length]!; quad(mesh, pave22(sector.id, f.x, f.z) ? 'pave_lille' : surface, at(f.x, f.z), at(a[0]!, a[1]!), at(b[0]!, b[1]!), at(f.x, f.z)) })
  }
  if (!near || path || stony) return
  for (const space of net.spaces.get(road.id) ?? []) {
    if (space.at < from || space.at >= to || manual(space.at, 0)) continue
    const r = space.ring
    for (let k = 0; k + 3 < r.length; k += 2) {
      const [x1, z1, x2, z2] = [r[k]!, r[k + 1]!, r[k + 2]!, r[k + 3]!]
      const l = Math.hypot(x2 - x1, z2 - z1) || 1, nx = -(z2 - z1) / l * 0.05, nz = (x2 - x1) / l * 0.05
      const at = (x: number, z: number): Corner => [x, surfaceAt(sector, x, z) + ROAD + 0.013, z]
      quad(mesh, 'peinture', at(x1 + nx, z1 + nz), at(x2 + nx, z2 + nz), at(x2 - nx, z2 - nz), at(x1 - nx, z1 - nz))
    }
  }
  const box = (s: number, offset: number, up: number, w: number, h: number, d: number, tone: string) => { if (manual(s, offset)) return; const f = frame(road, s); const p = point(s, offset, lilleAt(sector.id, f.x, f.z) && up > 0.2 ? up - KERB : up); mesh.boxes.push([p[0], p[1], p[2], w, h, d, frame(road, s).angle, tone]) }
  const obstacle = (s: number, offset: number, radius: number) => { if (manual(s, offset)) return; const p = point(s, offset, 0); obstacles.push([p[0], p[2], radius]) }
  const mark = (a: number, b: number, o1: number, o2: number) => strip('peinture', a, b, o1, o2, ROAD + 0.012)
  const main = road.kind === 'Route à 1 chaussée' || road.kind === 'Route à 2 chaussées'
  // stationnement : du côté droit, seulement si la voie restante suffit
  const lane = road.oneway ? 3.5 : 5.5
  const parkingSide = !sector.releves && road.kind === 'Route à 1 chaussée' && road.w - 2 >= lane ? (road.oneway < 0 ? -1 : 1) : 0
  // axe central (voies à double sens assez larges) ou files (grands sens uniques)
  const axis = parkingSide ? -parkingSide : 0
  const lanes = !sector.releves || sector.releves.axes.includes(road.index)
  if (lanes && main && road.w >= 5.5 && (road.oneway === 0 || road.w >= 7.5)) for (let s = Math.ceil(from / 6) * 6; s < to; s += 6) if (s + 3 <= road.length && clearOf(s + 1.5, 7)) mark(s, s + 3, axis - 0.06, axis + 0.06)
  if (parkingSide) for (let s = Math.ceil(from / 5.2) * 5.2; s < to; s += 5.2) {
    if (s + 5.2 > road.length || !clearOf(s + 2.6, 9)) continue
    mark(s, s + 0.1, parkingSide * (half - 2), parkingSide * (half - 0.32))
    mark(s + 0.1, s + 3.1, parkingSide * (half - 2), parkingSide * (half - 1.9))
  }
  for (const c of crossings.filter((x) => x.at >= from && x.at < to)) {
    if (c.zebra !== false) for (let o = -half + 0.45; o + 0.5 <= half - 0.35; o += 1) mark(c.at - 1.5, c.at + 1.5, o, o + 0.5)
    if (c.stop) {
      const s = c.zebra === false ? c.at : c.at - c.toward * 2.4
      const left = road.oneway || c.toward < 0 ? -half + 0.35 : 0, right = road.oneway || c.toward > 0 ? half - 0.35 : 0
      // cédez-le-passage : ligne en pointillés
      if (c.yield) for (let o = left; o + 0.5 <= right; o += 1) mark(s - 0.15, s + 0.15, o, o + 0.5)
      else mark(s - 0.2, s + 0.2, left, right)
    }
    if (c.zebra === false) continue
    // potelets de part et d'autre du passage, et panneau bleu
    for (const side of [-1, 1]) for (const d of [-3.4, -2.4, 2.4, 3.4]) {
      if (walkWidth(net, road, c.at + d, side) < 1.3) continue
      box(c.at + d, side * (half + 0.3), top + 0.45, 0.09, 0.9, 0.09, '#2b2f33')
      box(c.at + d, side * (half + 0.3), top + 0.93, 0.13, 0.08, 0.13, '#2b2f33')
      obstacle(c.at + d, side * (half + 0.3), 0.08)
    }
    const sign = c.at - c.toward * 1.9
    if (walkWidth(net, road, sign, c.toward) >= 1.3) {
      const o = c.toward * (half + 0.35)
      box(sign, o, 1.4, 0.07, 2.6, 0.07, '#8d9297')
      box(sign, o, 2.75, 0.06, 0.65, 0.65, '#1f55a8')
      box(sign, o, 2.75, 0.07, 0.3, 0.14, '#f4f6f8')
      obstacle(sign, o, 0.06)
    }
  }
  // bandes cyclables relevées (côté, rouge)
  for (const [index, side, red] of sector.releves?.velo ?? []) {
    if (index !== road.index) continue
    for (let s = from; s < to; s += 2) {
      const end = Math.min(to, s + 2), o = (d: number) => side! * (half - d)
      if (red) strip('velo_rouge', s, end, o(1.6), o(0.3), ROAD + 0.008)
      mark(s, Math.min(end, s + 1), o(1.7), o(1.6))
    }
  }
  // sens interdit à la sortie d'un sens unique (donnée IGN)
  if (road.oneway && junctions.length) {
    const end = road.oneway > 0 ? road.length - 1.5 : 1.5
    if (end >= from && end < to) for (const side of [-1, 1]) if (walkWidth(net, road, end, side) >= 1.2) {
      const o = side * (half + 0.3)
      box(end, o, 1.35, 0.07, 2.5, 0.07, '#8d9297')
      box(end, o, 2.65, 0.05, 0.6, 0.6, '#b3201f')
      box(end, o, 2.65, 0.07, 0.12, 0.42, '#f4f6f8')
      obstacle(end, o, 0.06)
    }
  }
  // avaloirs dans le caniveau, plaques d'égout sur la chaussée
  for (let s = Math.ceil(from / 24) * 24; s < to; s += 24) for (const side of [-1, 1]) if (walkWidth(net, road, s, side)) {
    box(s, side * (half - 0.17), ROAD + 0.012, 0.7, 0.01, 0.3, '#2a2c2e')
    for (const k of [-0.2, 0, 0.2]) box(s + k, side * (half - 0.17), ROAD + 0.02, 0.06, 0.008, 0.24, '#0d0e0f')
  }
  for (let s = Math.ceil(from / 31) * 31; s < to; s += 31) {
    const p = point(s, (random() - 0.5) * road.w * 0.5, ROAD + 0.008)
    if (inZone(sector.id, p[0], p[2])) continue
    mesh.discs.push([p[0], p[1], p[2], 0.75, 0.012, 0.75, random() * 3, '#ffffff'])
  }
  // mobilier tous les 14 m, un côté puis l'autre ; il reste toujours au moins 0,9 m de passage
  for (let s = Math.ceil(from / 14) * 14; s < to; s += 14) {
    const index = Math.round(s / 14), side = index % 2 ? 1 : -1, width = walkWidth(net, road, s, side)
    if (width < 1.4 || !clearOf(s, 4)) continue
    if (index % 4 < 2) { // lampadaire
      box(s, side * (half + 0.35), top + 2.6, 0.13, 5.2, 0.13, '#33383d')
      box(s, side * (half + 0.35), top + 0.25, 0.24, 0.5, 0.24, '#2b2f33')
      box(s, side * (half - 0.05), top + 5.15, 0.09, 0.09, 0.9, '#33383d')
      box(s, side * (half - 0.45), top + 5.08, 0.3, 0.16, 0.5, '#2b2f33')
      box(s, side * (half - 0.45), top + 4.98, 0.22, 0.05, 0.4, '#fff2c4')
      obstacle(s, side * (half + 0.35), 0.12)
    } else if (index % 12 === 2 && width >= 2.6 && [-0.9, 0.9].every((k) => walkWidth(net, road, s + k, side) >= 2.6)) { // banc contre la façade
      const o = side * (half + width - 0.45)
      for (const k of [-0.7, 0.7]) box(s + k, o, top + 0.22, 0.08, 0.44, 0.45, '#2b2f33')
      box(s, o, top + 0.47, 1.7, 0.07, 0.48, '#8a5a33')
      box(s, side * (half + width - 0.22), top + 0.8, 1.7, 0.32, 0.06, '#8a5a33')
      for (const k of [-0.55, 0, 0.55]) obstacle(s + k, o, 0.32)
    } else if (index % 8 === 6 && width >= 1.8) { // potelet et panneau de stationnement
      box(s, side * (half + 0.3), top + 1.2, 0.07, 2.4, 0.07, '#4a4f55')
      box(s, side * (half + 0.3), top + 2.2, 0.04, 0.5, 0.5, '#1f4c9a')
      box(s, side * (half + 0.3), top + 2.2, 0.05, 0.3, 0.3, '#f2f2f2')
      obstacle(s, side * (half + 0.3), 0.1)
    } else if (index % 12 === 10 && width >= 2.2) { // arbre dans un bac, contre la bordure
      const o = side * (half + 0.55), p = point(s, o, top)
      box(s, o, top + 0.3, 0.95, 0.6, 0.95, '#8b8d8a')
      box(s, o, top + 0.62, 0.8, 0.05, 0.8, '#3b2f22')
      box(s, o, top + 1.9, 0.14, 2.6, 0.14, '#5a4632')
      for (const [k, d, tone] of [[0, 1.9, '#4f7a3a'], [1, 1.6, '#5d8a43'], [2, 1.1, '#6a9a4c']] as const) mesh.discs.push([p[0], top + 3.0 + k * 0.5, p[2], d, 0.62, d, random() * 3, tone])
      obstacle(s, o, 0.5)
    } else if (index % 4 === 3) { // poubelle
      box(s, side * (half + 0.42), top + 0.5, 0.45, 0.95, 0.45, '#2f4a3a')
      box(s, side * (half + 0.42), top + 1.01, 0.52, 0.08, 0.52, '#1f2d25')
      obstacle(s, side * (half + 0.42), 0.28)
    }
  }
}
