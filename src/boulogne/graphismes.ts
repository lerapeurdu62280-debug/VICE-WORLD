// Rendu : ciel avec nuages, soleil, reflets, brume, occlusion ambiante, tone mapping, eau et niveaux de qualité.
import * as THREE from 'three'
import { Sky } from 'three/addons/objects/Sky.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'

export const QUALITIES = {
  faible: { label: 'Faible', pixels: 0.8, samples: 0, shadow: 0, live: false, ao: false, near: 400, far: 700, detail: 90, hd: 80 },
  moyen: { label: 'Moyen', pixels: 1, samples: 4, shadow: 2048, live: false, ao: false, near: 650, far: 1100, detail: 170, hd: 100 },
  eleve: { label: 'Élevé', pixels: 1, samples: 4, shadow: 2048, live: true, ao: true, near: 700, far: 1300, detail: 200, hd: 115 },
  ultra: { label: 'Ultra', pixels: 1.25, samples: 4, shadow: 4096, live: true, ao: true, near: 900, far: 1700, detail: 280, hd: 135 },
} as const
export type QualityName = keyof typeof QUALITIES

const clock = { value: 0 }
// étalonnage « cinéma » façon GTA IV/V (après tone mapping) : contraste en S, ombres bleu-vert, hautes lumières chaudes, couleurs saturées, vignettage, léger grain
const GRADE = {
  uniforms: { tDiffuse: { value: null }, time: clock },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float time; varying vec2 vUv;
    void main() {
      vec2 d = vUv - 0.5;
      float ca = dot(d, d) * 0.004; // aberration chromatique de lentille, sur les bords seulement
      vec3 c = vec3(texture2D(tDiffuse, vUv + d * ca).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - d * ca).b);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, 1.08);
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.45);
      c += (vec3(-0.004, 0.0, 0.004) * (1.0 - l) + vec3(0.022, 0.01, -0.016) * l) * 0.9;
      c *= 1.0 - dot(d, d) * 0.85;
      c += (fract(sin(dot(vUv * 1000.0 + fract(time), vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.018;
      gl_FragColor = vec4(c, 1.0);
    }`,
}

export const dayGlow: Array<{ emissiveIntensity: number }> = [] // matériaux éclaircis le jour seulement (pierre crème) : ils ne doivent pas luire la nuit
export const wet = { value: 0 } // 0 sec, 1 grosse pluie : flaques sur les surfaces horizontales
export const night = { value: 0 } // 0 le jour, 1 la nuit : fenêtres, lampadaires, enseignes
const NOISE = `
  float viceHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); } // sans sin() : reste net aux grandes coordonnées du monde
  float viceNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(viceHash(i), viceHash(i + vec2(1, 0)), f.x), mix(viceHash(i + vec2(0, 1)), viceHash(i + vec2(1, 1)), f.x), f.y); }`

function patch(material: THREE.Material, key: string, fragment: Array<[string, string]>, uniforms: Record<string, THREE.IUniform> = {}) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.uniforms.viceTime = clock
    shader.uniforms.viceNight = night
    shader.uniforms.viceWet = wet
    shader.vertexShader = 'varying vec3 viceWorld;\n' + shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n viceWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    let code = 'varying vec3 viceWorld;\nuniform float viceTime;\nuniform float viceNight;\nuniform float viceWet;\n' + NOISE + '\n' + shader.fragmentShader
    for (const [chunk, added] of fragment) code = code.replace(chunk, `${chunk}\n${added}`)
    shader.fragmentShader = code
  }
  material.customProgramCacheKey = () => key
}

// salissures et nuances à grande échelle : les textures ne se répètent plus à l'œil
export function weather(material: THREE.Material) {
  patch(material, 'vice-weather', [['#include <map_fragment>', `
    float viceStain = viceNoise(viceWorld.xz * 0.23 + viceWorld.y * 0.31) * 0.6 + viceNoise(viceWorld.xz * 1.7 + viceWorld.y * 2.3) * 0.4;
    float viceAlong = viceWorld.x + viceWorld.z;
    float viceRain = viceNoise(vec2(viceAlong * 2.3, viceWorld.y * 0.12)) * viceNoise(vec2(viceAlong * 0.7 + 9.0, viceWorld.y * 0.05)); // traînées de ruissellement verticales
    // flaques : seulement sur le plat, plus nombreuses quand la pluie forcit ; sombres et lisses comme un miroir
    float vicePuddle = viceWet * step(0.9, abs(normalize(cross(dFdx(viceWorld), dFdy(viceWorld))).y)) * smoothstep(0.62 - 0.2 * viceWet, 0.7 - 0.2 * viceWet, viceNoise(viceWorld.xz * 0.45) * 0.7 + viceNoise(viceWorld.xz * 1.9) * 0.3);
    diffuseColor.rgb *= 1.0 - 0.45 * vicePuddle;
    float viceLow = 0.0; // shortcut: l'altitude du pied de mur n'est pas connue du shader (relief variable) ; éclaboussures/mousse à faire avec un attribut par sommet
    diffuseColor.rgb *= 0.8 + 0.4 * viceStain;
    diffuseColor.rgb *= 1.0 - 0.38 * smoothstep(0.12, 0.4, viceRain);
    float viceWear = viceStain;`], ['#include <roughnessmap_fragment>', 'roughnessFactor = mix(clamp(roughnessFactor * (0.85 + 0.3 * viceWear) + 0.18 * viceLow, 0.05, 1.0), 0.03, vicePuddle);']])
}

// sol des secteurs pilotes : joints, grain, réparations et fissures calculés à l'écran selon la matière (nets de près).
// matières : carte `mat` (indice × 10, ordre de tools/boulogne/sols3.py) ; origin : coin du secteur en mètres
export function soilDetail(material: THREE.Material, mat: THREE.Texture, x: number, z: number, size: number) {
  patch(material, 'vice-soil', [['#include <map_fragment>', `
    int kind = int(texture2D(viceMat, (viceWorld.xz - viceTile.xy) / viceTile.z).r * 25.5 + 0.5);
    vec2 p = viceWorld.xz;
    float px = max(fwidth(p.x), fwidth(p.y));
    float fine = 1.0 - smoothstep(0.02, 0.12, px), near = 1.0 - smoothstep(0.1, 0.6, px);
    float grain = kind == 9 || kind == 13 || kind == 14 ? 0.5 : kind == 10 ? 0.2 : kind == 11 || kind == 12 ? 0.4 : 0.22;
    diffuseColor.rgb *= 1.0 + (viceNoise(p * 28.0) - 0.5) * grain * fine + (viceNoise(p * 4.0) - 0.5) * grain * 0.6 * near + (viceNoise(p * 0.45) - 0.5) * 0.14;
    { // la photo aérienne rend les trottoirs orangés : granit et béton sont gris. Teintes orangées seulement (l'herbe, jaune-vert, n'est pas touchée)
      vec3 sc = diffuseColor.rgb; float lum = dot(sc, vec3(0.33));
      float orange = smoothstep(1.06, 1.2, sc.r / max(sc.g, 0.001)) * step(sc.b, sc.g);
      float paved = kind == 3 || kind == 4 || kind == 6 ? 1.0 : 0.0;
      diffuseColor.rgb = mix(sc, vec3(lum) * vec3(1.04, 1.0, 0.94), max(orange * 0.6, paved * 0.7));
    }
    if (kind == 2) diffuseColor.rgb *= 0.78; // trottoir estimé : enrobé sans joints, comme sur les photos
    // joints : taille du bloc en mètres (pavés, dalles, trottoir, quai, béton, bordure, ponton)
    vec2 cell = kind == 3 ? vec2(0.16, 0.12) : kind == 4 ? vec2(0.6, 0.4) : kind == 6 ? vec2(0.9, 0.5) : kind == 5 ? vec2(4.0, 4.0) : kind == 16 ? vec2(1.0, 0.18) : kind == 18 ? vec2(3.0, 0.18) : vec2(0.0);
    if (cell.x > 0.0) {
      vec2 q = p / cell; q.x += mod(floor(q.y), 2.0) * 0.5;
      vec2 edge = min(fract(q), 1.0 - fract(q)) * cell;
      float shown = 1.0 - smoothstep(cell.y * 0.15, cell.y * 0.6, px);
      diffuseColor.rgb *= 1.0 - 0.38 * shown * (1.0 - smoothstep(0.008, 0.008 + px, min(edge.x, edge.y)));
      diffuseColor.rgb *= 1.0 + (viceHash(floor(q)) - 0.5) * 0.2 * shown;
    }
    // réparations et fissures : chaussée, parking, zone commerciale, béton
    if (kind == 1 || kind == 7 || kind == 8 || kind == 5) {
      vec2 patchCell = floor(p / vec2(3.0, 2.0));
      if (viceHash(patchCell) > 0.94) diffuseColor.rgb *= 0.84;
      float crack = abs(viceNoise(p * 0.7) - 0.5) + abs(viceNoise(p * 3.0) - 0.5) * 0.15;
      diffuseColor.rgb *= 1.0 - 0.3 * near * step(0.62, viceNoise(p * 0.09)) * (1.0 - smoothstep(0.008, 0.02, crack));
    }`], ['#include <normal_fragment_maps>', WAVES]], { viceMat: { value: mat }, viceTile: { value: new THREE.Vector3(x, z, size) } })
  material.onBeforeCompile = ((compile) => (shader: Parameters<typeof compile>[0], renderer: THREE.WebGLRenderer) => {
    compile.call(material, shader, renderer)
    shader.fragmentShader = 'uniform sampler2D viceMat;\nuniform vec3 viceTile;\n' + shader.fragmentShader
  })(material.onBeforeCompile)
}

// vrai sol des secteurs sans relevé : brins d'herbe, touffes, zones sèches et terre à l'échelle du mètre, fondus avec la distance (pas de scintillement) ; l'eau garde ses vaguelettes
export function ground(material: THREE.Material) {
  patch(material, 'vice-ground', [['#include <map_fragment>', `
    vec2 gp = viceWorld.xz;
    float gpx = max(fwidth(gp.x), fwidth(gp.y));
    float gFine = 1.0 - smoothstep(0.03, 0.2, gpx), gMid = 1.0 - smoothstep(0.3, 1.5, gpx);
    float gWater = step(diffuseColor.r + 0.02, diffuseColor.b);
    float gGrass = smoothstep(0.0, 0.06, diffuseColor.g - max(diffuseColor.r, diffuseColor.b) * 0.97);
    float blade = viceNoise(gp * 55.0) * 0.6 + viceNoise(gp * 23.0 + 7.0) * 0.4;
    float tuft = viceNoise(gp * 5.5), patchy = viceNoise(gp * 0.7), dry = smoothstep(0.55, 0.78, viceNoise(gp * 0.11 + 3.0));
    vec3 gc = diffuseColor.rgb;
    gc *= 1.0 + (blade - 0.5) * 0.55 * gFine + (tuft - 0.5) * 0.4 * gMid + (patchy - 0.5) * 0.3;
    gc = mix(gc, vec3(dot(gc, vec3(0.33)) * 1.25, dot(gc, vec3(0.33)) * 1.05, dot(gc, vec3(0.33)) * 0.62), dry * 0.2 * gGrass);
    float lawn = gGrass * (1.0 - gWater);
    gc = mix(gc, vec3(0.2, 0.38, 0.045) * (0.8 + blade * 0.35 + tuft * 0.25), lawn * 0.7); // pelouse d'un vert vif (couleur en espace linéaire)
    gc *= vec3(1.08, 1.0, 0.9); // la lumière du jeu est bleutée : la photo aérienne retrouve ses gris chauds d'enrobé et de gravier
    gc = mix(gc, vec3(dot(gc, vec3(0.33))) * vec3(1.04, 1.0, 0.95), smoothstep(1.05, 1.2, gc.r / max(gc.g, 0.001)) * step(gc.b, gc.g) * (1.0 - lawn) * 0.6); // trottoirs et dalles de la photo : gris, pas orange
    diffuseColor.rgb = mix(gc, diffuseColor.rgb, gWater);`], ['#include <normal_fragment_maps>', WAVES + `
    // relief : micro-bosses de l'herbe et grain de l'enrobé, lus par la lumière (s'estompent avec la distance)
    if (gWater < 0.5) {
      vec2 bp = viceWorld.xz;
      float bf = 1.0 - smoothstep(0.04, 0.25, max(fwidth(bp.x), fwidth(bp.y))), bm = 1.0 - smoothstep(0.4, 2.5, max(fwidth(bp.x), fwidth(bp.y)));
      float e = 0.03;
      float h0 = viceNoise(bp * 38.0) * 0.5 + viceNoise(bp * 11.0) * 0.8;
      float hx = viceNoise((bp + vec2(e, 0.0)) * 38.0) * 0.5 + viceNoise((bp + vec2(e, 0.0)) * 11.0) * 0.8;
      float hz = viceNoise((bp + vec2(0.0, e)) * 38.0) * 0.5 + viceNoise((bp + vec2(0.0, e)) * 11.0) * 0.8;
      float m0 = viceNoise(bp * 2.1), mx = viceNoise((bp + vec2(0.3, 0.0)) * 2.1), mz = viceNoise((bp + vec2(0.0, 0.3)) * 2.1);
      vec2 grad = vec2(hx - h0, hz - h0) / e * 0.035 * bf + vec2(mx - m0, mz - m0) / 0.3 * 0.16 * bm;
      normal = normalize(normal + (viewMatrix * vec4(-grad.x, 0.0, -grad.y, 0.0)).xyz);
    }`]])
}

// eau : là où la rugosité est très faible, des vaguelettes animées renvoient le ciel
export function water(material: THREE.Material) {
  patch(material, 'vice-water', [['#include <normal_fragment_maps>', WAVES]])
}
const WAVES = `
    if (roughnessFactor < 0.3) {
      vec2 p = viceWorld.xz;
      vec2 wave = vec2(viceNoise(p * 0.35 + viceTime * 0.5) - viceNoise(p * 0.9 - viceTime * 0.7), viceNoise(p.yx * 0.4 - viceTime * 0.4) - viceNoise(p.yx * 1.1 + viceTime * 0.6));
      normal = normalize(normal + (viewMatrix * vec4(wave.x * 0.22, 0.0, wave.y * 0.22, 0.0)).xyz);
    }`

// une fenêtre sur trois environ s'éclaire, avec des teintes différentes ; jamais toutes
export function litWindows(material: THREE.Material) {
  patch(material, 'vice-windows', [['#include <emissivemap_fragment>', `
    float viceRoom = viceHash(floor(viceWorld.xz * 0.47) + floor(viceWorld.y * 0.34) * 17.0);
    // intérieur sombre, un tiers des pièces avec un rideau crème : la vitre n'est plus un aplat blanc
    float viceDay = 1.0 - viceNight;
    float viceTint = viceHash(floor(viceWorld.xz * 0.47) + floor(viceWorld.y * 0.34) * 17.0 + 5.0);
    vec3 viceInterior = diffuseColor.rgb * (0.12 + 0.2 * viceTint) * mix(vec3(0.85, 0.95, 1.05), vec3(1.0, 0.95, 0.82), viceTint); // intérieur sombre : c'est le reflet qui fait la vitre
    diffuseColor.rgb = mix(viceInterior, vec3(0.62, 0.55, 0.43) * (0.5 + 0.5 * viceRoom), step(viceRoom, 0.34) * viceDay);
    // reflet : façade d'en face en bas, ciel en haut, plus net de biais (Fresnel) ; une trace diagonale propre à chaque vitre
    vec3 viceView = normalize(vViewPosition);
    vec3 viceRefl = inverseTransformDirection(reflect(-viceView, normal), viewMatrix);
    float viceFresnel = 0.06 + 0.94 * pow(1.0 - clamp(dot(normal, viceView), 0.0, 1.0), 4.0);
    vec3 viceSky = mix(vec3(0.3, 0.29, 0.28) * (0.8 + 0.4 * viceTint), mix(vec3(0.72, 0.8, 0.9), vec3(0.4, 0.58, 0.85), smoothstep(0.2, 0.9, viceRefl.y)), smoothstep(-0.02, 0.3, viceRefl.y));
    float viceStreak = smoothstep(0.0, 0.1, abs(fract(viceWorld.x * 0.9 + viceWorld.z * 0.9 + viceWorld.y * 0.7 + viceTint * 3.0) - 0.5) - 0.38) ;
    totalEmissiveRadiance += viceDay * viceSky * (0.18 + 0.9 * viceFresnel) * (1.0 + 0.5 * (1.0 - viceStreak));
    totalEmissiveRadiance += viceNight * step(0.66, viceRoom) * mix(vec3(1.0, 0.62, 0.28), vec3(0.85, 0.9, 1.0), step(0.93, viceRoom)) * (viceRoom * 1.9 - 0.7);`]])
}
// luit à la nuit tombée (lampes, enseignes)
export function glow(material: THREE.Material, key: string, light: string) {
  patch(material, key, [['#include <emissivemap_fragment>', `totalEmissiveRadiance += viceNight * ${light};`]])
}

export function createGraphics(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, name: QualityName) {
  let q: typeof QUALITIES[QualityName] = QUALITIES[name]
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.72 // plein jour comme sur les photos : l'ancien 0,55 donnait un monde sombre
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false

  const sky = new Sky()
  sky.scale.setScalar(10000)
  sky.userData.noAO = true
  const u = sky.material.uniforms
  u.turbidity!.value = 5
  u.rayleigh!.value = 1.1
  u.mieCoefficient!.value = 0.004
  u.mieDirectionalG!.value = 0.8
  u.cloudCoverage!.value = 0.45
  u.cloudDensity!.value = 0.55
  u.cloudElevation!.value = 0.55
  scene.add(sky)
  const fog = new THREE.Fog('#cdd0d2', 70, 1400) // brume dès 70 m : perspective atmosphérique
  scene.fog = fog
  const sun = new THREE.DirectionalLight('#fff0dc', 4.2)
  const fill = new THREE.HemisphereLight('#eeece8', '#7a6a55', 0.9)
  scene.add(sun, sun.target, fill)
  Object.assign(sun.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, near: 50, far: 700 })
  sun.shadow.radius = 3 // bord adouci
  sun.shadow.bias = -0.0003
  sun.shadow.normalBias = 0.45

  // position du soleil : ciel, lumière et reflets suivent (point d'entrée d'un futur cycle jour/nuit)
  const direction = new THREE.Vector3()
  const pmrem = new THREE.PMREMGenerator(renderer)
  function setSun(elevation: number, azimuth: number) {
    direction.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth))
    u.sunPosition!.value.copy(direction)
    const reflected = new THREE.Scene()
    const copy = sky.clone()
    const floor = new THREE.Mesh(new THREE.CircleGeometry(400, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#4d453a' }))
    floor.position.y = -3
    reflected.add(copy, floor)
    // silhouettes de maisons : vitres et carrosseries reflètent une rue, pas seulement le ciel
    const block = new THREE.BoxGeometry(1, 1, 1)
    const tones = ['#7c4a3c', '#b3a68f', '#5d5a57', '#8d6a55'].map((color) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(Math.max(0.05, Math.min(1, elevation / 20))) }))
    for (let i = 0; i < 40; i++) {
      const a = i / 40 * Math.PI * 2, h = 5 + (i * 7 % 11)
      const house = new THREE.Mesh(block, tones[i % tones.length]!)
      house.position.set(Math.cos(a) * 40, h / 2 - 3, Math.sin(a) * 40)
      house.scale.set(5.5, h, 5.5)
      reflected.add(house)
    }
    u.showSunDisc!.value = 0
    scene.environment?.dispose()
    scene.environment = pmrem.fromScene(reflected, 0.02, 0.1, 20000).texture
    u.showSunDisc!.value = 1
    floor.geometry.dispose()
    floor.material.dispose()
    block.dispose()
    for (const tone of tones) tone.dispose()
  }
  // temps de pluie (0 à 1) : ciel couvert et gris, soleil voilé
  let sunBase = 4.2, rainy = 0
  function setRain(level: number) {
    wet.value = level
    rainy = level
    u.cloudCoverage!.value = 0.45 + 0.5 * level
    u.cloudDensity!.value = 0.55 + 0.4 * level
    u.rayleigh!.value = 1.1 - 0.35 * level
    u.turbidity!.value = 5 + 2 * level
    sun.intensity = sunBase * (1 - 0.65 * level)
  }
  // heure solaire (0 à 24) : lever vers 6 h, coucher vers 20 h ; la nuit reste bleutée et lisible
  function setHour(hour: number) {
    const day = Math.max(0, Math.sin((hour - 6) / 14 * Math.PI)), dark = hour < 6 || hour > 20
    const elevation = dark ? -6 : 2 + 46 * day
    setSun(elevation, 90 - (hour - 6) / 14 * 180 + 90)
    const warm = Math.min(1, day * 2)
    sun.color.set('#ff9a55').lerp(new THREE.Color('#fff0dc'), warm)
    sunBase = dark ? 0 : 1 + 3.2 * warm
    sun.intensity = sunBase * (1 - 0.65 * rainy)
    fill.intensity = dark ? 1.6 : 0.4 + 0.5 * warm
    if (dark) fill.color.set('#8f9cc0'); else fill.color.set('#eeece8')
    fog.color.set('#141b28').lerp(new THREE.Color('#cdd0d2'), dark ? 0 : Math.min(1, 0.3 + warm))
    scene.environmentIntensity = dark ? 0.5 : 0.45
    night.value = dark ? 1 : Math.max(0, 1 - day * 3)
    for (const m of dayGlow) m.emissiveIntensity = 0.32 * (1 - night.value)
    renderer.shadowMap.needsUpdate = true
  }
  setSun(34, 140) // fin de matinée, sud-est
  scene.environmentIntensity = 0.45

  let composer: EffectComposer
  let passes: Array<{ dispose(): void }> = []
  const resize = () => {
    renderer.setSize(innerWidth, innerHeight)
    composer.setPixelRatio(renderer.getPixelRatio())
    composer.setSize(innerWidth, innerHeight)
  }
  // applique un niveau de qualité sans recharger la page
  function apply(next: QualityName) {
    q = QUALITIES[next]
    renderer.setPixelRatio(Math.min(devicePixelRatio * q.pixels, 1.5))
    const shadows = q.shadow > 0
    if (renderer.shadowMap.enabled !== shadows) {
      renderer.shadowMap.enabled = shadows
      scene.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const one of [m].flat()) one.needsUpdate = true })
    }
    sun.castShadow = shadows
    sun.shadow.mapSize.setScalar(q.shadow || 512)
    sun.shadow.map?.dispose()
    sun.shadow.map = null
    renderer.shadowMap.needsUpdate = true
    fog.far = q.far * 1.25

    for (const pass of passes) pass.dispose()
    composer?.renderTarget1.dispose()
    composer?.renderTarget2.dispose()
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: q.samples }))
    passes = [new RenderPass(scene, camera)]
    if (q.ao) {
      const ao = new GTAOPass(scene, camera, innerWidth, innerHeight)
      ao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1, thickness: 1.5, scale: 1, samples: 8 })
      ao.blendIntensity = 0.9
      // calculée à demi-définition
      const full = ao.setSize.bind(ao)
      ao.setSize = (w: number, h: number) => full(Math.ceil(w / 2), Math.ceil(h / 2))
      // le ciel et les feuillages la fausseraient ; au-delà de 90 m elle ne se voit pas : on ne redessine pas la ville
      const draw = ao.render.bind(ao)
      ao.render = (...args: Parameters<typeof draw>) => {
        const hidden: THREE.Object3D[] = [], far = camera.far
        scene.traverseVisible((o) => { if (o.userData.noAO) hidden.push(o) })
        for (const o of hidden) o.visible = false
        camera.far = 90
        camera.updateProjectionMatrix()
        draw(...args)
        camera.far = far
        camera.updateProjectionMatrix()
        for (const o of hidden) o.visible = true
      }
      passes.push(ao)
    }
    passes.push(new OutputPass())
    if (name !== 'faible') passes.push(new ShaderPass(GRADE))
    for (const pass of passes) composer.addPass(pass as RenderPass)
    resize()
  }
  apply(name)
  renderer.info.autoReset = false

  const right = new THREE.Vector3(), up = new THREE.Vector3(), centre = new THREE.Vector3()
  let frame = 0
  return {
    get quality() { return q }, sun, setSun, setHour, setRain, resize, apply,
    follow(position: THREE.Vector3) {
      sky.position.set(position.x, 0, position.z) // sinon le ciel est noir à plus de 5 km du centre
      // le centre des ombres avance par pas d'un point d'ombre : les bords ne scintillent plus
      const texel = 180 / (q.shadow || 512)
      right.set(0, 1, 0).cross(direction).normalize()
      up.copy(direction).cross(right)
      centre.set(position.x, 30, position.z)
      const x = centre.dot(right), y = centre.dot(up)
      centre.addScaledVector(right, Math.round(x / texel) * texel - x).addScaledVector(up, Math.round(y / texel) * texel - y)
      sun.target.position.copy(centre)
      sun.position.copy(centre).addScaledVector(direction, 260)
    },
    render(time: number) {
      clock.value = time
      u.time!.value = time
      if (q.live && ++frame % 2 === 0) renderer.shadowMap.needsUpdate = true // ombres mobiles une image sur deux
      renderer.info.reset()
      composer.render()
    },
  }
}
