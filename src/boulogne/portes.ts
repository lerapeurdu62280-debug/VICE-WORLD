// Porte animée : un vantail posé sur la porte peinte de la façade, qui s'ouvre vers la rue sur un fond de couloir sombre.
import * as THREE from 'three'
import type { Door } from './batiments'

const OPEN = (100 * Math.PI) / 180, DURATION = 0.9
const hall = new THREE.MeshStandardMaterial({ color: '#120e0b', roughness: 1 })

export function createDoor(scene: THREE.Scene, door: Door) {
  const leafMaterial = new THREE.MeshStandardMaterial({ color: door.color, roughness: 0.6 })
  const leafGeometry = new THREE.BoxGeometry(1, door.h, 0.05).translate(0.5, 0, 0) // charnière sur le bord gauche
  const leaf = new THREE.Group(), panel = new THREE.Mesh(leafGeometry, leafMaterial)
  leaf.add(panel)
  const back = new THREE.Mesh(new THREE.BoxGeometry(1, door.h, 0.01), hall)
  // repère de la façade : x suit le mur, z entre dans le mur (la rue est à -z)
  const place = (object: THREE.Object3D, along: number, out: number) => {
    object.position.set(door.x + door.tx * along + door.nx * out, door.y + door.h / 2, door.z + door.tz * along + door.nz * out)
    object.rotation.y = door.angle
  }
  place(leaf, -0.5, 0.075)
  place(back, 0, 0.065)
  scene.add(leaf, back)
  let amount = 0, target = 0
  return {
    open(value: boolean) { target = value ? 1 : 0 },
    get amount() { return amount },
    update(dt: number) {
      amount += Math.max(-dt / DURATION, Math.min(dt / DURATION, target - amount))
      leaf.rotation.y = door.angle + OPEN * amount
    },
    dispose() { scene.remove(leaf, back); leafGeometry.dispose(); back.geometry.dispose(); leafMaterial.dispose() },
  }
}
