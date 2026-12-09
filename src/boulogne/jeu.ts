import { createSounds } from '../sons'
// Mode jeu : le personnage et les commandes du quartier d'origine, sur le sol et les obstacles de Boulogne.
import * as THREE from 'three'
import { carHitsCar, pushOutOfCar } from '../collision'
import { MovementInput } from '../controls'
import { Player } from '../player'
import { createRig, place, type Blocks } from './camera'
import { createCars } from './voitures'
import { createPassants } from './passants'
import type { World } from './monde'
import type { createDistrict } from './hd'

export const SPAWN = { x: 401.4, z: 27.4, heading: 2.02 } // trottoir de 3,6 m, façades des deux côtés, 20 m dégagés devant
const RADIUS = 0.38 // même gabarit que dans le quartier d'origine

type District = Awaited<ReturnType<typeof createDistrict>>

export function createGame(scene: THREE.Scene, camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement, live: () => boolean, ground: World, limits: [number, number, number, number]) {
  const player = new Player(scene)
  const input = new MovementInput(canvas)
  player.setPose(new THREE.Vector3(SPAWN.x, 0, SPAWN.z), SPAWN.heading)
  player.root.visible = false
  camera.near = 0.2
  camera.updateProjectionMatrix()
  camera.position.set(SPAWN.x, 80, SPAWN.z) // le secteur se charge autour du point d'apparition
  let yaw = SPAWN.heading, pitch = 0.24, pivotY = 0
  const rig = createRig(), carRig = createRig(7.5)
  const passants = createPassants(scene, ground)
  let cars = [] as unknown as ReturnType<typeof createCars>
  let driven: (typeof cars)[number] | null = null
  let idle = 0 // temps sans toucher à la souris
  let shade: boolean | null = null
  const casters: THREE.Object3D[] = []
  let started = false
  const drive = { throttle: 0, steer: 0, handbrake: false }
  const sounds = createSounds()
  const heard = new THREE.Vector3()
  const speedometer = document.createElement('div')
  speedometer.style.cssText = 'position:fixed;right:20px;bottom:20px;padding:12px 20px;border-radius:12px;background:rgba(10,25,35,.85);color:#fff;text-align:center;font:700 14px system-ui;min-width:120px'
  document.body.append(speedometer)
  const direction = new THREE.Vector3(), look = new THREE.Vector2(), pivot = new THREE.Vector3()

  function update(dt: number, start: District | undefined) {
    input.consumeLook(look, dt)
    yaw -= look.x
    idle = look.lengthSq() > 0 ? 0 : idle + dt
    pitch = THREE.MathUtils.clamp(pitch + look.y, -0.2, 1.1)
    const jumping = input.consumeJump()
    if (cars.length && shade !== live()) {
      // ombres mobiles seulement quand elles sont recalculées en continu
      shade = live()
      player.setShadows(shade)
      if (!casters.length) for (const car of cars) car.root.traverse((o) => { if (o.castShadow) casters.push(o) })
      for (const o of casters) o.castShadow = shade
    }
    if (!started) {
      if (!start) return
      started = true
      player.root.visible = true
      player.ground = ground.height
      player.bounds = limits
      pivotY = ground.height(SPAWN.x, SPAWN.z)
      cars = createCars(scene, start, ground, SPAWN, limits)
    }
    // le sol sous les pieds n'est pas encore chargé : on attend
    if (!ground.own(player.position.x, player.position.z)) {
      camera.position.set(player.position.x, 80, player.position.z) // le chargement suit la caméra
      return
    }
    if (!location.search.includes("sanspassants")) passants.update(dt, player.position)
    if (!location.search.includes("sansia")) cars.traffic?.update(dt, driven, player.position, passants.positions())
    // E : monter ou descendre
    const close = cars.find((car) => car.canEnter(player.position))
    if (input.consumeInteract()) {
      if (driven) {
        const exit = driven.getExitPosition() ?? (Math.abs(driven.speedKmh) < 5.4 ? behind(driven, ground) : null)
        if (exit) {
          player.setPose(exit.setY(0), driven.heading)
          player.root.visible = true
          driven = null
          pivotY = ground.height(exit.x, exit.z)
        }
      } else if (close) {
        driven = close
        player.root.visible = false
        yaw = close.heading
      }
    }

    if (driven) {
      input.getDriveInput(drive)
      driven.update(drive, dt)
      player.position.copy(driven.position)
      // sans la souris, la caméra revient derrière la voiture
      if (idle > 1.2 && Math.abs(driven.speedKmh) > 4) yaw += Math.atan2(Math.sin(driven.heading - yaw), Math.cos(driven.heading - yaw)) * (1 - Math.exp(-dt * 2.5))
    } else {
      const before = { x: player.position.x, z: player.position.z }
      player.update(input.getDirection(direction, yaw), dt, input.isSprinting(), jumping)
      const to = ground.move(before, player.position.x - before.x, player.position.z - before.z, RADIUS)
      for (const car of cars) pushOutOfCar(to, RADIUS, car.box())
      player.position.x = to.x
      player.position.z = to.z
    }
    const to = { x: player.position.x, z: player.position.z }
    speedometer.innerHTML = driven
      ? `<span style="font-size:38px">${Math.round(Math.abs(driven.speedKmh))}</span> km/h${driven.sim ? ` · ${driven.speedKmh < -0.5 ? 'R' : driven.sim.s.gear} · NOUVELLE PHYSIQUE` : ''}<br><small>${driven.speedKmh < -0.5 ? 'MARCHE ARRIÈRE' : 'E · descendre · Espace : frein à main'}</small>`
      : close ? 'E · MONTER EN VOITURE' : ''
    speedometer.style.display = driven || close ? '' : 'none'

    // pivot de la caméra : la hauteur est lissée pour que les bordures ne la fassent pas trembler
    const height = driven ? driven.position.y : player.position.y
    pivotY += (height - pivotY) * (1 - Math.exp(-dt * 12))
    pivot.set(to.x, pivotY + (driven ? 1.9 : 1.6), to.z)
    // ce qui cache la vue autour du personnage : bâtiments, sol, troncs, feuillages et voitures garées
    const trees = ground.trees(to.x, to.z, 9)
    const parked = ground.parked(to.x, to.z, 8)
    const blocks: Blocks = (x, y, z, distance) => ground.wall(x, z, 0.25) || y < ground.height(x, z) + 0.3
      || parked.some((c) => y < c.y + 1.7 && (c.x - x) ** 2 + (c.z - z) ** 2 < 1.4)
      || trees.some((t) => {
        const flat = (t.x - x) ** 2 + (t.z - z) ** 2
        return flat < (0.2 * t.size + 0.15) ** 2 || distance > 1 && flat + (y - t.y - 4.2 * t.size) ** 2 < (1.7 * t.size) ** 2
      })
    const around: Blocks = (x, y, z, distance) => blocks(x, y, z, distance) || cars.some((car) => car !== driven && y < car.position.y + 1.7 && Math.hypot(car.position.x - x, car.position.z - z) < 1.3)
    const eye = place(driven ? carRig : rig, around, pivot.x, pivot.y, pivot.z, yaw, pitch, dt)
    camera.position.set(eye.x, eye.y, eye.z)
    camera.lookAt(pivot)
    // à la vitesse, le champ s'élargit un peu ; en virage la vue penche à peine
    const fov = 60 + (driven?.sim ? Math.min(12, Math.abs(driven.speedKmh) / 12) : 0)
    if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * (1 - Math.exp(-dt * 4)); camera.updateProjectionMatrix() }
    if (driven?.sim) camera.rotateZ(THREE.MathUtils.clamp(-driven.sim.s.ay * 0.0022, -0.025, 0.025))
    sounds.update(driven ? listen(driven, ground) : null, dt)
    // seulement s'il n'y a vraiment aucune place, pour ne pas voir l'intérieur du personnage
    for (const child of player.root.children) child.visible = rig.arm > 0.6
    if (driven) player.root.visible = false
  }
  // ce que le moteur sonore doit savoir de la voiture conduite
  function listen(car: (typeof cars)[number], ground: World) {
    const s = car.sim?.s, kmh = Math.abs(car.speedKmh)
    heard.copy(car.position).applyMatrix4(camera.matrixWorldInverse)
    const braking = drive.throttle * car.speedKmh < 0 && kmh > 25
    const slip = !s || kmh < 8 ? (s?.spin ? 0.5 : 0) : Math.max(Math.abs(s.drift) * 2.5 - 0.25, s.spin ? 0.5 : 0, s.locked ? 0.7 : 0, braking && s.ax < -6 ? 0.45 : 0)
    return {
      style: car.style, rpm: s?.rpm ?? 900 + (kmh % 40) * 110 + kmh * 12, gear: s?.gear ?? 1, shifting: (s?.shift ?? 0) > 0, throttle: braking ? 0 : drive.throttle, kmh,
      slip: Math.min(1, Math.max(0, slip)), rough: !ground.drivable(car.position.x, car.position.z), distance: camera.position.distanceTo(car.position), pan: heard.x / 8,
    }
  }
  // quand les deux portières sont bloquées (rue étroite), on sort par l'arrière ou l'avant
  function behind(car: (typeof cars)[number], ground: World) {
    for (const d of [-3.4, 3.4]) {
      const x = car.position.x - Math.sin(car.heading) * d, z = car.position.z - Math.cos(car.heading) * d
      if (!ground.blocked(x, z, 0.4) && !cars.some((other) => other !== car && carHitsCar({ x, z, heading: 0, hw: 0.4, hl: 0.4 }, other.box()))) return new THREE.Vector3(x, 0, z)
    }
    return null
  }
  return { update, sounds, player, look(value: number) { yaw = value }, get arm() { return driven ? carRig.arm : rig.arm }, get driven() { return driven }, get cars() { return cars } }
}
