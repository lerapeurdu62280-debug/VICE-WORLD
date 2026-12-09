// Circulation de Boulogne : quelques voitures roulent le long des rues (voie de droite), freinent devant un obstacle et changent de rue au bout.
import type { Vehicle } from '../vehicle'
import { frame, type Road } from './rues'

const COUNT = 4, SIMULATED = 90, SPEED = 7, LANE = 0.6, LOOK = 7, RANGE = 170
type Driver = { car: Vehicle; road: Road; s: number; dir: 1 | -1; stuck: number }
type Point = { x: number; z: number }
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

export function createCirculation(roads: Road[], cars: Vehicle[], add: (x: number, z: number, heading: number) => Vehicle, near: Point) {
  const usable = roads.filter((r) => r.kind.startsWith('Route à') && r.level <= 0 && r.length > 30)
  const drivers: Driver[] = []
  const heading = (road: Road, s: number, dir: number) => { const f = frame(road, s); return Math.atan2(-f.dx * dir, -f.dz * dir) }
  const allowed = (road: Road): 1 | -1 => road.oneway < 0 ? -1 : road.oneway > 0 ? 1 : Math.random() < 0.5 ? 1 : -1
  const lane = (road: Road, s: number, dir: number) => { const f = frame(road, s); return { x: f.x - f.dz * dir * LANE, z: f.z + f.dx * dir * LANE } }
  const put = (d: Driver) => {
    const p = lane(d.road, d.s, d.dir)
    d.car.place(p.x, p.z, heading(d.road, d.s, d.dir))
    d.stuck = 0
  }
  let around: Point = near // dernière position du joueur : on ne fait jamais réapparaître une voiture sous ses yeux
  const pick = (): { road: Road; s: number } | null => {
    for (let i = 0; i < 40; i++) {
      const road = usable[Math.floor(Math.random() * usable.length)]!, s = 6 + Math.random() * (road.length - 12), f = frame(road, s)
      const away = Math.hypot(f.x - around.x, f.z - around.z)
      if (away < RANGE && away > 25 && cars.every((c) => Math.hypot(c.position.x - f.x, c.position.z - f.z) > 6)) return { road, s }
    }
    return null
  }
  for (let i = 0; i < COUNT; i++) {
    const spot = pick()
    if (!spot) break
    const dir = allowed(spot.road), p = lane(spot.road, spot.s, dir)
    drivers.push({ car: add(p.x, p.z, heading(spot.road, spot.s, dir)), road: spot.road, s: spot.s, dir, stuck: 0 })
  }

  // au bout de la rue : une autre rue qui y touche, sinon demi-tour
  const turn = (d: Driver) => {
    const f = frame(d.road, d.dir > 0 ? d.road.length : 0)
    const next = usable.filter((r) => r !== d.road).flatMap((r) => [0, r.length].map((end) => ({ r, end })))
      .filter(({ r, end }) => { const g = frame(r, end); return Math.hypot(g.x - f.x, g.z - f.z) < 5 })
    const choice = next[Math.floor(Math.random() * next.length)]
    if (choice && (choice.r.oneway === 0 || (choice.r.oneway > 0) === (choice.end === 0))) { d.road = choice.r; d.dir = choice.end === 0 ? 1 : -1; d.s = choice.end === 0 ? 1 : choice.r.length - 1 }
    else respawn(d) // impasse : une voiture ne fait pas demi-tour sur place
  }
  const respawn = (d: Driver) => { const spot = pick(); if (spot) { d.road = spot.road; d.s = spot.s; d.dir = allowed(spot.road); put(d) } else d.stuck = 0 }

  return {
    update(dt: number, driven: Vehicle | null, player: Point, walkers: Point[] = []) {
      around = player
      const drive = { throttle: 0, steer: 0, handbrake: false }
      for (const d of drivers) {
        if (d.car === driven) continue
        const { car } = d, p = car.position
        if (Math.hypot(p.x - player.x, p.z - player.z) > SIMULATED) { respawn(d); continue } // trop loin pour être vue : on la rapproche plutôt que de la simuler
        // position le long de la rue : on cherche le point le plus proche autour de l'ancienne valeur
        let best = d.s, bestDistance = Infinity
        for (let s = d.s - 4; s <= d.s + 6; s += 0.5) {
          const q = frame(d.road, Math.min(d.road.length, Math.max(0, s))), distance = Math.hypot(q.x - p.x, q.z - p.z)
          if (distance < bestDistance) { bestDistance = distance; best = s }
        }
        d.s = best
        if (bestDistance > 12) { respawn(d); continue }
        if (d.dir > 0 ? d.s > d.road.length - 3 : d.s < 3) { turn(d); continue }
        const target = lane(d.road, Math.min(d.road.length, Math.max(0, d.s + d.dir * LOOK)), d.dir)
        const error = wrap(Math.atan2(-(target.x - p.x), -(target.z - p.z)) - car.heading)
        drive.steer = Math.max(-1, Math.min(1, error * 1.6))
        // obstacle droit devant (autre voiture ou joueur à pied) : on freine
        const fx = -Math.sin(car.heading), fz = -Math.cos(car.heading)
        const ahead = (q: Point) => { const x = q.x - p.x, z = q.z - p.z, along = x * fx + z * fz; return along > 0 && along < 9 && Math.abs(x * fz - z * fx) < 2.2 }
        const stop = cars.some((c) => c !== car && ahead(c.position)) || ahead(player) || walkers.some(ahead) // jamais dans un piéton
        const speed = car.speedKmh / 3.6, wanted = stop ? 0 : SPEED * (Math.abs(error) > 0.6 ? 0.5 : 1)
        drive.throttle = Math.max(-1, Math.min(1, (wanted - speed) * 0.6))
        d.stuck = speed < 0.3 ? d.stuck + dt : 0 // arrêtée trop longtemps (même derrière un obstacle) : elle réapparaît ailleurs
        if (d.stuck > 5) respawn(d)
        car.update(drive, dt)
      }
    },
  }
}
