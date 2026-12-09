// Voitures conduisibles : la voiture de Palm Bay (Vehicle), posée sur le sol et les obstacles de Boulogne.
import * as THREE from 'three'
import { carHitsCar, carHitsSolid, type CarBox } from '../collision'
import { Vehicle } from '../vehicle'
import { createDrive, SPECS } from '../physique'
import { baseStyle, type CarStyle } from '../car-model'
import type { createDistrict } from './hd'
import type { World } from './monde'
import { frame } from './rues'
import { createCirculation } from './circulation'

type District = Awaited<ReturnType<typeof createDistrict>>
const STYLES: CarStyle[] = ['sport', 'sedan', 'compact', 'suv', 'wagon', 'van', 'sedan2', 'compact2', 'suv2', 'sedan3', 'compact3', 'suv3', 'suv4']
const PAINTS = ['#8f1d22', '#1f4f8f', '#d9dcde', '#0a0a0a', '#25282c', '#c8a13a', '#3f5a45', '#7a7f86']

export function createCars(scene: THREE.Scene, district: District, ground: World, spawn: { x: number; z: number; heading: number }, bounds: [number, number, number, number]) {
  const cars: Vehicle[] = []
  // points du pourtour (tous les 40 cm) dans un mur ou dans l'eau
  const walls = (box: CarBox) => {
    const c = Math.cos(box.heading), s = Math.sin(box.heading)
    let count = 0
    for (let u = -1; u <= 1.001; u += 0.2) for (const [x, z] of [[box.hw, u * box.hl], [-box.hw, u * box.hl], [u * box.hw, box.hl], [u * box.hw, -box.hl]]) {
      const px = box.x + x! * c + z! * s, pz = box.z - x! * s + z! * c
      if (ground.wall(px, pz, 0.05) || ground.water(px, pz)) count++
    }
    return count
  }
  const posts = (box: CarBox) => ground.near(box.x, box.z, 4).filter(([x, z, r]) => carHitsSolid(box, { x, z, r, hx: r, hz: r })).length

  const add = (x: number, z: number, heading: number) => {
    const world = {
      // on roule partout (trottoirs, herbe) ; murs, eau, poteaux et voitures arrêtent.
      // bloqué si la nouvelle position touche plus de choses que l'ancienne : on peut toujours se dégager
      carBlocked: (next: CarBox, from: CarBox) => walls(next) > walls(from) || posts(next) > posts(from)
        || cars.some((other) => other !== car && carHitsCar(next, other.box()) && !carHitsCar(from, other.box())),
      circleBlocked: (px: number, pz: number, radius: number) => ground.blocked(px, pz, radius) !== null
        || cars.some((other) => other !== car && Math.hypot(other.position.x - px, other.position.z - pz) < 1.6),
    }
    const car: Vehicle = new Vehicle(scene, world, STYLES[cars.length % STYLES.length]!, PAINTS[cars.length % PAINTS.length]!)
    car.bounds = bounds
    car.slide = true
    car.agile = true
    car.ground = ground.height
    car.surface = (px, pz) => ground.drivable(px, pz) ? 1 : 0.72
    // &conduite=ancienne dans l'adresse pour comparer avec l'ancienne conduite
    if (!(globalThis.location?.search ?? '').includes('conduite=ancienne')) car.sim = createDrive(SPECS[baseStyle(STYLES[cars.length % STYLES.length]!)])
    car.place(x, z, heading)
    cars.push(car)
    return car
  }

  // la première voiture est garée au bord de la rue, à quelques mètres devant le point d'apparition
  const ahead = { x: spawn.x - Math.sin(spawn.heading) * 7, z: spawn.z - Math.cos(spawn.heading) * 7 }
  let first: { x: number; z: number; heading: number; d: number } | null = null
  for (const road of district.net.roads) for (let s = 3; s < road.length - 3; s += 1) {
    const f = frame(road, s), d = Math.hypot(f.x - ahead.x, f.z - ahead.z)
    if (road.kind.startsWith('Route à') && (!first || d < first.d)) first = { x: f.x - f.dz * (road.w / 2 - 1.1), z: f.z + f.dx * (road.w / 2 - 1.1), d, heading: Math.atan2(-f.dx, -f.dz) + (road.oneway < 0 ? Math.PI : 0) }
  }
  if (first) add(first.x, first.z, first.heading)
  // les autres occupent de vraies places de stationnement (retirées du décor fixe)
  for (const spot of district.reserved) add(spot.x, spot.z, spot.angle - Math.PI / 2)
  return Object.assign(cars, { traffic: createCirculation(district.net.roads, cars, add, spawn) })
}
