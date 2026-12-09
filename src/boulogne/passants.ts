// Passants de Boulogne : ils marchent hors de la chaussée autour du joueur et se renouvellent en s'éloignant.
import * as THREE from 'three'
import { Character, PEDESTRIAN_AVATARS } from '../characters'
import type { World } from './monde'
import type { Door } from './batiments'
import { createDoor } from './portes'

const COUNT = 16, SPEED = 1.2, RADIUS = 0.35, NEAR = 18, FAR = 85, SHOW = 110
type Visit = { door: Door; actor: ReturnType<typeof createDoor> | null; phase: 'approach' | 'open' | 'enter' | 'inside' | 'exit' | 'close'; t: number }
type Walker = { root: THREE.Group; character: Character; heading: number; pause: number; moving: boolean; visit: Visit | null; cooldown: number }
const FRONT = 1.4 // distance devant la porte où le passant attend qu'elle s'ouvre

export function createPassants(scene: THREE.Scene, ground: World) {
  const walkers: Walker[] = []
  const rng = Math.random
  // praticable : sol chargé, ni mur ni eau, hors chaussée
  const free = (x: number, z: number) => !ground.blocked(x, z, RADIUS) && !ground.own(x, z)!.district.net.onRoad(x, z, -1, 0.3)
  const place = (w: Walker, around: { x: number; z: number }) => {
    for (let i = 0; i < 30; i++) {
      const a = rng() * 6.283, d = NEAR + rng() * (FAR - NEAR - 20)
      const x = around.x + Math.cos(a) * d, z = around.z + Math.sin(a) * d
      if (!ground.own(x, z) || !free(x, z)) continue
      w.root.position.set(x, ground.height(x, z), z)
      w.heading = rng() * 6.283
      return true
    }
    return false
  }
  for (let i = 0; i < COUNT; i++) {
    const root = new THREE.Group()
    root.visible = false
    scene.add(root)
    walkers.push({ root, character: new Character(root, PEDESTRIAN_AVATARS[i % PEDESTRIAN_AVATARS.length]!), heading: 0, pause: 0, moving: false, visit: null, cooldown: 5 + rng() * 30 })
  }

  const face = (w: Walker, dx: number, dz: number, dt: number) => {
    const target = Math.atan2(-dx, -dz), turn = Math.atan2(Math.sin(target - w.root.rotation.y), Math.cos(target - w.root.rotation.y))
    w.root.rotation.y += turn * Math.min(1, dt * 8)
  }
  const goTo = (w: Walker, x: number, z: number, dt: number) => { // vrai à l'arrivée
    const p = w.root.position, dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz)
    if (d < 0.15) return true
    const step = Math.min(d, SPEED * dt)
    p.set(p.x + (dx / d) * step, ground.height(p.x + (dx / d) * step, p.z + (dz / d) * step), p.z + (dz / d) * step)
    face(w, dx, dz, dt)
    w.moving = true
    return false
  }
  const endVisit = (w: Walker) => { w.visit?.actor?.dispose(); w.visit = null; w.cooldown = 25 + rng() * 60; w.root.visible = true }
  // un passant rentre chez lui : il va devant la porte, l'ouvre, entre, la referme, puis ressort plus tard
  const visit = (w: Walker, dt: number) => {
    const v = w.visit!, d = v.door, p = w.root.position
    const front = { x: d.x + d.nx * FRONT, z: d.z + d.nz * FRONT }
    v.t += dt
    w.moving = false
    if (v.phase === 'approach') {
      if (v.t > 15 || !free(front.x, front.z)) return endVisit(w)
      if (goTo(w, front.x, front.z, dt)) { v.phase = 'open'; v.t = 0; v.actor = createDoor(scene, d); v.actor.open(true) }
    } else if (v.phase === 'open') {
      face(w, -d.nx, -d.nz, dt)
      v.actor!.update(dt)
      if (v.actor!.amount >= 1) { v.phase = 'enter'; v.t = 0 }
    } else if (v.phase === 'enter') {
      v.actor!.update(dt)
      if (goTo(w, d.x - d.nx * 0.6, d.z - d.nz * 0.6, dt) || (p.x - d.x) * d.nx + (p.z - d.z) * d.nz < 0.1) { w.root.visible = false; v.actor!.open(false); v.phase = 'inside'; v.t = 0 }
    } else if (v.phase === 'inside') {
      v.actor?.update(dt)
      if (v.actor && v.actor.amount <= 0) { v.actor.dispose(); v.actor = null }
      if (v.t > 8 + (d.x * 7.3 % 10 + 10) % 10) { v.actor = createDoor(scene, d); v.actor.open(true); p.set(d.x - d.nx * 0.5, ground.height(d.x, d.z), d.z - d.nz * 0.5); w.root.visible = true; v.phase = 'exit'; v.t = 0 }
    } else if (v.phase === 'exit') {
      v.actor!.update(dt)
      if (goTo(w, front.x, front.z, dt)) { v.actor!.open(false); v.phase = 'close'; v.t = 0 }
    } else {
      v.actor!.update(dt)
      if (v.actor!.amount <= 0) { w.heading = rng() * 6.283; endVisit(w) }
    }
    if (w.root.visible) w.character.animate(w.moving ? 'walk' : 'idle', w.moving ? SPEED / 1.4 : 1, dt)
  }

  return {
    positions: () => walkers.filter((w) => w.root.visible).map((w) => w.root.position),
    update(dt: number, player: { x: number; z: number }) {
      dt = Math.min(dt, 0.1)
      for (const w of walkers) {
        const p = w.root.position, away = Math.hypot(p.x - player.x, p.z - player.z)
        if (w.visit) {
          if (away > FAR && w.visit.phase !== 'inside') { endVisit(w); w.root.visible = false } // trop loin : on l'abandonne, il réapparaîtra ailleurs
          else { visit(w, dt); continue }
        }
        if ((w.cooldown -= dt) < 0 && w.root.visible && away < 45) {
          const doors = ground.own(p.x, p.z)?.district.doors().filter((d) => Math.hypot(d.x - p.x, d.z - p.z) < 25) ?? []
          const door = doors[Math.floor(rng() * doors.length)]
          if (door) w.visit = { door, actor: null, phase: 'approach', t: 0 }
          else w.cooldown = 8
          if (w.visit) continue
        }
        if ((!w.root.visible || away > FAR) && !place(w, player)) { w.root.visible = false; continue }
        w.root.visible = away < SHOW
        w.moving = false
        if (w.pause > 0) w.pause -= dt
        else if (away > 1.2) {
          const x = p.x + Math.cos(w.heading) * SPEED * dt, z = p.z + Math.sin(w.heading) * SPEED * dt
          if (ground.own(x, z) && free(x, z)) { p.set(x, ground.height(x, z), z); w.moving = true }
          else { w.heading += (rng() < 0.5 ? 1 : -1) * (1.2 + rng() * 1.6); w.pause = rng() * 2.5 } // obstacle : demi-tour, parfois une pause
        }
        w.root.rotation.y += Math.atan2(Math.sin(Math.atan2(-Math.cos(w.heading), -Math.sin(w.heading)) - w.root.rotation.y), Math.cos(Math.atan2(-Math.cos(w.heading), -Math.sin(w.heading)) - w.root.rotation.y)) * Math.min(1, dt * 8)
        if (!w.root.visible) continue
        w.character.setShadows(away < 30)
        w.character.animate(w.moving ? 'walk' : 'idle', w.moving ? SPEED / 1.4 : 1, dt)
      }
    },
  }
}
