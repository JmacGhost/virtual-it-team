// Virtual IT Team — 3D office. Furniture: Kenney Furniture Kit (CC0). People: Kenney Mini Characters (CC0).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// Public demo build (npm run public-demo): there is no server. The page carries a snapshot of the demo company
// in window.VIT_STATIC, the demo buttons play in this browser only, and the test chat is left out.
const STATIC = window.VIT_STATIC || null;
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// ---------- tunables ----------
const S = 2;                 // Kenney furniture scale
const CHAR_H = 1.3;         // character height in world units
const ROOM_D = 6.2;          // zone depth
const CORRIDOR = 2.8;        // open walkway between the rows
const GAP = 2.4;             // open space between zones
const SIDE = 3.2;            // open lane down each side of the building
const DOOR_R = 1.15;         // revolving door radius
const WALK_SPEED = 2.2;
const POD_PITCH = 5.2;         // team floor: distance between desk pods
const POD_DEPTH = 4.6;
const BENCH_SEAT = 0.42, BENCH_BACK = 0.12; // bench seat height and offset behind a sitter
// The characters' sit animation puts the hips at floor level, so a sitter is lifted onto the seat:
// desk and meeting chairs or the town hall benches.
const CHAIR_SCALE = 1.15; // office chairs sized to the characters (seat at about hip height)
const CHAIR_LIFT = 0.32, BENCH_LIFT = 0.4;
const HALL_ROWS = 5, HALL_SEATS = 14, SEAT_PITCH = 0.78, TIER_H = 0.22, ROW_DEPTH = 1.15; // all-hands theatre
const EMPLOYEES = 32;          // people working at the company's desks
// the made-up company's departments: desk pods on the team floor, and either side of the town hall.
// People sit with their own department (from HR), new starters join theirs after onboarding.
const COMPANY_DEPTS = [
  { name: 'Engineering', color: '#22c55e', pods: 3, area: 'floor' },
  { name: 'Sales', color: '#f97316', pods: 2, area: 'floor' },
  { name: 'Marketing', color: '#ec4899', pods: 2, area: 'floor' },
  { name: 'Design', color: '#8b5cf6', pods: 1, area: 'floor' },
  { name: 'Finance', color: '#eab308', pods: 2, area: 'left' },
  { name: 'People', color: '#14b8a6', pods: 2, area: 'left' },
  { name: 'Operations', color: '#64748b', pods: 2, area: 'right' },
  { name: 'Customer Success', color: '#06b6d4', pods: 2, area: 'right' },
];
const FACE_TOWARD_CAMERA = 0;          // character yaw that faces +z
const FURNITURE_FRONT = Math.PI;       // rotation so Kenney furniture fronts face +z
const STATUSES = ['idle', 'briefing', 'working', 'reporting', 'done', 'meeting', 'problem'];
const STATUS_COLOR = { idle: '#8E98B3', briefing: '#4D8CFF', working: '#1F6BFF', reporting: '#4D8CFF', done: '#3FCF8E', meeting: '#4D8CFF', problem: '#FF6B6B' };
const CHARACTERS = ['character-female-a', 'character-male-b', 'character-female-c', 'character-male-d', 'character-female-e', 'character-male-a', 'character-female-b', 'character-male-c', 'character-female-d', 'character-male-e', 'character-female-f', 'character-male-f'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// text shown in the office scene and panels without emoji (Shadow Manager look)
const plain = (s) => String(s ?? '').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu, '').replace(/\s{2,}/g, ' ').trim();
// zones share one look: a cool grey floor and a blue edge, instead of a colour per team
const ZONE_EDGE = '#1F6BFF', ZONE_TINT = '#8E98B3', ZONE_DIVIDER = '#2B3243';
const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---------- renderer / scene ----------
const host = $('#scene');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
host.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
labels.setSize(innerWidth, innerHeight);
Object.assign(labels.domElement.style, { position: 'absolute', top: 0, left: 0, pointerEvents: 'none' });
host.appendChild(labels.domElement);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const DAY = { bg: new THREE.Color('#cfe4f5'), fog: new THREE.Color('#cfe4f5'), top: new THREE.Color('#3f8fe0'), sun: 2.9, hemi: 0.5, fill: 0.55, env: 0.42, lamps: 0 };
const NIGHT = { bg: new THREE.Color('#16233d'), fog: new THREE.Color('#16233d'), top: new THREE.Color('#040816'), sun: 0.25, hemi: 0.25, fill: 0.12, env: 0.18, lamps: 7 };
scene.background = DAY.bg.clone();
scene.fog = new THREE.Fog(DAY.fog.clone(), 70, 175);
scene.environmentIntensity = DAY.env;
// a sky that fades from deep blue overhead to a pale horizon (the horizon colour is the fog colour, so the ground melts into it)
const sky = new THREE.Mesh(new THREE.SphereGeometry(150, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: DAY.top.clone() }, bottom: { value: DAY.bg.clone() } },
  vertexShader: 'varying vec3 p; void main() { p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 p; void main() { float h = clamp(normalize(p).y * 1.7, 0.0, 1.0); gl_FragColor = vec4(mix(bottom, top, pow(h, 0.65)), 1.0);\n#include <colorspace_fragment>\n}',
}));
sky.renderOrder = -1;
scene.add(sky);
// painted textures, so big surfaces aren't one flat colour
function paint(size, draw) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const speckle = (g, n, size, colors, r0, r1, alpha) => { for (let i = 0; i < n; i++) { g.globalAlpha = alpha * (0.4 + Math.random() * 0.6); g.fillStyle = colors[i % colors.length]; g.beginPath(); g.arc(Math.random() * size, Math.random() * size, r0 + Math.random() * (r1 - r0), 0, 7); g.fill(); } g.globalAlpha = 1; };

const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.1, 200);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.44;
controls.minDistance = 6;
controls.maxDistance = 105;
controls.autoRotateSpeed = 0.6;

const hemi = new THREE.HemisphereLight('#ffffff', '#c9b79c', DAY.hemi);
scene.add(hemi);
// a cool fill from the far side, so shaded faces aren't flat grey
const fill = new THREE.DirectionalLight('#bcd7ff', DAY.fill);
fill.position.set(16, 12, -14);
scene.add(fill);
const sun = new THREE.DirectionalLight('#ffe9c4', DAY.sun);
sun.position.set(-14, 22, 16);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.0003;
sun.shadow.radius = 3;
sun.shadow.normalBias = 0.02;
Object.assign(sun.shadow.camera, { left: -48, right: 48, top: 46, bottom: -46, near: 1, far: 130 });
scene.add(sun);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  labels.setSize(innerWidth, innerHeight);
});

// ---------- materials ----------
const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });
const M = {
  ground: mat('#d9cdb6'),
  // polished concrete: fine speckle, faint clouding and a saw-cut joint every tile
  floor: mat('#ffffff', { roughness: 0.3, metalness: 0.05, map: paint(512, (g, n) => {
    g.fillStyle = '#dddbd5'; g.fillRect(0, 0, n, n);
    speckle(g, 60, n, ['#e6e4de', '#d3d1ca'], 30, 90, 0.25);
    speckle(g, 2600, n, ['#c9c6be', '#ecebe6', '#bdbab2'], 0.5, 1.6, 0.5);
    g.fillStyle = 'rgba(120,118,110,.55)'; g.fillRect(0, 0, n, 2); g.fillRect(0, 0, 2, n);
  }) }),
  frame: mat('#6b7380', { roughness: 0.4, metalness: 0.5 }),
  white: mat('#f7f7f5', { roughness: 0.6 }),
  planter: mat('#3a3f48', { roughness: 0.7 }),
  light: new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#fff1d6', emissiveIntensity: 0.6 }),
  grass: mat('#ffffff', { roughness: 1, map: paint(512, (g, n) => {
    g.fillStyle = '#6aa653'; g.fillRect(0, 0, n, n);
    speckle(g, 40, n, ['#70ac58', '#659f50'], 40, 110, 0.16);
    speckle(g, 6000, n, ['#5c9848', '#7bb562', '#64a04f', '#84bc6a'], 0.5, 1.6, 0.4);
  }) }),
  asphalt: mat('#ffffff', { roughness: 0.95, map: paint(256, (g, n) => {
    g.fillStyle = '#474d57'; g.fillRect(0, 0, n, n);
    speckle(g, 30, n, ['#515763', '#3f444d'], 15, 50, 0.3);
    speckle(g, 2500, n, ['#5d636e', '#363a42', '#6b717c'], 0.5, 1.4, 0.6);
  }) }),
  corridor: mat('#c9c2b4'),
  wood: mat('#d4b08a', { roughness: 0.7 }),
  wall: mat('#f4f1ea'),
  trim: mat('#8a94a6', { roughness: 0.5, metalness: 0.3 }),
  glass: new THREE.MeshPhysicalMaterial({ color: '#cfe8ff', transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0, depthWrite: false }),
};

// ---------- asset loading ----------
const loader = new GLTFLoader();
const cache = new Map();
const load = (url) => {
  // the public demo can carry the models inside the page (window.VIT_MODELS: path -> base64), for hosts that don't serve .glb
  const packed = window.VIT_MODELS?.[url];
  if (!cache.has(url)) cache.set(url, packed
    ? loader.parseAsync(Uint8Array.from(atob(packed), (c) => c.charCodeAt(0)).buffer, url.slice(0, url.lastIndexOf('/') + 1))
    : loader.loadAsync(url));
  return cache.get(url);
};
const shadows = (o) => o.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } });

// Place a Kenney furniture piece: footprint centred on (x, z), sitting on the floor.
async function place(name, x, z, rot = 0, scale = S, parent = scene) {
  const gltf = await load(`models/furniture/${name}.glb`);
  const inner = gltf.scene.clone(true);
  inner.scale.setScalar(scale);
  const box = new THREE.Box3().setFromObject(inner);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -box.min.y, -c.z);
  const g = new THREE.Group();
  g.add(inner);
  g.rotation.y = FURNITURE_FRONT + rot;
  g.position.set(x, 0.06, z);
  g.userData.size = box.getSize(new THREE.Vector3());
  shadows(g);
  parent.add(g);
  return g;
}

function box(w, h, d, material, x, y, z, parent = scene) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  m.castShadow = material !== M.glass;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

const zones = []; // { el, x0, x1, z0, z1, area }: a sign and the floor area it names
function zoneLabel(html, cls, obj, x0, x1, z0, z1) {
  const el = label(html, cls, obj, 0);
  el.classList.add('zone-hidden');
  zones.push({ el, x0: Math.min(x0, x1), x1: Math.max(x0, x1), z0: Math.min(z0, z1), z1: Math.max(z0, z1), area: Math.abs((x1 - x0) * (z1 - z0)) });
  return el;
}
function label(html, cls, obj, y) {
  const el = document.createElement('div');
  el.className = cls;
  el.innerHTML = html;
  const o = new CSS2DObject(el);
  o.position.set(0, y, 0);
  obj.add(o);
  return el;
}

// ---------- layout ----------
let S0 = null; // first state
const rooms = new Map(); // id -> {x, z, w, d, row}
const agents = new Map(); // id -> agent view
const meetingSeats = [];
const loungeSeats = [];
let meetingDoor = null;
const starters = []; // visiting new-starter bots
const employees = []; // the wider company on the team floor
const teamSpots = []; // team-floor places: printer, water cooler, breakout sofa, whiteboard
const deskSeats = []; // team-floor desks: { pos, face, route }
let ZB = 0; // walkway between the common row and the team floor
let ZT = 0; // walkway between the team floor and the theatre
let SIDE_X = 0; // the side lanes run at x = ±SIDE_X
const hallSeats = []; // theatre benches: { pos, route, taken }
let hallStage = null; // where the presenter stands
const allHands = { on: false, slide: 0, timer: null, ends: 0 };
let Z_BACK = 0, Z_FRONT = 0; // building extent
const hotspots = []; // places the starter bots hang out: { pos, look, anim, say }
const lamps = [];
let selected = null;
let hoverId = null; // the agent whose tag is under the pointer

function layout(departments, agentList) {
  const deptRooms = departments.map((d) => {
    const n = agentList.filter((a) => a.department === d.id).length;
    return { ...d, w: d.id === 'front' ? Math.max(6.2, n * 2.9 + 2.8) : Math.max(8.2, Math.ceil(n / 4) * 4.8 + 3.4), row: 0 };
  });
  const common = [
    { id: 'meeting', name: 'Meeting Pod', color: '#2dd4bf', w: 7.6, row: 1, enclosed: true },
    { id: 'lounge', name: 'Lounge & Games', color: '#ec4899', w: 11.5, row: 1 },
    { id: 'kitchen', name: 'Kitchen', color: '#f59e0b', w: 8.5, row: 1 },
  ];
  const place = (list, z) => {
    const total = list.reduce((s, r) => s + r.w, 0) + (list.length - 1) * GAP;
    let x = -total / 2;
    for (const r of list) { r.x = x + r.w / 2; r.z = z; r.d = ROOM_D; x += r.w + GAP; rooms.set(r.id, r); }
    return total;
  };
  const w0 = place(deptRooms, -(CORRIDOR / 2 + ROOM_D / 2));
  const w1 = place(common, CORRIDOR / 2 + ROOM_D / 2);
  // the team floor: open-plan desk pods for the rest of the company, across the front of the building
  const pods = COMPANY_DEPTS.filter((d) => d.area === 'floor').reduce((n, d) => n + d.pods, 0);
  const cols = Math.max(3, Math.min(pods, Math.floor((Math.max(w0, w1) - 6) / POD_PITCH)));
  const podRows = Math.ceil(pods / cols);
  const teamW = Math.max(w0, w1, cols * POD_PITCH + 8);
  const teamD = podRows * POD_DEPTH + 3.2;
  ZB = CORRIDOR / 2 + ROOM_D + CORRIDOR / 2;
  const team = { id: 'team', name: 'Team Floor', color: '#60a5fa', w: teamW, d: teamD, row: 2, x: 0, z: ZB + CORRIDOR / 2 + teamD / 2, pods, cols, podRows };
  rooms.set('team', team);
  // the theatre for all hands, across the front of the building
  ZT = team.z + teamD / 2 + CORRIDOR / 2;
  const hallW = Math.min(teamW, HALL_SEATS * SEAT_PITCH + 9), hallD = 4.2 + HALL_ROWS * ROW_DEPTH + 1.4;
  const hall = { id: 'hall', name: 'Town Hall · All hands', color: '#a855f7', w: hallW, d: hallD, row: 3, x: 0, z: ZT + CORRIDOR / 2 + hallD / 2 };
  rooms.set('hall', hall);
  const width = Math.max(w0, w1, teamW);
  SIDE_X = width / 2 + SIDE / 2;
  Z_BACK = -(CORRIDOR / 2 + ROOM_D) - 1.6;
  Z_FRONT = hall.z + hallD / 2 + 3.0; // room for a lobby lane inside the revolving door
  return width;
}

async function buildBuilding(width) {
  const W = width + 2 * SIDE, D = Z_FRONT - Z_BACK, ZC = (Z_FRONT + Z_BACK) / 2, H = 2.7;
  // grounds
  const ground = new THREE.Mesh(new THREE.CircleGeometry(170, 64), M.grass);
  M.grass.map.repeat.set(34, 34);
  M.floor.map.repeat.set(W / 2.4, D / 2.4);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  ground.receiveShadow = true;
  scene.add(ground);
  box(W + 3, 0.04, D + 3, M.ground, 0, 0, ZC);
  // one continuous polished-concrete floor: open plan, no corridor
  box(W, 0.06, D, M.floor, 0, 0.03, ZC);
  // floor-to-ceiling glass curtain wall on the back and sides, slim black mullions
  const curtain = (len, x, z, alongX) => {
    box(alongX ? len : 0.04, H, alongX ? 0.04 : len, M.glass, x, H / 2 + 0.06, z);
    box(alongX ? len : 0.05, 0.05, alongX ? 0.05 : len, M.frame, x, H + 0.06, z);
    box(alongX ? len : 0.05, 0.05, alongX ? 0.05 : len, M.frame, x, 0.1, z);
    const n = Math.round(len / 1.6);
    for (let i = 0; i <= n; i++) {
      const t = -len / 2 + (i * len) / n;
      box(0.035, H, 0.035, M.frame, alongX ? x + t : x, H / 2 + 0.06, alongX ? z : z + t);
    }
  };
  curtain(W, 0, Z_BACK, true);
  curtain(D, -W / 2, ZC, false);
  curtain(D, W / 2, ZC, false);
  // glass front with a revolving door in the middle: the way in and out of the building
  const seg = W / 2 - DOOR_R - 0.15;
  for (const sx of [-1, 1]) curtain(seg, sx * (W / 2 - seg / 2), Z_FRONT, true);
  await buildRevolvingDoor(0, Z_FRONT, W);
  // slim white columns where zones meet
  for (const r of rooms.values()) {
    if (r.row !== 0) continue;
    const xg = r.x + r.w / 2 + GAP / 2;
    if (xg < W / 2 - 1) box(0.22, H, 0.22, M.white, xg, H / 2 + 0.06, -CORRIDOR / 2 - 0.2);
  }
  // planters between neighbouring zones: soft dividers instead of walls
  for (const row of [0, 1]) {
    const list = [...rooms.values()].filter((r) => r.row === row).sort((a, b) => a.x - b.x);
    for (let i = 0; i < list.length - 1; i++) {
      const xg = list[i].x + list[i].w / 2 + GAP / 2, z = list[i].z + (row === 0 ? -0.6 : 0.6);
      box(0.55, 0.45, 2.2, M.planter, xg, 0.29, z);
      for (const dz of [-0.7, 0, 0.7]) await place(dz ? 'plantSmall2' : 'pottedPlant', xg, z + dz, 0, dz ? 2.2 : 1.6).then((p) => (p.position.y = 0.5));
    }
  }
  // trees outside
  for (let i = 0; i < 18; i++) {
    const t = i / 18;
    await place('pottedPlant', -W / 2 - 1.4, Z_BACK + t * D + 0.5, 0, 2.6);
    await place('pottedPlant', W / 2 + 1.4, Z_BACK + t * D + 0.5, 0, 2.6);
  }
}

// ---------- revolving door at the front ----------
let revolver = null; // the spinning wings
async function buildRevolvingDoor(x, z, W) {
  const H = 2.7, glassMat = M.glass;
  // curved glass drum, open on the inside and outside faces
  for (const side of [-1, 1]) {
    const arc = new THREE.Mesh(new THREE.CylinderGeometry(DOOR_R, DOOR_R, H - 0.1, 32, 1, true, side < 0 ? Math.PI * 0.2 : Math.PI * 1.2, Math.PI * 0.6), glassMat);
    arc.position.set(x, H / 2 + 0.06, z); scene.add(arc);
  }
  // roof drum and floor disc
  // glass roof with a steel rim, so you can see the wings turning from above
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(DOOR_R + 0.05, DOOR_R + 0.05, 0.05, 40), M.glass);
  roof.position.set(x, H + 0.06, z); scene.add(roof);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(DOOR_R + 0.05, 0.06, 8, 48), M.frame);
  rim.rotation.x = Math.PI / 2; rim.position.set(x, H + 0.06, z); scene.add(rim);
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(DOOR_R, DOOR_R, 0.02, 40), mat('#4b5563', { roughness: 0.5 }));
  disc.position.set(x, 0.07, z); scene.add(disc);
  for (const sx of [-1, 1]) box(0.12, H, 0.12, M.frame, x + sx * DOOR_R, H / 2 + 0.06, z);
  // four glass wings round a steel post
  revolver = new THREE.Group(); revolver.position.set(x, 0.06, z); scene.add(revolver);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, H - 0.1, 12), M.frame); post.position.y = (H - 0.1) / 2; revolver.add(post);
  for (let i = 0; i < 4; i++) {
    const wing = new THREE.Group(); wing.rotation.y = (i * Math.PI) / 2; revolver.add(wing);
    box(DOOR_R - 0.1, H - 0.3, 0.03, glassMat, (DOOR_R - 0.1) / 2 + 0.05, (H - 0.3) / 2 + 0.05, 0, wing);
    box(DOOR_R - 0.1, 0.05, 0.05, M.frame, (DOOR_R - 0.1) / 2 + 0.05, H - 0.25, 0, wing);
    box(DOOR_R - 0.1, 0.05, 0.05, M.frame, (DOOR_R - 0.1) / 2 + 0.05, 0.08, 0, wing);
    box(0.04, 0.6, 0.06, M.frame, DOOR_R * 0.6, 1.1, 0, wing); // push bar
  }
  // entrance sign above, a mat inside and a path out to the street
  const anchor = new THREE.Object3D(); anchor.position.set(x, H + 0.5, z); scene.add(anchor);
  zoneLabel('Entrance', 'room-label', anchor, x - 2.5, x + 2.5, z - 2.5, z + 3);
  const matIn = box(2.4, 0.012, 1.0, mat('#334155', { roughness: 1 }), x, 0.075, z - DOOR_R - 0.6); matIn.castShadow = false;
  const path = box(2.6, 0.03, 9, mat('#cbd5e1', { roughness: 0.8 }), x, 0.02, z + DOOR_R + 4.5); path.castShadow = false;
  for (const sx of [-1, 1]) for (let k = 0; k < 3; k++) await place('pottedPlant', x + sx * 1.8, z + DOOR_R + 1.5 + k * 2.6, 0, 2.2);
}
// a route through the revolving door; out = leaving the building
const doorRoute = (out, dx = 0) => (out
  ? [V3(dx, Z_FRONT - DOOR_R - 0.6), V3(dx, Z_FRONT + DOOR_R + 0.6), V3(dx, Z_FRONT + 9)]
  : [V3(dx, Z_FRONT + DOOR_R + 0.6), V3(dx, Z_FRONT - DOOR_R - 0.6)]);
const FRONT_LANE = () => Z_FRONT - DOOR_R - 0.6; // along the inside of the glass front

// A zone on the open floor: tinted floor inlay, colour edge, hanging sign. Only the meeting pod is enclosed.
async function buildRoom(r) {
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2, zBack = r.row === 0 ? r.z - r.d / 2 : r.z + r.d / 2, zFront = r.row === 0 ? r.z + r.d / 2 : r.z - r.d / 2;
  const c = new THREE.Color(ZONE_EDGE);
  const inlay = box(r.w, 0.01, r.d, mat(new THREE.Color('#e9e6df').lerp(new THREE.Color(ZONE_TINT), 0.14), { roughness: 0.55 }), r.x, 0.066, r.z);
  inlay.castShadow = false;
  const edge = box(r.w, 0.012, 0.08, new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.25 }), r.x, 0.07, zFront);
  edge.castShadow = false;
  if (r.enclosed) {
    const glassH = 2.3;
    for (const x of [x0 + 0.03, x1 - 0.03]) { box(0.04, glassH, r.d, M.glass, x, glassH / 2 + 0.06, r.z); box(0.06, 0.06, r.d, M.frame, x, glassH + 0.06, r.z); }
    box(r.w, glassH, 0.04, M.glass, r.x, glassH / 2 + 0.06, zBack);
    box(r.w, 0.06, 0.06, M.frame, r.x, glassH + 0.06, zBack);
    const door = 1.4, seg = (r.w - door) / 2;
    for (const sx of [x0 + seg / 2, x1 - seg / 2]) { box(seg, glassH, 0.04, M.glass, sx, glassH / 2 + 0.06, zFront); box(seg, 0.06, 0.06, M.frame, sx, glassH + 0.06, zFront); }
    for (const x of [x0, x1, r.x - door / 2, r.x + door / 2]) box(0.035, glassH, 0.035, M.frame, x, glassH / 2 + 0.06, zFront);
  }
  // hanging zone sign
  const anchor = new THREE.Object3D();
  if (r.row === 0) anchor.position.set(r.x, 3.2, r.z - r.d / 2 + 0.6); else anchor.position.set(r.id === 'team' || r.id === 'hall' ? r.x - r.w / 2 + 3.5 : r.x, 0.25, zBack - 0.15); // team label off to the side, clear of the theatre screen
  scene.add(anchor);
  zoneLabel(esc(r.name), 'room-label', anchor, r.x - r.w / 2, r.x + r.w / 2, r.z - r.d / 2, r.z + r.d / 2);
  await place('pottedPlant', x0 + 0.45, zBack + (r.row === 0 ? 0.5 : -0.5));
}

// Each IT department works at one bank of four desks, two facing two. The back pair faces you; the front pair
// faces them. Seats without an agent stay free for the next hire.
async function buildDeskBank(r, list) {
  await buildRoom(r);
  await place('bookcaseClosedWide', r.x + r.w / 2 - 1.1, r.z - r.d / 2 + 0.45);
  await place('lampSquareFloor', r.x - r.w / 2 + 1.1, r.z - r.d / 2 + 0.45);
  lamps.push(addLamp(r.x - r.w / 2 + 1.1, 1.7, r.z - r.d / 2 + 0.45));
  const banks = Math.max(1, Math.ceil(list.length / 4));
  for (let b = 0; b < banks; b++) {
    const bx = r.x + (b - (banks - 1) / 2) * 4.8, bz = r.z + 0.1;
    box(3.2, 0.05, 0.14, M.light, bx, 2.35, bz);
    for (const dx of [-1.4, 1.4]) box(0.01, 0.4, 0.01, M.frame, bx + dx, 2.58, bz);
    box(3.0, 0.32, 0.05, mat(ZONE_DIVIDER, { roughness: 0.6 }), bx, 0.9, bz); // low divider between the two rows
    for (let k = 0; k < 4; k++) {
      const a = list[b * 4 + k];
      const dx = k % 2 ? 0.8 : -0.8, front = k >= 2; // seats 0,1: back row (faces you); 2,3: front row
      const x = bx + dx, zDesk = bz + (front ? 0.45 : -0.45), rot = front ? Math.PI : 0, s1 = front ? -1 : 1;
      const desk = await place('desk', x, zDesk, rot, 1.5);
      const top = desk.userData.size.y + 0.06, sz = desk.userData.size.z;
      const laptop = await place('laptop', x, zDesk + s1 * -0.05, rot, 1.4); laptop.position.y = top;
      const mouse = await place('computerMouse', x + s1 * 0.36, zDesk + s1 * -0.05, rot, 1.4); mouse.position.y = top;
      if (k === 1 || k === 2) await place('plantSmall1', x + s1 * (desk.userData.size.x / 2 - 0.18), zDesk + s1 * 0.1).then((pl) => (pl.position.y = top));
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.2), new THREE.MeshBasicMaterial({ color: '#1d2a3a', side: THREE.DoubleSide }));
      screen.position.set(x, top + 0.12, zDesk + s1 * 0.05);
      scene.add(screen);
      const spot = new THREE.Vector3(x, 0.06, zDesk - s1 * (sz / 2 + 0.28));
      if (a) agents.set(a.id, { data: a, x, seat: spot, stand: spot, face: front ? Math.PI : FACE_TOWARD_CAMERA, tagY: k === 0 || k === 2 ? 0.55 : 0, screen, chair: desk, room: r });
      else await place('chairDesk', spot.x, spot.z, front ? 0 : Math.PI, CHAIR_SCALE); // a free seat
    }
  }
}

async function buildDeptRoom(r, list) {
  if (r.id !== 'front') return buildDeskBank(r, list);
  await buildRoom(r);
  const zDesk = r.z - 0.2;
  const n = list.length;
  const spacing = n ? (r.w - 1.2) / n : 0;
  await place('bookcaseClosedWide', r.x + r.w / 2 - 1.1, r.z - r.d / 2 + 0.45);
  box(r.w - 1.6, 0.05, 0.14, M.light, r.x, 2.35, zDesk - 0.3);
  for (const dx of [-(r.w - 1.6) / 2 + 0.2, (r.w - 1.6) / 2 - 0.2]) box(0.01, 0.4, 0.01, M.frame, r.x + dx, 2.58, zDesk - 0.3);
  await place('lampSquareFloor', r.x - r.w / 2 + 1.1, r.z - r.d / 2 + 0.45);
  lamps.push(addLamp(r.x - r.w / 2 + 1.1, 1.7, r.z - r.d / 2 + 0.45));
  for (let i = 0; i < n; i++) {
    const a = list[i];
    const x = r.x - r.w / 2 + 0.6 + spacing * (i + 0.5);
    const desk = await place('desk', x, zDesk, 0, 1.5); // standing-height desk, low enough to see faces
    const top = desk.userData.size.y + 0.06;
    const laptop = await place('laptop', x, zDesk - 0.05, 0, 1.4);
    laptop.position.y = top;
    const mouse = await place('computerMouse', x + 0.36, zDesk - 0.05, 0, 1.4);
    mouse.position.y = top;
    await place('plantSmall1', x + desk.userData.size.x / 2 - 0.18, zDesk + 0.1).then((p) => (p.position.y = top));
    // laptop screen glow (faces the agent)
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.2), new THREE.MeshBasicMaterial({ color: '#1d2a3a', side: THREE.DoubleSide }));
    screen.position.set(x, top + 0.12, zDesk + 0.05);
    scene.add(screen);
    // the agent stands behind their desk, facing you
    const spot = new THREE.Vector3(x, 0.06, zDesk - desk.userData.size.z / 2 - 0.28);
    agents.set(a.id, { data: a, x, seat: spot, stand: spot, screen, chair: desk, room: r });
  }
}

async function buildMeeting(r) {
  await buildRoom(r);
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2, zDoor = r.z - r.d / 2;
  meetingDoor = { x: r.x, z: zDoor };
  // frosted privacy band on the glass, like a real meeting room
  const frost = new THREE.MeshStandardMaterial({ color: '#ffffff', transparent: true, opacity: 0.55, roughness: 0.9 });
  const band = (w, d, x, z) => { const m = box(w, 0.32, d, frost, x, 1.15, z); m.castShadow = false; };
  const seg = (r.w - 1.4) / 2;
  for (const sx of [x0 + seg / 2, x1 - seg / 2]) band(seg, 0.05, sx, zDoor);
  band(0.05, r.d, x0 + 0.03, r.z); band(0.05, r.d, x1 - 0.03, r.z);
  // glass door left ajar, with a handle
  const door = new THREE.Group();
  door.position.set(r.x - 0.7, 0, zDoor);
  door.rotation.y = -0.9;
  box(0.7, 2.2, 0.03, M.glass, 0.35, 1.16, 0, door);
  box(0.03, 0.5, 0.05, M.frame, 0.62, 1.1, 0.04, door);
  scene.add(door);

  // long boardroom table across the room, clear of the doorway
  const tx = r.x - 0.35, tz = r.z + 0.35;
  await place('rugRectangle', tx, tz, 0, 3.2);
  const t = await place('tableCross', tx, tz, 0, 2.3);
  t.scale.x = 1.45;
  const L = t.userData.size.x * 1.45, Wd = t.userData.size.z;
  box(L * 0.8, 0.04, 0.12, M.light, tx, 2.3, tz); // pendant light bar
  for (const dx of [-L * 0.35, L * 0.35]) box(0.01, 0.3, 0.01, M.frame, tx + dx, 2.47, tz);
  const T_TOP = t.userData.size.y + 0.06;
  // laptops and a speakerphone on the table
  for (const dx of [-L / 3, 0, L / 3]) {
    const lp = await place('laptop', tx + dx, tz - Wd / 2 + 0.25, 0, 1.6); lp.position.y = T_TOP;
  }
  const sp = await place('radio', tx, tz + 0.05, 0, 1.2); sp.position.y = T_TOP;

  // office chairs: 3 each side + one at the head, all facing the table
  const per = 3;
  const seats = [];
  for (let i = 0; i < per; i++) {
    const sx = tx - L / 2 + (i + 0.5) * (L / per);
    seats.push({ x: sx, z: tz - Wd / 2 - 0.45, chair: Math.PI, face: 0 });
    seats.push({ x: sx, z: tz + Wd / 2 + 0.45, chair: 0, face: Math.PI });
  }
  seats.push({ x: tx - L / 2 - 0.5, z: tz, chair: -Math.PI / 2, face: Math.PI / 2 });
  for (const st of seats) {
    await place('chairDesk', st.x, st.z, st.chair, CHAIR_SCALE);
    meetingSeats.push({ pos: new THREE.Vector3(st.x, 0.06, st.z), face: st.face, taken: null });
  }

  // screen on the far end wall, facing the table (not the door)
  const cred = await place('bookcaseOpenLow', x1 - 0.32, tz, -Math.PI / 2, 1.8);
  const tv = await place('televisionModern', x1 - 0.3, tz, -Math.PI / 2, 3.4);
  tv.position.y = cred.userData.size.y + 0.06;
  // whiteboard on the other end wall
  box(0.04, 0.9, 1.8, M.white, x0 + 0.08, 1.45, tz);
  box(0.06, 0.04, 1.84, M.frame, x0 + 0.08, 0.98, tz);
  box(0.05, 0.94, 0.04, M.frame, x0 + 0.08, 1.45, tz - 0.92);
  box(0.05, 0.94, 0.04, M.frame, x0 + 0.08, 1.45, tz + 0.92);
  // plants and coat stand, away from the door
  await place('pottedPlant', x1 - 0.45, r.z + r.d / 2 - 0.45);
  await place('coatRackStanding', x0 + 0.4, zDoor + 0.4, 0, 1.8);
}

// ---------- lounge, games and kitchen helpers ----------
const glow = (color, intensity = 1.6) => new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity, roughness: 0.4 });
function neonLight(color, x, y, z, dist = 5) {
  const l = new THREE.PointLight(color, 0, dist, 1.8);
  l.position.set(x, y, z);
  l.userData.neon = true;
  scene.add(l);
  lamps.push(l);
  return l;
}
function pendant(x, z, color = '#fff1d6', y = 1.95) {
  box(0.01, 2.65 - y, 0.01, M.frame, x, (2.65 + y) / 2, z);
  const shade = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 14), glow(color, 1.1));
  shade.position.set(x, y, z);
  scene.add(shade);
}
async function poolTable(x, z) {
  const g = new THREE.Group(); g.position.set(x, 0, z); scene.add(g);
  const wood = mat('#3b2417', { roughness: 0.5 }), felt = mat('#127a4a', { roughness: 0.95 });
  for (const [lx, lz] of [[-0.95, -0.45], [0.95, -0.45], [-0.95, 0.45], [0.95, 0.45]]) box(0.14, 0.62, 0.14, wood, lx, 0.37, lz, g);
  box(2.3, 0.16, 1.3, wood, 0, 0.74, 0, g);
  box(2.06, 0.03, 1.06, felt, 0, 0.83, 0, g);
  for (const [cx, cz] of [[-1.03, -0.53], [0, -0.55], [1.03, -0.53], [-1.03, 0.53], [0, 0.55], [1.03, 0.53]]) {
    const hole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.02, 12), mat('#0b0b0b')); hole.position.set(cx, 0.85, cz); g.add(hole);
  }
  const ballCols = ['#ffffff', '#facc15', '#2563eb', '#dc2626', '#7c3aed', '#f97316', '#16a34a', '#111111', '#be123c', '#0ea5e9'];
  ballCols.forEach((c, i) => {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 10), new THREE.MeshStandardMaterial({ color: c, roughness: 0.2, metalness: 0.1 }));
    const row = Math.floor(Math.sqrt(2 * i + 0.25) - 0.5);
    b.position.set(i === 0 ? -0.55 : 0.35 + row * 0.065, 0.885, i === 0 ? 0 : (i - (row * (row + 1)) / 2 - row / 2) * 0.072);
    b.castShadow = true; g.add(b);
  });
  const cue = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.02, 1.4, 8), mat('#d9b98a'));
  cue.rotation.z = Math.PI / 2 - 0.05; cue.position.set(-0.75, 0.9, 0.15); g.add(cue);
  shadows(g);
}
async function pingPongTable(x, z) {
  const g = new THREE.Group(); g.position.set(x, 0, z); scene.add(g);
  const top = mat('#1d4ed8', { roughness: 0.6 }), white = mat('#ffffff'), steel = M.frame;
  for (const [lx, lz] of [[-0.45, -0.9], [0.45, -0.9], [-0.45, 0.9], [0.45, 0.9]]) box(0.05, 0.7, 0.05, steel, lx, 0.39, lz, g);
  box(1.12, 0.04, 2.1, top, 0, 0.76, 0, g);
  box(0.02, 0.005, 2.1, white, 0, 0.782, 0, g);
  box(1.12, 0.005, 0.02, white, 0, 0.782, -1.04, g); box(1.12, 0.005, 0.02, white, 0, 0.782, 1.04, g);
  box(0.02, 0.005, 2.1, white, -0.55, 0.782, 0, g); box(0.02, 0.005, 2.1, white, 0.55, 0.782, 0, g);
  const net = box(1.24, 0.13, 0.01, new THREE.MeshStandardMaterial({ color: '#f8fafc', transparent: true, opacity: 0.7 }), 0, 0.845, 0, g);
  net.castShadow = false;
  for (const [pz, c] of [[-0.6, '#dc2626'], [0.6, '#111827']]) {
    const bat = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.015, 18), mat(c)); bat.position.set(0.25, 0.79, pz); g.add(bat);
  }
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.02, 10, 8), glow('#fb923c', 0.4)); ball.position.set(-0.2, 0.95, 0.3); g.add(ball);
  shadows(g);
}

async function buildLounge(r) {
  await buildRoom(r);
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2;
  // --- chill corner (left): corner sofa, round rug, coffee table, bean bags, neon ring
  const cx = x0 + 2.1, cz = r.z + 0.3;
  await place('rugRound', cx, cz, 0, 3.0);
  await place('loungeSofaCorner', cx - 0.6, cz + 0.9, 0, 2);
  await place('loungeDesignChair', cx + 1.85, cz - 0.1, Math.PI / 2 - 0.3);
  await place('tableCoffeeGlass', cx, cz);
  const beanCols = ['#f472b6', '#22d3ee', '#a3e635'];
  beanCols.forEach((c, i) => {
    const bb = new THREE.Mesh(new THREE.SphereGeometry(0.34, 20, 14), mat(c, { roughness: 0.9 }));
    bb.scale.y = 0.6; bb.position.set(cx - 1.3 + i * 0.75, 0.25, cz - 1.5); bb.castShadow = true; scene.add(bb);
    loungeSeats.push(new THREE.Vector3(cx - 1.3 + i * 0.75, 0.12, cz - 1.45));
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.035, 10, 48), glow('#4D8CFF', 2.2));
  ring.rotation.x = Math.PI / 2; ring.position.set(cx, 2.35, cz); scene.add(ring);
  for (let i = 0; i < 3; i++) box(0.01, 0.3, 0.01, M.frame, cx + Math.cos(i * 2.1) * 0.75, 2.5, cz + Math.sin(i * 2.1) * 0.75);
  neonLight('#4D8CFF', cx, 2.0, cz);
  await place('speaker', x0 + 0.4, r.z + r.d / 2 - 0.4);
  await place('lampRoundFloor', x0 + 0.45, r.z - 0.4);
  lamps.push(addLamp(x0 + 0.45, 1.6, r.z - 0.4));

  // --- games area (right): pool table under pendants, table tennis
  const px = r.x + 0.9, pz = r.z + 0.4;
  await poolTable(px, pz);
  const V = (x, z) => new THREE.Vector3(x, 0.06, z);
  hotspots.push(
    { pos: V(px - 1.55, pz + 0.15), look: V(px, pz), anim: 'interact-right', say: '🎱 Lining up a shot' },
    { pos: V(px + 1.55, pz - 0.2), look: V(px, pz), anim: 'interact-left', say: '🎱 My turn' },
    { pos: V(px, pz + 1.15), look: V(px, pz), anim: 'emote-yes', say: '🎱 Nice shot!' },
    { pos: V(x1 - 1.3, r.z + 0.1 - 1.45), look: V(x1 - 1.3, r.z + 0.1), anim: 'interact-right', say: '🏓 Serving' },
    { pos: V(x1 - 1.3, r.z + 0.1 + 1.45), look: V(x1 - 1.3, r.z + 0.1), anim: 'interact-left', say: '🏓 Rally!' },
    { pos: V(cx + 0.9, cz - 0.9), look: V(cx, cz), anim: 'idle', say: '🛋️ Chilling in the lounge' },
    { pos: V(cx - 0.4, cz - 1.0), look: V(cx, cz + 0.5), anim: 'emote-yes', say: '😄 Chatting' },
  );
  for (const dx of [-0.6, 0, 0.6]) pendant(px + dx, pz, '#fde68a', 1.75);
  neonLight('#fde68a', px, 1.6, pz, 4);
  await pingPongTable(x1 - 1.3, r.z + 0.1);
  neonLight('#22d3ee', x1 - 1.3, 2.0, r.z + 0.1, 4);
  // LED strips along the floor edges of the zone (cyan + pink)
  box(0.05, 0.03, r.d - 0.4, glow('#4D8CFF', 2.2), x1 - 0.12, 0.08, r.z);
  box(0.05, 0.03, r.d - 0.4, glow('#4D8CFF', 2.2), x0 + 0.12, 0.08, r.z);
  // scoreboard on a stand
  const board = box(0.9, 0.5, 0.05, glow('#0f172a', 0.2), r.x + 0.9, 1.45, r.z + r.d / 2 - 0.25);
  box(0.6, 0.05, 0.06, glow('#a3e635', 2), r.x + 0.9, 1.5, r.z + r.d / 2 - 0.22);
  box(0.04, 1.2, 0.04, M.frame, r.x + 0.9, 0.6, r.z + r.d / 2 - 0.25);
  await place('plantSmall2', x1 - 0.4, r.z - r.d / 2 + 0.5);
}

async function buildKitchen(r) {
  await buildRoom(r);
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2, zf = r.z - r.d / 2, zb = r.z + r.d / 2;
  // L-shaped counters on the two side walls, facing in
  let z = zf + 1.0;
  await place('kitchenFridgeLarge', x0 + 0.5, z, -Math.PI / 2); z += 1.0;
  for (const piece of ['kitchenCabinet', 'kitchenSink', 'kitchenCabinet']) { await place(piece, x0 + 0.5, z, -Math.PI / 2); z += 0.86; }
  z = zf + 1.2;
  for (const piece of ['kitchenCabinet', 'kitchenCabinet', 'kitchenCabinet']) { await place(piece, x1 - 0.5, z, Math.PI / 2); z += 0.86; }
  const cm = await place('kitchenCoffeeMachine', x1 - 0.5, zf + 1.2, Math.PI / 2); cm.position.y = 0.95;
  const mw = await place('kitchenMicrowave', x1 - 0.5, zf + 2.06, Math.PI / 2); mw.position.y = 0.95;
  // centre island: dark base, white quartz waterfall top, LED kick light, stools all round
  const ix = r.x, iz = r.z + 0.2, IW = 2.6, ID = 1.1;
  box(IW - 0.1, 0.86, ID - 0.2, mat('#134e4a', { roughness: 0.5 }), ix, 0.49, iz);
  box(IW, 0.06, ID, mat('#f8fafc', { roughness: 0.25, metalness: 0.05 }), ix, 0.95, iz);
  for (const sx of [-1, 1]) box(0.06, 0.88, ID, mat('#f8fafc', { roughness: 0.25 }), ix + sx * (IW / 2 - 0.03), 0.5, iz);
  box(IW - 0.2, 0.02, 0.03, glow('#f59e0b', 2.5), ix, 0.09, iz - ID / 2 + 0.08);
  box(IW - 0.2, 0.02, 0.03, glow('#f59e0b', 2.5), ix, 0.09, iz + ID / 2 - 0.08);
  for (const dx of [-0.8, 0, 0.8]) {
    await place('stoolBar', ix + dx, iz - ID / 2 - 0.4);
    await place('stoolBar', ix + dx, iz + ID / 2 + 0.4);
  }
  {
    const V = (x, z) => new THREE.Vector3(x, 0.06, z);
    hotspots.push(
      { pos: V(x1 - 1.25, zf + 1.2), look: V(x1, zf + 1.2), anim: 'interact-right', say: '☕ Making a coffee' },
      { pos: V(x0 + 1.25, zf + 1.0), look: V(x0, zf + 1.0), anim: 'interact-left', say: '🥤 Grabbing a drink' },
      { pos: V(ix - 1.6, iz), look: V(ix, iz), anim: 'emote-yes', say: '🍪 Snack at the island' },
      { pos: V(ix + 1.6, iz), look: V(ix, iz), anim: 'idle', say: '☕ Coffee break' },
    );
  }
  await place('stoolBar', ix - IW / 2 - 0.4, iz);
  // things on the island: fruit bowl, mugs, plant
  const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.16, 18, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat('#e2e8f0'));
  bowl.position.set(ix + 0.2, 1.14, iz); scene.add(bowl);
  ['#ef4444', '#facc15', '#84cc16'].forEach((c, i) => { const f = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), mat(c)); f.position.set(ix + 0.14 + i * 0.07, 1.04, iz + (i % 2) * 0.05); scene.add(f); });
  for (const dx of [-0.7, -0.55]) { const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.09, 12), mat('#38bdf8')); mug.position.set(ix + dx, 1.03, iz - 0.15); scene.add(mug); }
  const pl = await place('plantSmall1', ix - 0.9, iz + 0.15); pl.position.y = 0.98;
  // three globe pendants over the island
  for (const dx of [-0.85, 0, 0.85]) pendant(ix + dx, iz, '#fef3c7', 1.85);
  neonLight('#fde68a', ix, 1.6, iz, 4);
  await place('trashcan', x1 - 0.45, zb - 0.5, 0, 1.2);
  await place('pottedPlant', x1 - 0.45, zf + 0.4);
}


// ---------- team floor: desk pods for the wider company ----------
// One pod = four desks, two facing two. route(aisleX, seatX, seatZ) says how people walk to each seat.
async function buildPod(px, pz, p, dept, route) {
  const V = (x, z) => new THREE.Vector3(x, 0.06, z);
  box(2.6, 0.04, 0.12, M.light, px, 2.3, pz); // overhead light bar
  for (const dx of [-1.1, 1.1]) box(0.01, 0.4, 0.01, M.frame, px + dx, 2.5, pz);
  for (const [k, side] of [[-1, -1], [1, 1]]) {
    for (const facing of [0, 1]) { // 0: back row of the pod, faces you; 1: front row, faces away
      const dx = k * 0.68, rot = facing ? Math.PI : 0;
      const dzDesk = pz + (facing ? 0.38 : -0.38);
      const desk = await place('desk', px + dx, dzDesk, rot, 1.5);
      const top = desk.userData.size.y + 0.06;
      const sz = desk.userData.size.z;
      const mon = await place('computerScreen', px + dx, dzDesk + (facing ? -0.1 : 0.1), facing ? 0 : Math.PI, 1.2); mon.position.y = top;
      const kb = await place('computerKeyboard', px + dx, dzDesk + (facing ? 0.1 : -0.12), facing ? 0 : Math.PI, 1.2); kb.position.y = top;
      if ((p + k + facing) % 3 === 0) { const pl = await place('plantSmall3', px + dx + 0.42 * k, dzDesk, 0, 1.2); pl.position.y = top; }
      const seatZ = facing ? dzDesk + sz / 2 + 0.45 : dzDesk - sz / 2 - 0.45;
      await place('chairDesk', px + dx, seatZ, facing ? 0 : Math.PI, CHAIR_SCALE);
      const ax = px + side * POD_PITCH / 2;
      deskSeats.push({ pos: V(px + dx, seatZ), face: facing ? Math.PI : 0, route: route(ax, px + dx, seatZ), dept: dept.name, podAisle: ax, taken: null });
    }
  }
}
// a department's patch of floor: a tinted carpet under its pods and a sign
function deptZone(d, cx, cz, w, signZ) {
  const rug = box(w, 0.01, POD_DEPTH - 0.3, mat(ZONE_TINT, { transparent: true, opacity: 0.2, roughness: 0.95 }), cx, 0.066, cz);
  rug.castShadow = false;
  const anchor = new THREE.Object3D();
  anchor.position.set(cx, 0.2, signZ);
  scene.add(anchor);
  zoneLabel(esc(d.name), 'dept-label', anchor, cx - w / 2, cx + w / 2, cz - POD_DEPTH / 2, cz + POD_DEPTH / 2);
}
// departments either side of the town hall: walk down a team-floor aisle, along the hall walkway, into the pod
async function buildSideDepts() {
  const hall = rooms.get('hall'), team = rooms.get('team');
  const V = (x, z) => new THREE.Vector3(x, 0.06, z);
  const floorAisles = []; // the team floor's clear aisles, between and either end of its pods
  for (let c = 0; c <= team.cols; c++) floorAisles.push(team.x - (team.cols * POD_PITCH) / 2 + c * POD_PITCH);
  let p = 100;
  for (const side of [-1, 1]) {
    const depts = COMPANY_DEPTS.filter((d) => d.area === (side < 0 ? 'left' : 'right'));
    const inner = hall.x + side * (hall.w / 2 + 1.4), outer = side * (team.w / 2 - 0.8);
    const mid = (inner + outer) / 2;
    for (const [row, d] of depts.entries()) {
      const pz = ZT + CORRIDOR / 2 + 0.9 + (row + 0.5) * (POD_DEPTH + 0.5);
      const x0 = mid - (d.pods * POD_PITCH) / 2;
      for (let i = 0; i < d.pods; i++, p++) {
        const px = x0 + (i + 0.5) * POD_PITCH;
        await buildPod(px, pz, p, d, (ax, x, z) => {
          const fa = floorAisles.reduce((a, b) => (Math.abs(b - ax) < Math.abs(a - ax) ? b : a));
          return [V(fa, ZB), V(fa, ZT), V(ax, ZT), V(ax, z), V(x, z)];
        });
      }
      deptZone(d, mid, pz, d.pods * POD_PITCH - 0.5, pz - POD_DEPTH / 2 + 0.05);
    }
  }
}
async function buildTeamFloor(r) {
  await buildRoom(r);
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2, zf = r.z - r.d / 2;
  const used = r.cols * POD_PITCH;
  const sx0 = r.x - used / 2;
  const V = (x, z) => new THREE.Vector3(x, 0.06, z);
  const floorDepts = COMPANY_DEPTS.filter((d) => d.area === 'floor');
  let p = 0;
  for (const d of floorDepts) {
    const first = p;
    for (let i = 0; i < d.pods; i++, p++) {
      const col = p % r.cols, row = Math.floor(p / r.cols);
      const px = sx0 + (col + 0.5) * POD_PITCH, pz = zf + 1.2 + (row + 0.5) * POD_DEPTH;
      await buildPod(px, pz, p, d, (ax, x, z) => [V(ax, ZB), V(ax, z), V(x, z)]);
    }
    const cx = sx0 + ((first + p) / 2) * POD_PITCH;
    deptZone(d, cx, zf + 1.2 + POD_DEPTH / 2, (p - first) * POD_PITCH - 0.5, zf + 0.25);
  }
  // left end: printer and water cooler; right end: breakout sofa and whiteboard
  const lx = x0 + 1.3;
  box(0.7, 0.75, 0.55, mat('#e5e7eb', { roughness: 0.4 }), lx, 0.43, zf + 1.6);
  box(0.5, 0.06, 0.4, mat('#334155'), lx, 0.83, zf + 1.6);
  box(0.36, 0.9, 0.36, mat('#f8fafc', { roughness: 0.3 }), lx, 0.51, zf + 3.2);
  const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.42, 18), new THREE.MeshPhysicalMaterial({ color: '#7dd3fc', transparent: true, opacity: 0.7, roughness: 0.1 }));
  bottle.position.set(lx, 1.17, zf + 3.2); scene.add(bottle);
  const rx = x1 - 1.9, rz = zf + r.d / 2;
  await place('rugRounded', rx, rz, 0, 2.6);
  await place('loungeSofa', rx, rz + 1.0, 0, 1.8);
  await place('tableCoffee', rx, rz, 0, 1.6);
  box(1.8, 0.9, 0.04, M.white, rx, 1.45, zf + 0.2);
  box(1.84, 0.04, 0.06, M.frame, rx, 0.98, zf + 0.2);
  await place('pottedPlant', x1 - 0.5, zf + r.d - 0.6);
  // the team floor's own spots (reached from the walkway down its side aisles)
  const spot = (x, z, look, anim, say) => teamSpots.push({ pos: V(x, z), look, anim, say, route: [V(x, ZB), V(x, z)] });
  spot(lx + 0.75, zf + 1.6, V(lx, zf + 1.6), 'interact-left', '🖨️ Printing');
  spot(lx + 0.65, zf + 3.2, V(lx, zf + 3.2), 'interact-left', '💧 Getting water');
  spot(lx + 0.9, zf + 2.4, V(lx, zf + 3.2), 'emote-yes', '😄 Water-cooler chat');
  spot(rx - 0.5, zf + 0.9, V(rx, zf + 0.2), 'interact-right', '🗒️ Sketching on the whiteboard');
  spot(rx + 0.5, zf + 0.9, V(rx, zf + 0.2), 'emote-yes', '💡 Good idea!');
  spot(rx - 0.8, rz + 0.5, V(rx, rz), 'idle', '🛋️ Quick break');
  spot(rx + 0.8, rz + 0.5, V(rx, rz), 'emote-yes', '😄 Catching up');
  for (const dx of [-0.9, 0.9]) pendant(rx + dx, rz, '#e0f2fe', 1.9);
}

// ---------- town hall: tiered benches facing a stage, for all hands ----------
let hallScreen = null; // { canvas, ctx, tex }
function drawSlide(title, lines = [], foot = '') {
  if (!hallScreen) return;
  const { ctx, canvas, tex } = hallScreen, W = canvas.width, H = canvas.height;
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#05070F'); g.addColorStop(1, '#0F1629');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1F6BFF'; ctx.fillRect(0, H - 14, W, 14);
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 78px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(plain(title), W / 2, lines.length ? H * 0.3 : H * 0.45);
  ctx.font = '38px system-ui, -apple-system, Segoe UI, sans-serif'; ctx.fillStyle = '#E9EDF7';
  lines.slice(0, 3).forEach((l, i) => ctx.fillText(l.length > 44 ? l.slice(0, 42) + '…' : l, W / 2, H * 0.52 + i * 54, W - 80));
  if (foot) { ctx.font = '30px system-ui, sans-serif'; ctx.fillStyle = '#8E98B3'; ctx.fillText(foot, W / 2, H - 50); }
  tex.needsUpdate = true;
}
async function buildHall(r) {
  await buildRoom(r);
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2, zb = r.z - r.d / 2, zf = r.z + r.d / 2;
  // carpet, and frosted glass down both sides
  const carpet = box(r.w - 0.2, 0.012, r.d - 0.2, mat('#1A2236', { roughness: 0.95 }), r.x, 0.075, r.z); carpet.castShadow = false;
  const frost = new THREE.MeshStandardMaterial({ color: '#ffffff', transparent: true, opacity: 0.5, roughness: 0.9 });
  for (const x of [x0 + 0.03, x1 - 0.03]) {
    box(0.04, 2.3, r.d - 2.4, M.glass, x, 1.21, r.z + 0.6);
    box(0.06, 0.06, r.d - 2.4, M.frame, x, 2.36, r.z + 0.6);
    const b = box(0.05, 0.4, r.d - 2.4, frost, x, 1.15, r.z + 0.6); b.castShadow = false;
  }
  // stage with steps, a lectern and a big screen
  const SW = Math.min(9, r.w - 5), SD = 2.6, SH = 0.42, sz = zb + 0.3 + SD / 2;
  box(SW, SH, SD, mat('#1f2937', { roughness: 0.6 }), r.x, SH / 2 + 0.06, sz);
  box(SW, 0.03, 0.05, glow('#1F6BFF', 2.2), r.x, SH + 0.05, sz + SD / 2 + 0.01);
  const top = SH + 0.06, stairX = r.x + SW / 2 - 0.7;
  for (let i = 0; i < 3; i++) box(1.0, (SH * (i + 1)) / 3, 0.3, mat('#374151'), stairX, (SH * (i + 1)) / 6 + 0.06, sz + SD / 2 + 0.75 - i * 0.3);
  const lecX = r.x + 2.2, lecZ = sz + 0.5;
  const lec = new THREE.Group(); lec.position.set(lecX, top, lecZ); scene.add(lec);
  box(0.6, 1.0, 0.45, mat('#111827', { roughness: 0.4 }), 0, 0.5, 0, lec);
  box(0.7, 0.05, 0.55, mat('#1F6BFF'), 0, 1.02, 0.02, lec);
  shadows(lec);
  hallStage = { pos: V(lecX - 0.75, top, lecZ - 0.1), route: [V(x1 - 1.0, 0.06, ZT), V(x1 - 1.0, 0.06, sz + SD / 2 + 1.3), V(stairX, 0.06, sz + SD / 2 + 1.3), V(stairX, top, sz + SD / 2 - 0.3), V(lecX - 0.75, top, lecZ - 0.1)] };
  // the screen: a canvas we draw slides on
  const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 600;
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
  hallScreen = { canvas, ctx: canvas.getContext('2d'), tex };
  const scrW = Math.min(6.4, SW - 1.4), scrH = scrW * 600 / 1280;
  box(scrW + 0.16, scrH + 0.16, 0.08, M.frame, r.x, top + 0.55 + scrH / 2, zb + 0.32);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(scrW, scrH), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  scr.position.set(r.x, top + 0.55 + scrH / 2, zb + 0.37); scene.add(scr);
  for (const sx of [-1, 1]) {
    await place('speaker', r.x + sx * (scrW / 2 + 0.7), zb + 0.6, 0, 2.4).then((p) => (p.position.y = top));
    neonLight('#4D8CFF', r.x + sx * (SW / 2 - 0.4), 2.3, sz, 6);
  }
  drawSlide('📣 All hands', ['Next one: Friday, 4 pm', 'Everyone welcome'], 'Town Hall');
  // tiered benches, rising towards the back of the room
  const benchW = HALL_SEATS * SEAT_PITCH, rz0 = zb + 0.3 + SD + 1.4;
  const wood = mat('#b7835a', { roughness: 0.55 }), riser = mat('#1A2236', { roughness: 0.9 });
  for (let i = 0; i < HALL_ROWS; i++) {
    const rz = rz0 + i * ROW_DEPTH + ROW_DEPTH / 2, y = 0.06 + i * TIER_H;
    if (i) box(benchW + 0.5, i * TIER_H, ROW_DEPTH, riser, r.x, (i * TIER_H) / 2 + 0.06, rz);
    if (i) box(benchW + 0.5, 0.02, 0.04, glow('#1F6BFF', 1.6), r.x, y + 0.005, rz - ROW_DEPTH / 2 + 0.03);
    box(benchW, 0.07, 0.42, wood, r.x, y + BENCH_SEAT, rz + BENCH_BACK);         // seat
    box(benchW, 0.36, 0.05, wood, r.x, y + BENCH_SEAT + 0.3, rz + BENCH_BACK + 0.22); // back rest
    for (let k = 0; k <= 4; k++) box(0.06, BENCH_SEAT, 0.34, M.frame, r.x - benchW / 2 + 0.1 + (k * (benchW - 0.2)) / 4, y + BENCH_SEAT / 2, rz + BENCH_BACK);
    for (let j = 0; j < HALL_SEATS; j++) {
      const sx = r.x - benchW / 2 + SEAT_PITCH * (j + 0.5), side = j < HALL_SEATS / 2 ? -1 : 1;
      const ax = r.x + side * (benchW / 2 + 0.9);
      hallSeats.push({ pos: V(sx, y, rz), row: i, mid: Math.abs(sx - r.x), taken: null,
        route: [V(ax, 0.06, ZT), V(ax, 0.06, rz - 0.35), V(r.x + side * (benchW / 2 - 0.1), y, rz - 0.35), V(sx, y, rz - 0.35), V(sx, y, rz)] });
    }
  }
  hallSeats.sort((a, b) => a.row - b.row || a.mid - b.mid); // fill from the front, middle out
  for (const x of [x0 + 0.6, x1 - 0.6]) await place('pottedPlant', x, zf - 0.6);
}

// ---------- all hands: everyone walks to the theatre, the manager presents, then back to work ----------
const sideX = (x) => (x < 0 ? -SIDE_X : SIDE_X);
const presenterId = () => (agents.get('main')?.root ? 'main' : [...agents.values()].find((v) => v.root)?.data.id);
function takeHallSeat(who) { const s = hallSeats.find((x) => !x.taken); if (s) s.taken = who; return s; }
// agents and visitors come round the side lane: out to the corridor, along it, down the side, into the room
function toHall(v, target, route, onArrive) {
  const p = v.root.position, sx = sideX(route[0].x), pts = [];
  if (meetingDoor && Math.abs(p.x - meetingDoor.x) < 3.6 && p.z > meetingDoor.z - 0.1 && p.z < ZB) pts.push(V3(meetingDoor.x, meetingDoor.z + 0.5), V3(meetingDoor.x, 0));
  pts.push(V3(pts.length ? meetingDoor.x : p.x, 0), V3(sx, 0), V3(sx, ZT), ...route.map((q) => q.clone()));
  v.hallRoute = pts.slice(pts.length - route.length - 2); // remembered for the walk back
  v.path = pts; v.onArrive = onArrive;
}
function fromHall(v, home, onArrive) {
  const back = v.hallRoute.slice(0, -1).reverse();
  back.push(V3(back[back.length - 1].x, 0));
  if (home) back.push(V3(home.x, 0));
  v.path = back; v.onArrive = onArrive;
}
const V3 = (x, z, y = 0.06) => new THREE.Vector3(x, y, z);
function hallSlides() {
  const t = STATE?.tickets || [];
  const done = t.filter((x) => x.type !== 'subtask' && ['resolved', 'closed'].includes(x.status)).length;
  const open = t.filter((x) => x.type !== 'subtask' && x.type !== 'project' && !['resolved', 'closed'].includes(x.status)).length;
  const projects = t.filter((x) => x.type === 'project' && !['resolved', 'closed'].includes(x.status)).map((x) => x.summary.replace(/^\[[^\]]*\]\s*/, ''));
  const company = $('#company')?.textContent || 'the company';
  return [
    // Source of Truth (main) is the HR and equipment record, not an agent: count the same as Settings
    ['📣 All hands', [`Welcome to ${company}`, `${employees.length} colleagues + ${[...agents.values()].filter((v) => v.root && v.data?.id !== 'main').length} IT agents`]],
    ['🎫 Service desk', [`${done} tickets resolved`, `${open} open right now`]],
    ['🗂️ Projects', projects.length ? projects.slice(0, 3) : ['Nothing in flight']],
    ['🛡️ Stay safe', ['Report anything phishy to IT', 'Never share an MFA code']],
    ['🙌 Thanks, everyone', ['Questions? Ask IT Help in the chat']],
  ];
}
function startAllHands() {
  if (allHands.on || !hallSeats.length) return;
  allHands.on = true;
  $('#btn-hall').textContent = 'End all hands';
  const pid = presenterId();
  for (const v of agents.values()) {
    if (!v.root) continue;
    if (v.seatTaken) { v.seatTaken.taken = null; v.seatTaken = null; }
    v.inHall = true;
    if (STATE) updateLabel(v, v.data);
    if (v.data.id === pid) toHall(v, hallStage.pos, hallStage.route, () => { v.root.rotation.y = FACE_TOWARD_CAMERA; play(v, 'interact-right'); });
    else { const s = takeHallSeat(v.data.id); if (!s) { v.inHall = false; continue; } v.hallSeat = s; toHall(v, s.pos, s.route, () => { v.root.rotation.y = Math.PI; play(v, 'sit', BENCH_LIFT); }); }
  }
  for (const v of starters) {
    if (!v.wander) continue; // busy with their onboarding
    releaseSpot(v);
    const s = takeHallSeat('starter'); if (!s) continue;
    v.inHall = true; v.hallSeat = s;
    toHall(v, s.pos, s.route, () => { v.root.rotation.y = Math.PI; play(v, 'sit', BENCH_LIFT); });
  }
  // employees go from their desks straight down the aisle (see employeeStep)
  const hall = rooms.get('hall');
  tween = { from: controls.target.clone(), to: new THREE.Vector3(0, 0.8, hall.z - 1), camFrom: camera.position.clone(), camTo: new THREE.Vector3(0, 13, hall.z + 15), t: 0 };
  allHands.slide = 0;
  const slides = hallSlides();
  drawSlide(slides[0][0], slides[0][1], 'Finding a seat…');
  clearInterval(allHands.timer);
  let tickN = 0;
  allHands.timer = setInterval(() => {
    tickN++;
    if (tickN < 4) return; // give everyone time to walk over and sit down
    const s = hallSlides(), i = allHands.slide++;
    if (i >= s.length) return endAllHands();
    drawSlide(s[i][0], s[i][1], `${i + 1} / ${s.length}`);
    const pv = agents.get(pid);
    if (pv?.root && pv.inHall && !pv.path.length) {
      play(pv, i % 2 ? 'interact-left' : 'interact-right');
      pv.el.innerHTML = `<div class="bubble">${esc(plain(s[i][0]))}</div><div class="name">${esc(pv.data.name)}</div>`;
    }
  }, 9000);
}
function endAllHands() {
  if (!allHands.on) return;
  allHands.on = false;
  clearInterval(allHands.timer);
  $('#btn-hall').textContent = 'All hands';
  drawSlide('📣 All hands', ['Next one: Friday, 4 pm', 'Everyone welcome'], 'Town Hall');
  for (const v of agents.values()) {
    if (!v.inHall) continue;
    if (v.hallSeat) { v.hallSeat.taken = null; v.hallSeat = null; }
    fromHall(v, v.stand, () => { v.inHall = false; if (STATE) updateLabel(v, v.data); applyStatus(v, v.status); });
  }
  for (const v of starters) {
    if (!v.inHall) continue;
    if (v.hallSeat) { v.hallSeat.taken = null; v.hallSeat = null; }
    fromHall(v, null, () => { v.inHall = false; v.wander = true; v.nextMove = performance.now() + 1000; });
  }
}
function employeeToHall(v) {
  const s = takeHallSeat(v.name); if (!s) return false;
  if (v.spot) { v.spot.taken = null; v.spot = null; }
  const ax = v.seat.route[0].x;
  const route = [V3(ax, ZB), V3(ax, ZT), ...s.route.map((q) => q.clone())];
  const fromDesk = v.seat.pos.z > ZT ? [V3(v.seat.podAisle, v.seat.pos.z), V3(v.seat.podAisle, ZT)] : [V3(ax, v.seat.pos.z), V3(ax, ZT)]; // desks beside the hall are already past the walkway
  v.path = v.where === 'desk' ? [...fromDesk, ...s.route.map((q) => q.clone())] : empRouteTo(v, route);
  v.inHall = true; v.hallSeat = s; v.where = 'hall'; v.spotRoute = route;
  empSay(v, '');
  v.onArrive = () => { v.root.rotation.y = Math.PI; play(v, 'sit', BENCH_LIFT); if (Math.random() < 0.3) empSay(v, ['👋 Morning all', '☕ Brought my coffee', '👀 Good turnout'][Math.floor(Math.random() * 3)]); };
  return true;
}
function employeeFromHall(v, now) {
  if (v.hallSeat) { v.hallSeat.taken = null; v.hallSeat = null; }
  v.path = empRouteTo(v, v.seat.route);
  v.inHall = false;
  v.onArrive = () => { v.where = 'desk'; v.spotRoute = null; v.root.rotation.y = v.seat.face; play(v, 'sit'); };
  v.nextMove = now + 15000 + Math.random() * 20000;
}

// ---------- employees: sit and work, chat, print, get water, visit the lounge and kitchen ----------
const EMPLOYEE_NAMES = ['Amir', 'Maya', 'Tom', 'Zara', 'Ben', 'Chloe', 'Omar', 'Lucy', 'Raj', 'Ella', 'Jack', 'Nina', 'Sean', 'Aisha', 'Dan', 'Grace', 'Kofi', 'Mia', 'Luis', 'Hana', 'Owen', 'Ivy', 'Theo', 'Freya', 'Yusuf', 'Isla', 'Kai', 'Ruby', 'Femi', 'Lena', 'Max', 'Anya', 'Joel', 'Esme', 'Arjun', 'Cleo'];
const DESK_SAYS = ['💻 Heads down', '📞 On a call', '📧 Clearing emails', '📊 Updating the deck', '⌨️ Typing away', '🎧 In the zone', '🤔 Thinking…', '✅ Ticked one off'];
function empSay(v, text) {
  v.el.innerHTML = `${text ? `<div class="bubble">${esc(plain(text))}</div>` : ''}<div class="name emp">${esc(v.name)}</div>`;
  if (text) setTimeout(() => { if (v.saying === text) empSay(v, ''); }, 3500);
  v.saying = text;
}
async function spawnEmployees() {
  // name them after the people in HR, so you can test the chat as them by first name, and sit them with their department
  let staff = [];
  try { const list = STATIC ? STATIC.people : await (await fetch('/chat/api/people')).json(); staff = list.filter((p) => p.office).map((p) => ({ name: p.first_name, dept: p.department })); } catch {}
  for (const n of EMPLOYEE_NAMES) if (staff.length < EMPLOYEES && !staff.some((x) => x.name === n)) staff.push({ name: n });
  const free = deskSeats.slice();
  const pick = (dept) => { let i = free.findIndex((s) => s.dept === dept && (deskSeats.indexOf(s) % 5) !== 4); if (i < 0) i = free.findIndex((s) => (deskSeats.indexOf(s) % 5) !== 4); if (i < 0) i = 0; return free.splice(i, 1)[0]; };
  // people without a known department are spread over the departments
  const seats = staff.map((x, i) => pick(x.dept || COMPANY_DEPTS[i % COMPANY_DEPTS.length].name));
  for (let i = 0; i < Math.min(staff.length, deskSeats.length); i++) {
    const look = CHARACTERS[(i * 5 + 3) % CHARACTERS.length];
    const gltf = await load(`models/characters/${look}.glb`);
    const model = SkeletonUtils.clone(gltf.scene);
    const bb = new THREE.Box3().setFromObject(model);
    model.scale.setScalar((CHAR_H * (0.93 + (i % 4) * 0.025)) / (bb.max.y - bb.min.y));
    shadows(model);
    const root = new THREE.Group();
    root.add(model);
    const seat = seats[i];
    seat.taken = true;
    root.position.copy(seat.pos);
    root.rotation.y = seat.face;
    scene.add(root);
    const mixer = new THREE.AnimationMixer(model);
    const clips = Object.fromEntries(gltf.animations.map((c) => [c.name, mixer.clipAction(c)]));
    const el = label('', 'tag emp-tag', root, CHAR_H + 0.15);
    const v = { root, model, mixer, clips, el, current: null, path: [], status: 'idle', employee: true, name: staff[i].name, seat, where: 'desk', nextMove: performance.now() + 4000 + Math.random() * 20000 };
    empSay(v, '');
    play(v, 'sit');
    employees.push(v);
  }
}
// From wherever they are to a place: back out to the walkway, along it, then the place's own route in.
function empRouteTo(v, route) {
  const p = v.root.position;
  const out = v.where === 'desk' ? v.seat.route.slice(0, -1).reverse() : v.spotRoute ? v.spotRoute.slice(0, -1).reverse() : [];
  if (!out.length || Math.abs(out[out.length - 1].z - ZB) > 0.01) out.push(new THREE.Vector3(out.length ? out[out.length - 1].x : p.x, 0.06, ZB));
  return [...out, new THREE.Vector3(route[0].x, 0.06, ZB), ...route];
}
function employeeStep(v, now) {
  if (v.path.length) return;
  if (allHands.on && !v.inHall && !v.hallTried) { v.hallTried = true; employeeToHall(v); return; }
  if (!allHands.on && v.hallTried) { v.hallTried = false; if (v.inHall) employeeFromHall(v, now); return; }
  if (v.inHall || now < v.nextMove) return;
  if (v.spot) { v.spot.taken = null; v.spot = null; }
  const r = Math.random();
  if (v.where !== 'desk') {
    // back to the desk
    v.path = empRouteTo(v, v.seat.route);
    v.onArrive = () => { v.where = 'desk'; v.spotRoute = null; v.root.rotation.y = v.seat.face; play(v, 'sit'); };
    v.nextMove = now + 15000 + Math.random() * 25000;
    empSay(v, '');
    return;
  }
  if (r < 0.55) { // keep working, sometimes say what they're on
    if (Math.random() < 0.35) empSay(v, DESK_SAYS[Math.floor(Math.random() * DESK_SAYS.length)]);
    v.nextMove = now + 8000 + Math.random() * 14000;
    return;
  }
  // somewhere to go: the team floor's own spots, or the lounge and kitchen
  const pool = r < 0.8 ? teamSpots : hotspots;
  const free = pool.filter((h) => !h.taken);
  const h = free[Math.floor(Math.random() * free.length)];
  if (!h) { v.nextMove = now + 5000; return; }
  h.taken = v; v.spot = h;
  const route = h.route || [new THREE.Vector3(h.pos.x, 0.06, ZB), h.pos.clone()];
  v.path = empRouteTo(v, route);
  v.root.position.y = 0.06;
  empSay(v, '');
  v.onArrive = () => {
    v.where = 'spot'; v.spotRoute = route;
    v.root.rotation.y = Math.atan2(h.look.x - h.pos.x, h.look.z - h.pos.z);
    play(v, h.anim);
    empSay(v, h.say);
    v.nextMove = performance.now() + 6000 + Math.random() * 9000;
  };
}

function addLamp(x, y, z) {
  const l = new THREE.PointLight('#ffd9a0', 0, 7, 1.6);
  l.position.set(x, y, z);
  scene.add(l);
  return l;
}

// ---------- characters ----------
async function makeCharacter(view, idx) {
  const a = view.data;
  if (a.planned) {
    const el = label(`<div class="name">${esc(a.emoji)} ${esc(a.name)}</div>`, 'tag planned', view.chair, 1.0);
    el.dataset.id = a.id;
    return;
  }
  const gltf = await load(`models/characters/${a.id === 'main' ? 'character-worker' : CHARACTERS[idx % CHARACTERS.length]}.glb`);
  const model = SkeletonUtils.clone(gltf.scene);
  const bb = new THREE.Box3().setFromObject(model);
  model.scale.setScalar(CHAR_H / (bb.max.y - bb.min.y));
  shadows(model);
  const root = new THREE.Group();
  root.add(model);
  root.position.copy(view.stand);
  root.rotation.y = view.face ?? FACE_TOWARD_CAMERA;
  scene.add(root);
  const mixer = new THREE.AnimationMixer(model);
  const clips = Object.fromEntries(gltf.animations.map((c) => [c.name, mixer.clipAction(c)]));
  // status ring
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.42, 40), new THREE.MeshBasicMaterial({ color: STATUS_COLOR.idle, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  root.add(ring);
  const el = label('', 'tag', root, CHAR_H + 0.25 + (view.tagY || 0));
  el.dataset.id = a.id;
  // hovering a tag shows the agent's full name
  el.addEventListener('pointerenter', () => {
    clearTimeout(view.leaveT);
    if (hoverId === a.id) return;
    const prev = agents.get(hoverId); // straight from one tag to the next: the last one goes back to its short name
    hoverId = a.id;
    if (prev?.el && prev.data) updateLabel(prev, prev.data);
    updateLabel(view, view.data || a);
  });
  el.addEventListener('pointerleave', () => {
    clearTimeout(view.leaveT);
    view.leaveT = setTimeout(() => { if (hoverId === a.id) { hoverId = null; updateLabel(view, view.data || a); } }, 300);
  });
  model.traverse((c) => (c.userData.agentId = a.id));
  Object.assign(view, { root, model, mixer, clips, ring, el, current: null, path: [], status: 'idle', pose: 'stand' });
  play(view, 'idle');
}

function play(view, name, lift = CHAIR_LIFT) {
  if (view.model) view.model.position.y = name === 'sit' ? lift : 0; // sit on the seat, not inside the chair
  const next = view.clips[name] || view.clips.idle;
  if (!next || view.current === next) return;
  next.reset().setEffectiveWeight(1).fadeIn(0.25).play();
  if (view.current) view.current.fadeOut(0.25);
  view.current = next;
}

function goTo(view, target, then, { meeting = false } = {}) {
  const p = view.root.position;
  const corridorZ = 0;
  const pts = [];
  const inMeeting = (v) => meetingDoor && Math.abs(v.x - meetingDoor.x) < 3.6 && v.z > meetingDoor.z - 0.1;
  if (meeting || inMeeting(p)) {
    // in and out of the meeting pod only through its door
    if (inMeeting(p)) pts.push(new THREE.Vector3(meetingDoor.x, 0.06, meetingDoor.z + 0.5), new THREE.Vector3(meetingDoor.x, 0.06, corridorZ));
    else pts.push(new THREE.Vector3(p.x, 0.06, corridorZ));
    if (meeting) pts.push(new THREE.Vector3(meetingDoor.x, 0.06, corridorZ), new THREE.Vector3(meetingDoor.x, 0.06, meetingDoor.z + 0.5));
    else pts.push(new THREE.Vector3(target.x, 0.06, corridorZ));
  } else {
    const sameRoom = Math.abs(p.z - target.z) < ROOM_D * 0.9 && Math.sign(p.z || -1) === Math.sign(target.z || -1);
    if (!sameRoom) pts.push(new THREE.Vector3(p.x, p.y, corridorZ), new THREE.Vector3(target.x, p.y, corridorZ));
  }
  pts.push(target.clone());
  view.path = pts;
  view.onArrive = then;
}

function applyStatus(view, status) {
  if (!view.root) return;
  view.status = status;
  view.ring.material.color.set(STATUS_COLOR[status] || STATUS_COLOR.idle);
  view.screen.material.color.set(['working', 'briefing', 'reporting'].includes(status) ? '#8fd3ff' : '#1d2a3a');
  if (view.inHall) return; // at all hands: back to it afterwards
  // release meeting seat if leaving a meeting
  if (status !== 'meeting' && view.seatTaken) { view.seatTaken.taken = null; view.seatTaken = null; }
  if (status === 'meeting') {
    const seat = view.seatTaken || meetingSeats.find((s) => !s.taken);
    if (seat) { seat.taken = view.data.id; view.seatTaken = seat; goTo(view, seat.pos, () => { view.root.rotation.y = seat.face; play(view, 'sit'); }, { meeting: true }); }
  } else {
    // everyone else works standing at their desk, facing you
    const anim = { idle: 'idle', working: 'interact-right', briefing: 'interact-left', reporting: 'emote-yes', done: 'emote-yes', problem: 'emote-no' }[status] || 'idle';
    goTo(view, view.stand, () => { view.root.rotation.y = view.face ?? FACE_TOWARD_CAMERA; play(view, anim); });
  }
}

// ---------- new-starter bots (wait in the lounge while an onboarding runs) ----------
// each onboarding demo brings a new group; after onboarding they take a free desk in their department and stay
const STARTER_GROUPS = [
  [['Sam Patel', 'Sales'], ['Priya Shah', 'Engineering'], ['Leo Martins', 'Marketing']],
  [['Noah Reid', 'Finance'], ['Ava Collins', 'Design'], ['Ravi Kumar', 'Customer Success']],
  [['Ella Brooks', 'Operations'], ['Marcus Lee', 'Engineering'], ['Sofia Rossi', 'People']],
  [['Jonah Price', 'Sales'], ['Mei Chen', 'Marketing'], ['Tariq Aziz', 'Engineering']],
];
let starterGroup = 0;
const starterSet = () => STARTER_GROUPS[starterGroup % STARTER_GROUPS.length];
const STARTER_LOOKS = ['character-female-c', 'character-male-e', 'character-female-f'];
const entrance = () => { const r = rooms.get('lounge'); return new THREE.Vector3(r.x, 0.06, r.z + r.d / 2 + 1.2); };
let spawning = false;
// ready = already waiting in the lounge (page load, or an onboarding starting); otherwise they walk in through the door
async function spawnStarters(ready = false) {
  if (ready) for (const v of starters) if (v.arriving) { v.root.position.copy(v.loungeSpot); v.path = []; v.arriving = false; play(v, 'idle'); }
  if (starters.length || spawning || !hotspots.length) return;
  spawning = true;
  for (let i = 0; i < 3; i++) {
    const gltf = await load(`models/characters/${STARTER_LOOKS[i]}.glb`);
    const model = SkeletonUtils.clone(gltf.scene);
    const bb = new THREE.Box3().setFromObject(model);
    model.scale.setScalar((CHAR_H * 0.95) / (bb.max.y - bb.min.y));
    shadows(model);
    const root = new THREE.Group();
    root.add(model);
    const dx = (i - 1) * 0.55, lounge = rooms.get('lounge'), sx = sideX(lounge.x);
    root.position.set(dx, 0.06, Z_FRONT + 9 + i * 1.2); // outside, on the path
    scene.add(root);
    const mixer = new THREE.AnimationMixer(model);
    const clips = Object.fromEntries(gltf.animations.map((c) => [c.name, mixer.clipAction(c)]));
    const [full, dept] = starterSet()[i];
    const el = label(`<div class="name starter">New · ${esc(full.split(' ')[0])}</div>`, 'tag', root, CHAR_H + 0.2);
    const v = { root, model, mixer, clips, el, current: null, path: [], status: 'idle', starter: true, name: full.split(' ')[0], dept, wander: true, nextMove: performance.now() + 800 + i * 1500 };
    starters.push(v);
    play(v, 'idle');
    // in through the revolving door, along the front, up the side lane and into the lounge
    v.loungeSpot = V3(lounge.x + dx * 2, lounge.z - 0.6);
    if (ready) root.position.copy(v.loungeSpot);
    else {
      v.arriving = true;
      v.path = [...doorRoute(false, dx), V3(sx, FRONT_LANE() + dx), V3(sx + dx, 0), V3(lounge.x + dx * 2, 0), v.loungeSpot];
      v.onArrive = () => { v.arriving = false; play(v, 'idle'); };
    }
  }
  spawning = false;
}
// starters keep moving: pool, table tennis, the kitchen for drinks, the lounge
function starterSay(v, text) {
  v.el.innerHTML = `${text ? `<div class="bubble">${esc(plain(text))}</div>` : ''}<div class="name starter">New · ${esc(v.name)}</div>`;
}
function wanderStep(v, now) {
  if (!v.wander || v.inHall || v.path.length || now < v.nextMove || !hotspots.length) return;
  if (v.spot) { v.spot.taken = null; v.spot = null; }
  const free = hotspots.filter((h) => !h.taken);
  const h = free[Math.floor(Math.random() * free.length)];
  if (!h) { v.nextMove = now + 2000; return; }
  h.taken = v; v.spot = h;
  starterSay(v, '');
  const p = v.root.position;
  v.root.position.y = 0.06;
  v.path = [new THREE.Vector3(p.x, 0.06, 0), new THREE.Vector3(h.pos.x, 0.06, 0), h.pos.clone()]; // via the walkway
  v.onArrive = () => {
    v.root.rotation.y = Math.atan2(h.look.x - h.pos.x, h.look.z - h.pos.z);
    play(v, h.anim);
    starterSay(v, h.say);
    setTimeout(() => { if (v.spot === h && !v.path.length) starterSay(v, ''); }, 4000);
    v.nextMove = performance.now() + 7000 + Math.random() * 7000;
  };
}
function releaseSpot(v) { v.wander = false; if (v.spot) { v.spot.taken = null; v.spot = null; } starterSay(v, ''); }
function startersToMeeting() {
  for (const v of starters) {
    if (v.seatTaken) continue;
    releaseSpot(v);
    const seat = [...meetingSeats].reverse().find((s) => !s.taken);
    if (!seat) continue;
    seat.taken = 'starter'; v.seatTaken = seat;
    v.root.position.y = 0.06;
    goTo(v, seat.pos, () => { v.root.rotation.y = seat.face; play(v, 'sit'); }, { meeting: true });
  }
}
// after onboarding the new starters go to a free desk in their department and start work
function startersToDesks() {
  const group = starters.splice(0);
  if (group.length) starterGroup++;
  group.forEach((v, n) => {
    releaseSpot(v);
    v.root.position.y = 0.06;
    play(v, 'emote-yes');
    const seat = deskSeats.find((s) => !s.taken && s.dept === v.dept) || deskSeats.find((s) => !s.taken);
    setTimeout(() => {
      if (v.seatTaken) { v.seatTaken.taken = null; v.seatTaken = null; }
      if (!seat) { v.wander = true; starters.push(v); return; } // every desk taken: they stay about the office
      seat.taken = true;
      const p = v.root.position, pts = [];
      // out of the meeting pod by its door, through the gap beside it, then the desk's own route
      if (meetingDoor && Math.abs(p.x - meetingDoor.x) < 3.6 && p.z > meetingDoor.z - 0.1 && p.z < ZB) pts.push(V3(meetingDoor.x, meetingDoor.z + 0.5), V3(meetingDoor.x, 0));
      const m = rooms.get('meeting'), gapX = m.x + m.w / 2 + GAP / 2 + (n - 1) * 0.35;
      pts.push(V3(pts.length ? meetingDoor.x : p.x, 0), V3(gapX, 0), V3(gapX, ZB), V3(seat.route[0].x, ZB), ...seat.route.map((q) => q.clone()));
      Object.assign(v, { starter: false, employee: true, wander: false, seat, where: 'walking', spotRoute: null, inHall: false, nextMove: performance.now() + 25000 + Math.random() * 15000 });
      v.el.className = 'tag emp-tag';
      v.path = pts;
      v.onArrive = () => { v.where = 'desk'; v.root.rotation.y = seat.face; play(v, 'sit'); empSay(v, ['💻 First day, setting up', '👋 Hi team!', '🎉 Laptop works!'][n % 3]); };
      employees.push(v);
    }, 2500);
  });
}
const dismissStarters = startersToDesks;
const feedSeen = new Set();
const feedKey = (f) => `${f.at}|${f.agent}|${f.text}`;
function watchOnboarding(feed) {
  const fresh = feed.filter((f) => !feedSeen.has(feedKey(f)));
  fresh.forEach((f) => feedSeen.add(feedKey(f)));
  for (const f of fresh) {
    const t = f.text || '';
    if (/offboarding|leaver/i.test(t)) continue;
    if (/onboarding[^.]*complete/i.test(t)) dismissStarters();
    else if (/handover|hand over|welcome session|meeting pod/i.test(t)) startersToMeeting();
    else if (/new starter|opened onboarding|onboarding opened|starter onboarding/i.test(t)) spawnStarters(true);
  }
}

// "Clear bubbles": hide everything said so far; only newer activity shows (kept across reloads)
let bubblesClearedAt = Number(store.get('vit-bubbles-cleared') || 0);
const atMs = (at) => (typeof at === 'number' ? at : Date.parse(at) || 0);
function clearBubbles() {
  bubblesClearedAt = Date.now();
  store.set('vit-bubbles-cleared', String(bubblesClearedAt));
  for (const v of agents.values()) if (v.el && v.data) updateLabel(v, v.data);
  for (const v of employees) empSay(v, '');
  for (const v of starters) starterSay(v, '');
}
function updateLabel(view, a) {
  if (!view.el) return;
  const last = a.activity?.at(-1);
  const bubble = last && atMs(last.at) > bubblesClearedAt && a.status !== 'idle' && !view.inHall ? `<div class="bubble">${esc(plain(last.text))}</div>` : ''; // quiet in the audience
  const full = bubble || a.id === selected || a.id === hoverId || a.status === 'problem';
  view.el.innerHTML = `${bubble}<div class="name" title="${esc(a.name)}"><i class="dot" style="background:${STATUS_COLOR[a.status] || STATUS_COLOR.idle}"></i>${esc(full ? a.name : shortName(a.name))}</div>`;
}

// ---------- tidy name tags ----------
// Idle agents show a short name ("Triage", "Access"); the full name shows on hover, when selected,
// and while they have something to say. Then, every frame, tags that would sit on top of each other
// are moved up or down a line, most important first; colleagues' tags that still don't fit fade out.
function shortName(n) {
  const s = String(n).replace(/^(help ?desk|it)\s+/i, '').replace(/\s+(manager|engineer|coordinator|specialist|analyst)$/i, '').trim();
  return s || n;
}
function tagRank(el) {
  if (el.classList.contains('room-label') || el.classList.contains('dept-label')) return el.classList.contains('zone-hidden') ? -1 : 9; // signs never move; hidden ones take no space
  const id = el.dataset.id;
  if (id) {
    if (id === selected || id === hoverId) return 8;
    const st = agents.get(id)?.data?.status;
    if (st === 'problem' || el.querySelector('.bubble')) return 6;
    return st && st !== 'idle' ? 5 : 3;
  }
  if (el.querySelector('.starter')) return 4;
  return el.querySelector('.bubble') ? 2 : 1; // colleagues on the team floor
}
// moves to try, in px, nearest first: stay, up or down a line, then sideways, then up two lines
const TAG_STEPS = [[0, 0], [0, 24], [0, -22], ['L', 0], ['R', 0], ['L', 24], ['R', 24], [0, 48], ['L', -22], ['R', -22]];
function declutter() {
  const items = [];
  for (const el of labels.domElement.children) {
    if (el.style.display === 'none') continue;
    const dx = Number(el.dataset.dx || 0), dy = Number(el.dataset.dy || 0), r = el.getBoundingClientRect();
    if (!r.width) continue;
    items.push({ el, rank: tagRank(el), x0: r.left - dx + 2, x1: r.right - dx - 2, y0: r.top + dy + 1, y1: r.bottom + dy - 1 });
  }
  items.sort((a, b) => b.rank - a.rank);
  const placed = [];
  const overlap = (x0, y0, x1, y1) => placed.reduce((n, p) => n + Math.max(0, Math.min(x1, p.x1) - Math.max(x0, p.x0)) * Math.max(0, Math.min(y1, p.y1) - Math.max(y0, p.y0)), 0);
  for (const it of items) {
    const curDx = Number(it.el.dataset.dx || 0), curDy = Number(it.el.dataset.dy || 0);
    if (it.rank === -1) continue;
    if (it.rank === 9) { placed.push(it); continue; }
    // the tag under the pointer never moves, or it would slip out from under it
    if (it.el.dataset.id && it.el.dataset.id === hoverId) { if (it.el.classList.contains('hide')) it.el.classList.remove('hide'); placed.push({ x0: it.x0 + curDx, x1: it.x1 + curDx, y0: it.y0 - curDy, y1: it.y1 - curDy }); continue; }
    const w = it.x1 - it.x0 + 6;
    let best = null;
    // home spot if it's free; otherwise stay put while the current spot is still free, so tags don't hop about
    if (!overlap(it.x0, it.y0, it.x1, it.y1)) best = { dx: 0, dy: 0, o: 0 };
    else if (!it.el.classList.contains('hide') && (curDx || curDy) && !overlap(it.x0 + curDx, it.y0 - curDy, it.x1 + curDx, it.y1 - curDy)) best = { dx: curDx, dy: curDy, o: 0 };
    if (!best) for (const [sx, dy] of TAG_STEPS) {
      const dx = sx === 'L' ? -w / 2 : sx === 'R' ? w / 2 : 0;
      const o = overlap(it.x0 + dx, it.y0 - dy, it.x1 + dx, it.y1 - dy);
      if (!best || o < best.o) best = { dx, dy, o };
      if (!o) break;
    }
    const hide = best.o > 0 && it.rank <= 2; // only colleagues' tags fade; agents always stay visible
    const { dx, dy } = hide ? { dx: 0, dy: 0 } : best;
    if (Number(it.el.dataset.dx || 0) !== dx || Number(it.el.dataset.dy || 0) !== dy) {
      it.el.dataset.dx = dx; it.el.dataset.dy = dy;
      it.el.style.translate = dx || dy ? `${dx}px ${-dy}px` : '';
    }
    if (it.el.classList.contains('hide') !== hide) it.el.classList.toggle('hide', hide);
    if (!hide) placed.push({ x0: it.x0 + dx, x1: it.x1 + dx, y0: it.y0 - dy, y1: it.y1 - dy });
  }
}

// ---------- panels ----------
// Sandbox copy (VIT_SANDBOX_DAYS): say so, and when it next starts fresh
function sandboxChip(sb) {
  const el = document.getElementById('sandboxChip'); if (!el) return;
  el.hidden = !sb;
  if (!sb) return;
  const d = new Date(sb.next_wipe), left = Math.max(0, Math.ceil((d - Date.now()) / 864e5));
  el.textContent = `Sandbox · fresh start ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
  el.title = `A test copy: it wipes its tickets, chat and simulated company every ${sb.days} days and starts again with the demo company (${left} day${left === 1 ? '' : 's'} left). Sign-ins and Settings are kept. Senior IT can reset it now in Settings.`;
}
$('.legend').innerHTML = [['idle', 'Idle'], ['working', 'Working'], ['done', 'Done'], ['problem', 'Problem']].map(([s, l]) => `<span><i class="dot" style="background:${STATUS_COLOR[s]}"></i>${l}</span>`).join('');
let STATE = null;
// AI use is recorded at the end of each agent run, beside the tickets: pick it up every 5 seconds
if (!STATIC) setInterval(async () => {
  try { const s = await (await fetch('/api/state')).json(); if (STATE && s.tickets) { STATE.tickets = s.tickets; aiTotal(STATE.tickets); if ($('#board').open) renderBoard(); } } catch { /* restarting */ }
}, 5000);

function renderPanels() {
  if (!STATE) return;
  sandboxChip(STATE.sandbox);
  $('#company').textContent = STATE.company;
  $('#team').innerHTML = STATE.agents.filter((a) => !a.planned).map((a) =>
    `<li data-id="${esc(a.id)}" class="${selected === a.id ? 'sel' : ''}"><i class="dot" style="background:${STATUS_COLOR[a.status]}"></i><div>${esc(a.name)}<small>${esc(a.status)}</small></div></li>`).join('');
  if (!STATE.feed.length && STATE.cleared_at) $('#feed').innerHTML = '<li class="muted">Cleared. New activity shows here.</li>';
  if (STATE.feed.length)
    $('#feed').innerHTML = STATE.feed.slice().reverse().map((f) => {
      const a = STATE.agents.find((x) => x.id === f.agent);
      return `<li><time>${hhmm(f.at)}</time><b>${esc(a ? a.name : f.agent || '')}</b> ${esc(plain(f.text))}</li>`;
    }).join('');
  const a = STATE.agents.find((x) => x.id === selected);
  if (a) $('#detail').innerHTML = `<b>${esc(a.name)}</b><p>${esc(a.role)}</p><p>Status: <b style="color:${STATUS_COLOR[a.status]}">${esc(a.status)}</b></p>
    <div class="muted">Recent activity</div><ul>${a.activity.slice().reverse().map((x) => `<li>${hhmm(x.at)} ${esc(x.text)}</li>`).join('') || '<li>Nothing yet.</li>'}</ul>`;
  aiTotal(STATE.tickets);
  if ($('#board').open) renderBoard();
}
const COLS = [['To do', ['new', 'triaged']], ['In progress', ['in_progress', 'waiting_on_user', 'escalated']], ['Done', ['resolved', 'closed']]];
// AI tokens and cost used on tickets (all agent runs), per ticket and in total at the top of the page
const kTok = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
// AI cost of fixing one ticket: its own agent runs plus the work it caused (subtasks, handoffs, projects opened
// for it, change requests raised for it). The top bar shows the ticket you're watching, never the running total.
function ticketCost(id, tickets) {
  const all = tickets || [], seen = new Set([id]), queue = [id];
  const root = all.find((t) => t.id === id), named = new RegExp(`\\b${id}\\b`);
  // tickets opened for this one that name it in their title (a senior IT task "... for HD-1055"), and their handoffs
  for (const c of all) if (c.id !== id && !c.parent && (c.created_at || '') >= (root?.created_at || '') && named.test(c.summary || '')) { seen.add(c.id); queue.push(c.id); }
  while (queue.length) {
    const k = queue.shift(), from = new RegExp(`\\bFrom ${k}\\b`);
    for (const c of all) if (!seen.has(c.id) && (c.parent === k || c.meta?.change?.related_ticket === k || (c.type === 'project' && from.test(c.description || '')))) { seen.add(c.id); queue.push(c.id); }
  }
  const u = all.filter((t) => seen.has(t.id) && t.ai_usage).map((t) => t.ai_usage);
  return { tokens: u.reduce((n, x) => n + x.tokens, 0), usd: u.reduce((n, x) => n + x.cost_usd, 0), runs: u.reduce((n, x) => n + x.runs, 0), linked: seen.size - 1 };
}
const costText = (c) => `$${c.usd.toFixed(2)} · ${kTok(c.tokens)} tokens`;
const aiUse = (t) => {
  if (t.parent) return t.ai_usage ? `<div class="meta">AI: $${t.ai_usage.cost_usd.toFixed(2)} · ${kTok(t.ai_usage.tokens)} tokens</div>` : '';
  const c = ticketCost(t.id, STATE?.tickets);
  return c.runs ? `<div class="meta" title="${c.runs} agent run(s)${c.linked ? ` on this ticket and ${c.linked} linked` : ''}. Claude's estimate at API prices.">AI cost to fix: ${costText(c)} · ${c.runs} run${c.runs === 1 ? '' : 's'}</div>` : '';
};
let watchingTicket = null; // the ticket open in the chat's progress panel (3D office)
function aiTotal(tickets) {
  const el = document.getElementById('ai-total'); if (!el) return;
  const list = tickets || [], cut = STATE?.cleared_at || '';
  const top = list.filter((t) => !t.parent && !t.meta?.change?.related_ticket && (t.created_at || '') > cut).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const id = watchingTicket && list.some((t) => t.id === watchingTicket) ? watchingTicket : top[0]?.id;
  const u = list.map((t) => t.ai_usage).filter(Boolean), all = u.reduce((n, x) => n + x.cost_usd, 0);
  if (!id) { el.innerHTML = '<span class="cost-none">No ticket yet</span>'; el.title = `All tickets so far: $${all.toFixed(2)}`; return; }
  const c = ticketCost(id, list);
  el.innerHTML = `<b>${esc(id)}</b><span class="cost">${c.runs ? costText(c) : '$0.00 so far'}</span>`;
  el.title = `AI cost to fix ${id}: ${c.runs} agent run(s)${c.linked ? ` across it and ${c.linked} linked ticket(s)` : ''}. Claude's estimate at API prices. All tickets so far: $${all.toFixed(2)}.`;
}
function steps(t) {
  const subs = STATE.tickets.filter((x) => x.parent === t.id).sort((a, b) => a.step - b.step);
  if (!subs.length) return '';
  const done = subs.filter((x) => ['resolved', 'closed'].includes(x.status)).length;
  return `<div class="meta">Subtasks ${done}/${subs.length}</div><ol class="subs">${subs.map((x) =>
    `<li class="${['resolved', 'closed'].includes(x.status) ? 'ok' : x.status}">${esc(x.summary.replace(/^\[\d+\/\d+\] /, ''))} <span class="muted">· ${esc(x.assignee)}</span>${x.approval_needed ? ' ⚠' : ''}</li>`).join('')}</ol>`;
}
// "Clear all" hides what was on the board; a ticket (or one of its steps) that changes after that shows again
let showCleared = false;
const isCleared = (t) => !!STATE.cleared_at && t.updated_at <= STATE.cleared_at && !STATE.tickets.some((x) => x.parent === t.id && x.updated_at > STATE.cleared_at);
$('#show-cleared').onclick = () => { showCleared = !showCleared; renderBoard(); };
function renderBoard() {
  const main = STATE.tickets.filter((t) => t.type !== 'subtask'), hidden = main.filter(isCleared).length;
  $('#show-cleared').hidden = !hidden;
  $('#show-cleared').textContent = showCleared ? 'Hide cleared tickets' : `Show cleared tickets (${hidden})`;
  $('#board-cols').innerHTML = COLS.map(([title, sts]) => {
    const ts = main.filter((t) => sts.includes(t.status) && (showCleared || !isCleared(t)));
    return `<div class="col"><h4>${title} ${ts.length}</h4>${ts.map((t) => `<div class="card ${esc(t.priority)}"><b>${esc(t.id)}</b> ${esc(t.summary)}
      <div class="meta">${esc(t.priority)} · ${esc(t.category)} · ${esc(t.status.replace(/_/g, ' '))} · ${esc(t.assignee)}</div>
      ${steps(t)}${aiUse(t)}${t.approval_needed ? '<div class="flag">Needs human approval</div>' : ''}</div>`).join('') || '<span class="muted">—</span>'}</div>`;
  }).join('');
}

function select(id) {
  const prev = selected;
  selected = id;
  for (const k of [prev, id]) { const v2 = agents.get(k); if (v2?.el && v2.data) updateLabel(v2, v2.data); }
  const v = agents.get(id);
  if (v?.root) {
    const p = v.root.position;
    tween = { from: controls.target.clone(), to: new THREE.Vector3(p.x, 0.8, p.z), camFrom: camera.position.clone(), camTo: new THREE.Vector3(p.x + 4, 6, p.z + 8), t: 0 };
  }
  renderPanels();
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-id]');
  if (el) select(el.dataset.id);
});
const ray = new THREE.Raycaster();
// room and area signs show only while the pointer is over that part of the floor
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.07), floorHit = new THREE.Vector3();
let zoneShown = null, zonePending = null;
function showZone(z) {
  if (z === zoneShown) return;
  zoneShown?.el.classList.add('zone-hidden');
  z?.el.classList.remove('zone-hidden');
  zoneShown = z;
}
function zoneAt(clientX, clientY) {
  ray.setFromCamera(new THREE.Vector2((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1), camera);
  if (!ray.ray.intersectPlane(floorPlane, floorHit)) return null;
  let best = null; // the smallest area under the pointer wins (a team's patch inside the team floor)
  for (const z of zones) if (floorHit.x >= z.x0 && floorHit.x <= z.x1 && floorHit.z >= z.z0 && floorHit.z <= z.z1 && (!best || z.area < best.area)) best = z;
  return best;
}
window.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  const onScene = e.target === renderer.domElement || e.target.closest?.('.tag');
  const tagZone = e.target.closest?.('.room-label,.dept-label') ? zoneShown : undefined; // over the sign itself: keep it
  if (zonePending) cancelAnimationFrame(zonePending);
  zonePending = requestAnimationFrame(() => { zonePending = null; showZone(tagZone !== undefined ? tagZone : onScene && !e.buttons ? zoneAt(e.clientX, e.clientY) : null); });
});
document.documentElement.addEventListener('mouseleave', () => showZone(null)); // pointer left the window
renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || moved > 6) return;
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
  const hit = ray.intersectObjects([...agents.values()].filter((v) => v.model).map((v) => v.model), true)[0];
  if (hit?.object.userData.agentId) select(hit.object.userData.agentId);
});
let moved = 0, downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; moved = 0; });
renderer.domElement.addEventListener('pointermove', (e) => { if (downAt) moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]); });

$('#btn-board').onclick = () => { $('#board').showModal(); renderBoard(); };
$('#close-board').onclick = () => $('#board').close();
let night = false;
$('#btn-time').onclick = () => { night = !night; $('#btn-time').textContent = night ? 'Day' : 'Night'; };
$('#btn-tour').onclick = () => { controls.autoRotate = !controls.autoRotate; };
$('#btn-clear').onclick = clearBubbles;
if (STATIC) $('#btn-clear-all').remove();
else $('#btn-clear-all').onclick = async () => {
  const b = $('#btn-clear-all'), was = 'Clear chat, feed and board';
  b.disabled = true;
  let ok = false;
  try { ok = (await fetch('/api/clear', { method: 'POST', headers: { 'x-vit-office': '1' } })).ok; } catch { /* restarting */ }
  b.textContent = ok ? 'Cleared' : 'Didn\'t work, try again'; b.disabled = false;
  setTimeout(() => { b.textContent = was; }, 2500);
};
$('#btn-hall').onclick = () => (allHands.on ? endAllHands() : startAllHands());
const post = (ev) => (STATIC ? Promise.resolve(localEvent(ev)) : fetch('/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev) }));
// the public demo's stand-in for the server: same rules as applyEvent in office/server.mjs, for status events
function localEvent(ev) {
  if (ev.type !== 'status' || !STATE) return;
  const at = new Date().toISOString();
  const s = { ...STATE, agents: STATE.agents.map((a) => ({ ...a })), feed: (STATE.feed || []).slice(-99) };
  const a = s.agents.find((x) => x.id === ev.agent);
  if (!a) return;
  a.status = ev.status;
  if (ev.text) a.activity = [...(a.activity || []), { at, text: ev.text }].slice(-20);
  s.feed.push({ at, agent: a.id, status: a.status, text: ev.text || a.status });
  onState(s);
}
// ---------- stop demos: one switch for every device, kept by the server (chat/demo.mjs) ----------
let demosOff = false;
function showDemos(off) {
  demosOff = off;
  document.body.classList.toggle('live', off);
  $('#chatLive').hidden = !off;
  $('#btn-stop-demos').classList.toggle('off', off);
  $('#btn-stop-demos').textContent = off ? 'Turn demos on' : 'Stop demos';
}
async function checkDemos() { try { const r = await fetch('/chat/api/demos'); if (r.ok) showDemos((await r.json()).off); } catch { /* restarting */ } }
if (STATIC) $('#btn-stop-demos').remove();
else {
  $('#btn-stop-demos').onclick = async () => {
    const b = $('#btn-stop-demos'), off = !demosOff;
    b.disabled = true;
    try {
      const r = await fetch('/chat/api/demos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ off }) });
      if (!r.ok) throw new Error();
      showDemos((await r.json()).off);
    } catch { b.textContent = 'Didn\'t work, try again'; } finally { b.disabled = false; }
  };
  checkDemos(); setInterval(checkDemos, 4000);
}
// ---------- push tasks: work waiting for the AI (scripts/ticket-listener.mjs) ----------
let pushSaid = 0; // keep the answer to a press on screen for a moment
const nTasks = (n) => `${n} task${n === 1 ? '' : 's'}`;
function showTasks(t, pressed = false) {
  const b = $('#btn-push'), note = $('#tasksNote');
  b.classList.toggle('waiting', t.waiting > 0);
  b.textContent = t.waiting ? `Push tasks (${t.waiting})` : 'Push tasks';
  const at = t.retry_at && new Date(t.retry_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  let text = '';
  if (pressed) { pushSaid = Date.now() + 5000; text = t.working || t.waiting ? `Pushed. ${nTasks(t.working)} running, ${t.waiting} waiting.` : 'Nothing is waiting. The team is up to date.'; }
  else if (Date.now() < pushSaid) return;
  else if (t.problem) text = `⏸ ${t.problem[0].toUpperCase()}${t.problem.slice(1)}. ${t.waiting ? `${nTasks(t.waiting)} waiting` : 'Nothing is waiting'}.${at ? ` The team tries again at ${at}.` : ' Trying now…'}`;
  note.textContent = text; note.hidden = !text;
}
if (STATIC) $('#btn-push').remove();
else {
  const ask = async (method) => { const r = await fetch('/chat/api/tasks', { method }); if (!r.ok) throw new Error(); return r.json(); };
  const look = async () => { try { showTasks(await ask('GET')); } catch { /* restarting */ } };
  $('#btn-push').onclick = async () => {
    $('#btn-push').disabled = true;
    try { showTasks(await ask('POST'), true); } catch { $('#tasksNote').textContent = 'Could not reach the team. Try again in a moment.'; $('#tasksNote').hidden = false; pushSaid = Date.now() + 5000; }
    $('#btn-push').disabled = false;
  };
  look(); setInterval(look, 4000);
}
// the agents a stopped office demo had moved go back to waiting
const demoIdle = (ids) => Promise.all([...new Set(ids)].map((agent) => post({ type: 'status', agent, status: 'idle', text: 'Waiting for the next request' })));
$('#btn-demo').onclick = async () => {
  const names = starterSet().map(([n]) => n), first = names.map((n) => n.split(' ')[0]);
  const all = `${names[0]}, ${names[1]} and ${names[2]}`, firsts = `${first[0]}, ${first[1]} and ${first[2]}`;
  const steps = [
    { agent: 'main', status: 'briefing', text: `New starters on Monday: ${all}` },
    { agent: 'onboarding-coordinator', status: 'working', text: 'Added 3 new starters to HR, opened onboarding for each (7 steps)' },
    { agent: 'it-asset-manager', status: 'working', text: `Registering ${firsts} with Firstbase` },
    { agent: 'onboarding-coordinator', status: 'reporting', text: 'Emailed each new starter to choose a laptop' },
    { agent: 'it-asset-manager', status: 'working', text: 'Laptops shipped with DHL, tracking emailed' },
    { agent: 'help-desk-tech', status: 'working', text: `Adding ${firsts} to All Staff + their teams` },
    { agent: 'it-asset-manager', status: 'meeting', text: 'Laptop handover in the Meeting Pod' },
    { agent: 'help-desk-tech', status: 'meeting', text: 'Laptop handover: first sign-in + MFA set-up' },
    { agent: 'onboarding-coordinator', status: 'meeting', text: 'Welcome session with the new starters' },
    { agent: 'help-desk-lead', status: 'reporting', text: 'Final check done, welcome emails sent' },
    { agent: 'it-asset-manager', status: 'done', text: 'Laptops handed over' },
    { agent: 'help-desk-tech', status: 'done', text: 'Everyone signed in' },
    { agent: 'onboarding-coordinator', status: 'done', text: `Onboarding COMPLETE: ${firsts}` },
    { agent: 'help-desk-lead', status: 'idle', text: 'Waiting for the next request' },
    { agent: 'it-asset-manager', status: 'idle', text: 'Waiting for the next request' },
    { agent: 'help-desk-tech', status: 'idle', text: 'Waiting for the next request' },
    { agent: 'onboarding-coordinator', status: 'idle', text: 'Waiting for the next request' },
    { agent: 'main', status: 'idle', text: 'Waiting for the next request' },
  ];
  for (const [i, s] of steps.entries()) { if (demosOff) return demoIdle(steps.slice(0, i).map((x) => x.agent)); await post({ type: "status", ...s }); await new Promise((r) => setTimeout(r, 2300)); }
};

// Offboarding: the lock and the device return happen at the same time (same step group).
$('#btn-demo-off').onclick = async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const beats = [
    [{ agent: 'main', status: 'briefing', text: 'Jordan Blake is leaving on Friday' }],
    [{ agent: 'onboarding-coordinator', status: 'working', text: 'HR record checked: Jordan Blake, Sales, last day Fri. Offboarding opened (6 steps)' }],
    [
      { agent: 'help-desk-lead', status: 'working', text: '🔒 Locking Jordan: sign-in blocked, signed out everywhere, groups + shared data removed, 2 devices locked' },
      { agent: 'it-asset-manager', status: 'working', text: '📦 Firstbase return started. Emailing Jordan: Firstbase will contact you to book a pickup date' },
      { agent: 'onboarding-coordinator', status: 'reporting', text: 'Steps 2a + 2b running at the same time' },
    ],
    [
      { agent: 'help-desk-lead', status: 'done', text: 'Account, data and devices locked' },
      { agent: 'it-asset-manager', status: 'reporting', text: 'Leaver email sent. Waiting for Jordan to book a pickup with Firstbase' },
    ],
    [{ agent: 'it-asset-manager', status: 'working', text: 'Firstbase: pickup booked for Mon. Prepaid return kit on its way' }],
    [{ agent: 'it-asset-manager', status: 'working', text: 'Courier collected the MacBook Air. In transit to Firstbase' }],
    [{ agent: 'it-asset-manager', status: 'done', text: 'Equipment returned to Firstbase' }],
    [{ agent: 'help-desk-lead', status: 'reporting', text: 'Final check done. Manager emailed, HR set to left' }],
    [
      { agent: 'onboarding-coordinator', status: 'done', text: 'Offboarding COMPLETE: Jordan Blake' },
      { agent: 'help-desk-lead', status: 'done', text: 'Offboarding COMPLETE' },
    ],
    [
      { agent: 'help-desk-lead', status: 'idle', text: 'Waiting for the next request' },
      { agent: 'it-asset-manager', status: 'idle', text: 'Waiting for the next request' },
      { agent: 'onboarding-coordinator', status: 'idle', text: 'Waiting for the next request' },
      { agent: 'main', status: 'idle', text: 'Waiting for the next request' },
    ],
  ];
  for (const [i, beat] of beats.entries()) { if (demosOff) return demoIdle(beats.slice(0, i).flat().map((x) => x.agent)); await Promise.all(beat.map((s) => post({ type: 'status', ...s }))); await wait(2400); }
};

// ---------- live state ----------
function onState(s) {
  const first = !STATE;
  STATE = s;
  if (first) (s.feed || []).forEach((f) => feedSeen.add(feedKey(f))); // only react to new activity
  else watchOnboarding(s.feed || []);
  for (const a of s.agents) {
    const v = agents.get(a.id);
    if (!v) continue;
    v.data = a;
    if (v.root && v.status !== a.status) applyStatus(v, a.status);
    updateLabel(v, a);
  }
  renderPanels();
}

// ---------- extra spaces: fill the empty ends of the back rows, and the grounds outside ----------
const blinkers = []; // server-rack lights
const clouds = [];
async function buildExtras(width) {
  const V = (x, z) => new THREE.Vector3(x, 0.06, z);
  const themes = [techBar, serverRoom, library, phoneBooths];
  let k = 0;
  for (const row of [1, 0]) {
    const list = [...rooms.values()].filter((r) => r.row === row);
    const lo = Math.min(...list.map((r) => r.x - r.w / 2)), hi = Math.max(...list.map((r) => r.x + r.w / 2)), z = list[0].z;
    for (const [a, b] of [[-width / 2, lo - GAP], [hi + GAP, width / 2]]) {
      const w = b - a;
      if (w < 4.6 || k >= themes.length) continue;
      const theme = themes[k++];
      const r = { id: `extra-${k}`, row, x: (a + b) / 2, z, w, d: ROOM_D, ...theme.zone };
      rooms.set(r.id, r);
      await buildRoom(r);
      await theme(r, V);
    }
  }
  // along the glass on each side lane: bookshelves and reading lamps on the left, lockers and vending machines on the right
  const xw = width / 2 + SIDE - 0.35;
  for (let z = ZB + 1.5, i = 0; z < Z_FRONT - 3; z += 2.6, i++) {
    await place(['bookcaseOpen', 'pottedPlant', 'bookcaseClosedWide', 'lampRoundFloor'][i % 4], -xw, z, -Math.PI / 2);
    if (i % 3 === 2) { await place('pottedPlant', xw, z, 0); continue; }
    const g = new THREE.Group(); g.position.set(xw - 0.05, 0, z); scene.add(g);
    if (i % 3 === 0) { // lockers
      for (let j = 0; j < 4; j++) { box(0.45, 1.9, 0.48, mat(['#2563eb', '#0ea5e9', '#2563eb', '#0ea5e9'][j]), 0, 1.0, -0.72 + j * 0.48, g); box(0.02, 0.18, 0.04, M.frame, -0.24, 1.15, -0.72 + j * 0.48, g); }
    } else { // vending machine with a lit front
      box(0.7, 1.95, 0.95, mat('#b91c1c', { roughness: 0.4 }), 0, 1.03, 0, g);
      const front = box(0.02, 1.2, 0.6, glow('#fde68a', 0.9), -0.36, 1.25, -0.1, g); front.castShadow = false;
    }
  }
  await buildGrounds(width);
  setInterval(() => { for (const b of blinkers) b.material.emissiveIntensity = Math.random() < 0.3 ? 0.2 : 2.2; }, 450);
}
// the side of a zone that faces the walkway, and the back wall (+1 or -1 along z)
const inward = (r) => (r.row === 0 ? 1 : -1);

// IT Tech Bar: the walk-up help counter, with laptops on the bench and a queue screen
async function techBar(r, V) {
  const f = inward(r), zBack = r.z - f * (r.d / 2), zc = zBack + f * 1.6, cw = Math.min(r.w - 2, 5.5);
  box(cw, 0.95, 0.7, mat('#0f172a', { roughness: 0.5 }), r.x, 0.53, zc);
  box(cw + 0.1, 0.06, 0.8, mat('#f8fafc', { roughness: 0.25 }), r.x, 1.03, zc);
  box(cw - 0.2, 0.02, 0.03, glow('#38bdf8', 2.5), r.x, 0.09, zc + f * 0.33);
  for (let i = 0; i < 3; i++) { const lp = await place('laptop', r.x - cw / 2 + 0.8 + i * ((cw - 1.6) / 2), zc, f > 0 ? 0 : Math.PI); lp.position.y = 1.06; }
  for (const dx of [-1.2, 0, 1.2]) await place('stoolBar', r.x + dx, zc + f * 0.75);
  // shelves of spare kit behind the counter, and a queue screen
  for (const dx of [-1.4, 1.4]) await place('bookcaseOpenLow', r.x + dx, zBack + f * 0.45, f > 0 ? 0 : Math.PI);
  const scr = box(1.6, 0.9, 0.06, mat('#0b1220'), r.x, 1.9, zBack + f * 0.12); const inner = box(1.5, 0.8, 0.02, glow('#1d4ed8', 1.2), r.x, 1.9, zBack + f * 0.16); inner.castShadow = scr.castShadow = false;
  for (let i = 0; i < 3; i++) await place('cardboardBoxClosed', r.x + r.w / 2 - 0.7, zBack + f * (0.6 + i * 0.55), 0, 1.6);
  await place('pottedPlant', r.x - r.w / 2 + 0.5, zBack + f * (r.d - 0.6));
  neonLight('#7dd3fc', r.x, 2.1, zc, 4);
  hotspots.push(
    { pos: V(r.x - 0.6, zc + f * 1.3), look: V(r.x - 0.6, zc), anim: 'interact-right', say: '💻 Picking up a laptop at the Tech Bar' },
    { pos: V(r.x + 0.9, zc + f * 1.3), look: V(r.x + 0.9, zc), anim: 'idle', say: '🔌 Swapping a charger' },
  );
}
// Server room: glass box with racks of blinking lights and a cooling unit
async function serverRoom(r, V) {
  const f = inward(r), zBack = r.z - f * (r.d / 2);
  const dark = mat('#111827', { roughness: 0.35, metalness: 0.6 }), cols = ['#22c55e', '#38bdf8', '#f59e0b', '#22c55e'];
  const n = Math.max(2, Math.min(5, Math.floor((r.w - 1.6) / 1.0)));
  for (const rowZ of [zBack + f * 1.3, zBack + f * 3.1]) {
    for (let i = 0; i < n; i++) {
      const x = r.x - ((n - 1) * 1.0) / 2 + i * 1.0;
      box(0.8, 2.0, 0.9, dark, x, 1.06, rowZ);
      for (let j = 0; j < 7; j++) {
        const led = box(0.05, 0.03, 0.01, glow(cols[(i + j) % cols.length], 2.2), x - 0.25 + (j % 3) * 0.12, 0.4 + j * 0.24, rowZ + f * 0.46);
        led.castShadow = false; blinkers.push(led);
      }
    }
  }
  box(0.9, 1.8, 0.7, mat('#cbd5e1', { roughness: 0.4 }), r.x + r.w / 2 - 0.7, 0.96, zBack + f * 0.6); // cooling unit
  const floorTiles = box(r.w - 0.2, 0.012, r.d - 0.4, mat('#9ca3af', { roughness: 0.6 }), r.x, 0.075, r.z); floorTiles.castShadow = false;
  neonLight('#60a5fa', r.x, 2.2, r.z, 5);
  hotspots.push({ pos: V(r.x - 0.8, zBack + f * 2.2), look: V(r.x - 0.8, zBack + f * 1.3), anim: 'interact-right', say: '🖥️ Checking the servers' });
}
// Quiet library: bookcases, reading chairs and lamps
async function library(r, V) {
  const f = inward(r), zBack = r.z - f * (r.d / 2), n = Math.floor((r.w - 1) / 1.6);
  for (let i = 0; i < n; i++) await place(i % 2 ? 'bookcaseOpen' : 'bookcaseClosedWide', r.x - ((n - 1) * 1.6) / 2 + i * 1.6, zBack + f * 0.4, f > 0 ? 0 : Math.PI);
  await place('rugRounded', r.x, r.z + f * 0.6, 0, 2.6);
  for (const dx of [-1.2, 1.2]) await place('loungeDesignChair', r.x + dx, r.z + f * 0.6, dx < 0 ? Math.PI / 2 : -Math.PI / 2);
  await place('tableCoffee', r.x, r.z + f * 0.6);
  for (const dx of [-1.9, 1.9]) await place('lampRoundFloor', r.x + dx, r.z - f * 0.3);
  const bk = await place('books', r.x, r.z + f * 0.6); bk.position.y = 0.45;
  hotspots.push({ pos: V(r.x - 1.2, r.z + f * 0.6), look: V(r.x, r.z + f * 0.6), anim: 'idle', say: '📚 Reading up in the library' });
}
// Phone booths: small glass pods for calls
async function phoneBooths(r, V) {
  const f = inward(r), zBack = r.z - f * (r.d / 2), n = Math.max(1, Math.min(4, Math.floor((r.w - 0.6) / 1.9)));
  for (let i = 0; i < n; i++) {
    const x = r.x - ((n - 1) * 1.9) / 2 + i * 1.9, z = zBack + f * 1.2;
    box(1.6, 2.2, 0.05, mat('#334155'), x, 1.16, zBack + f * 0.3);
    for (const sx of [-0.8, 0.8]) box(0.04, 2.2, 1.8, M.glass, x + sx, 1.16, z);
    box(1.6, 0.06, 1.8, mat('#1e293b'), x, 2.29, z);
    await place('chairCushion', x, z, f > 0 ? 0 : Math.PI);
    pendant(x, z, '#fef9c3', 2.05);
  }
}
// outside: a car park, trees and benches, so the grounds aren't bare
async function buildGrounds(width) {
  const W = width + 2 * SIDE, zf = Z_FRONT;
  M.asphalt.map.repeat.set(10, 3);
  const asphalt = box(W / 2 - 3, 0.02, 9, M.asphalt, -(W / 4 + 1.5), 0.015, zf + 6); asphalt.castShadow = false;
  // the street out front: road, centre line, pavement and street lamps that come on at night
  const RZ = zf + 14, RL = W + 60;
  const road = box(RL, 0.02, 5.4, M.asphalt, 0, 0.012, RZ); road.castShadow = false;
  for (const dz of [-3.0, 3.0]) { const kerb = box(RL, 0.07, 0.6, mat('#d6d3cb', { roughness: 0.9 }), 0, 0.035, RZ + dz); kerb.castShadow = false; }
  for (let x = -RL / 2 + 1; x < RL / 2; x += 3.2) { const dash = box(1.5, 0.006, 0.12, mat('#f8fafc'), x, 0.026, RZ); dash.castShadow = false; }
  for (const lx of [-W / 2 + 2, -W / 6, W / 6, W / 2 - 2]) {
    const dark = mat('#1f2937', { roughness: 0.5, metalness: 0.5 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 3.4, 10), dark); pole.position.set(lx, 1.7, RZ - 3.2); pole.castShadow = true; scene.add(pole);
    box(0.06, 0.06, 1.0, dark, lx, 3.4, RZ - 2.75);
    box(0.3, 0.06, 0.5, glow('#ffe2b0', 1.4), lx, 3.36, RZ - 2.3);
    const l = new THREE.PointLight('#ffd9a0', 0, 16, 1.5); l.position.set(lx, 3.2, RZ - 2.3); scene.add(l); lamps.push(l);
  }
  // a few clouds drifting over
  const cloudMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true, fog: false });
  for (let i = 0; i < 9; i++) {
    const c = new THREE.Group();
    for (let j = 0; j < 5; j++) { const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(1.6 + Math.random() * 1.6, 1), cloudMat); puff.position.set((j - 2) * 2.1 + Math.random(), Math.random() * 0.8, Math.random() * 2 - 1); puff.scale.y = 0.55; c.add(puff); }
    c.position.set(-80 + i * 20 + Math.random() * 8, 26 + Math.random() * 10, -60 + ((i * 37) % 100)); c.userData.speed = 0.5 + Math.random() * 0.6;
    scene.add(c); clouds.push(c);
  }
  const bays = Math.floor((W / 2 - 4) / 2.6), carCols = ['#ef4444', '#3b82f6', '#f8fafc', '#111827', '#facc15', '#10b981'];
  for (let i = 0; i < bays; i++) {
    const x = -W / 2 + 1.6 + i * 2.6;
    for (const zr of [zf + 3.6, zf + 8.4]) {
      const line = box(0.08, 0.01, 2.6, mat('#f8fafc'), x - 1.3, 0.03, zr); line.castShadow = false;
      if ((i * 7 + Math.round(zr)) % 3 === 0) continue; // some bays are free
      const c = mat(carCols[(i + Math.round(zr)) % carCols.length], { roughness: 0.35, metalness: 0.4 });
      box(1.5, 0.55, 2.4, c, x, 0.4, zr); box(1.3, 0.45, 1.3, c, x, 0.88, zr - 0.1);
      box(1.25, 0.38, 1.32, mat('#93c5fd', { roughness: 0.1, metalness: 0.2 }), x, 0.88, zr - 0.1);
      for (const [wx, wz] of [[-0.75, -0.8], [0.75, -0.8], [-0.75, 0.8], [0.75, 0.8]]) {
        const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.18, 14), mat('#111827')); wh.rotation.z = Math.PI / 2; wh.position.set(x + wx, 0.25, zr + wz); scene.add(wh);
      }
    }
  }
  // a little park on the other side: trees, benches, a path
  const tree = (x, z, h = 1) => {
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 1.1 * h, 8), mat('#7c4a2d')); trunk.position.set(x, 0.55 * h, z); trunk.castShadow = true; scene.add(trunk);
    const leaf = mat(['#4d9e48', '#3f8f3a', '#5fae52'][Math.abs(Math.round(x * 3 + z)) % 3], { flatShading: true });
    for (const [dx, dy, dz, r] of [[0, 1.55, 0, 0.9], [0.45, 2.05, 0.2, 0.6], [-0.4, 1.95, -0.25, 0.55], [0.05, 2.5, -0.05, 0.5]]) {
      const top = new THREE.Mesh(new THREE.IcosahedronGeometry(r * h, 1), leaf); top.position.set(x + dx * h, dy * h, z + dz * h); top.castShadow = true; scene.add(top);
    }
  };
  const bench = (x, z, rot) => {
    const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rot; scene.add(g);
    box(1.6, 0.06, 0.45, M.wood, 0, 0.45, 0, g); box(1.6, 0.4, 0.06, M.wood, 0, 0.7, -0.2, g);
    for (const sx of [-0.7, 0.7]) box(0.06, 0.45, 0.4, mat('#334155'), sx, 0.22, 0, g);
  };
  for (let i = 0; i < 4; i++) { tree(4 + i * (W / 2 - 6) / 3, zf + 4.2, 1.1); tree(5.5 + i * (W / 2 - 6) / 3, zf + 9.5, 0.9); }
  for (let i = 0; i < 3; i++) bench(5 + i * (W / 2 - 6) / 2.5, zf + 7, 0);
  const walk = box(W / 2 - 4, 0.025, 1.4, mat('#e7e0d0', { roughness: 0.9 }), W / 4 + 1, 0.02, zf + 7.8); walk.castShadow = false;
  // trees round the back and sides
  for (let i = 0; i <= 10; i++) { tree(-W / 2 - 4 + i * (W + 8) / 10, Z_BACK - 4, 1.2 + (i % 3) * 0.15); }
  for (const sx of [-1, 1]) for (let i = 0; i < 5; i++) tree(sx * (W / 2 + 4.5), Z_BACK + i * (zf - Z_BACK) / 4, 1 + (i % 2) * 0.2);
}

async function build(s) {
  const width = layout(s.departments, s.agents);
  await buildBuilding(width);
  for (const d of s.departments) await buildDeptRoom(rooms.get(d.id), s.agents.filter((a) => a.department === d.id));
  await buildMeeting(rooms.get('meeting'));
  await buildLounge(rooms.get('lounge'));
  await buildKitchen(rooms.get('kitchen'));
  await buildTeamFloor(rooms.get('team'));
  await buildHall(rooms.get('hall'));
  await buildSideDepts();
  await buildExtras(width);
  let i = 0;
  for (const v of agents.values()) await makeCharacter(v, i++);
  spawnStarters(true); // the new starters are already in the lounge when the page opens
  spawnEmployees();
  const zc = (Z_FRONT + Z_BACK) / 2;
  const dist = Math.max(30, width * 1.15);
  camera.position.set(0, dist * 0.66, zc + 2 + dist * 0.74);
  controls.target.set(0, 0, zc + 1.4); // a little forward, so the entrance is in view
  officeW = width;
  $('#loading').style.opacity = 0;
  setTimeout(() => $('#loading').remove(), 700);
}

let tween = null;
const clock = new THREE.Clock();

// ---------- walk mode: walk around the office yourself, as the boss ----------
// B or the Walk button starts it; arrows or W A S D move, Shift runs, Esc (or B) stops. Walk up to an agent to see
// what they're doing. The camera follows behind you; the normal view comes back where you stopped.
let officeW = 40, walker = null;
const walkKeys = new Set();
const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
async function startWalk() {
  if (walker || !STATE) return;
  walker = { loading: true };
  const gltf = await load('models/characters/character-worker.glb');
  const model = SkeletonUtils.clone(gltf.scene);
  const bb = new THREE.Box3().setFromObject(model);
  model.scale.setScalar(CHAR_H / (bb.max.y - bb.min.y));
  shadows(model);
  const root = new THREE.Group(); root.add(model);
  root.position.set(0, 0.06, ZB); // on the walkway in front of the rooms, facing into the office
  root.rotation.y = Math.PI;
  scene.add(root);
  const mixer = new THREE.AnimationMixer(model);
  const clips = Object.fromEntries(gltf.animations.map((c) => [c.name, mixer.clipAction(c)]));
  walker = { root, model, mixer, clips, current: null, heading: Math.PI, near: null, saved: { cam: camera.position.clone(), target: controls.target.clone(), rotate: controls.autoRotate } };
  play(walker, 'idle');
  tween = null; controls.autoRotate = false; controls.enabled = false;
  $('#btn-walk').classList.add('on'); $('#btn-walk').textContent = 'Stop walking';
  $('#walkHud').hidden = false; $('#walkNear').innerHTML = '';
}
function stopWalk() {
  if (!walker || walker.loading) return;
  const p = walker.root.position;
  scene.remove(walker.root);
  controls.target.set(p.x, 0.8, p.z);
  controls.enabled = true; controls.autoRotate = walker.saved.rotate;
  walker = null; walkKeys.clear();
  $('#btn-walk').classList.remove('on'); $('#btn-walk').textContent = 'Walk';
  $('#walkHud').hidden = true;
}
$('#btn-walk').onclick = () => (walker ? stopWalk() : startWalk());
addEventListener('keydown', (e) => {
  if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'b') { e.preventDefault(); return walker ? stopWalk() : startWalk(); }
  if (!walker) return;
  if (k === 'escape') return stopWalk();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd', 'shift'].includes(k)) { e.preventDefault(); walkKeys.add(k); }
});
addEventListener('keyup', (e) => walkKeys.delete(e.key.toLowerCase()));
addEventListener('blur', () => walkKeys.clear());
function walkStep(dt) {
  const w = walker;
  if (!w || w.loading) return;
  const fwd = (walkKeys.has('arrowup') || walkKeys.has('w') ? 1 : 0) - (walkKeys.has('arrowdown') || walkKeys.has('s') ? 1 : 0);
  const turn = (walkKeys.has('arrowleft') || walkKeys.has('a') ? 1 : 0) - (walkKeys.has('arrowright') || walkKeys.has('d') ? 1 : 0);
  const run = walkKeys.has('shift');
  w.heading += turn * dt * 2.4;
  w.root.rotation.y = w.heading;
  const p = w.root.position;
  if (fwd) {
    const speed = (run ? 2.4 : 1) * WALK_SPEED * (fwd < 0 ? 0.6 : 1);
    p.x += Math.sin(w.heading) * fwd * speed * dt;
    p.z += Math.cos(w.heading) * fwd * speed * dt;
    p.x = Math.max(-officeW / 2 + 0.6, Math.min(officeW / 2 - 0.6, p.x));
    p.z = Math.max(Z_BACK + 0.6, Math.min(Z_FRONT - 0.6, p.z));
    play(w, run ? (w.clips.sprint ? 'sprint' : 'walk') : 'walk');
    if (w.current) w.current.timeScale = run && !w.clips.sprint ? 1.8 : 1;
  } else play(w, 'idle');
  w.mixer.update(dt);
  // camera behind and above, looking a little ahead
  // high enough to see over desks and partitions
  const back = new THREE.Vector3(p.x - Math.sin(w.heading) * 4.6, p.y + 5.2, p.z - Math.cos(w.heading) * 4.6);
  camera.position.lerp(back, Math.min(1, dt * 5));
  camera.lookAt(p.x + Math.sin(w.heading) * 2.2, p.y + 0.6, p.z + Math.cos(w.heading) * 2.2);
  // the nearest agent within reach: who they are and what they're doing
  let best = null, bestD = 2.4;
  for (const v of agents.values()) {
    if (!v.root) continue;
    const d = Math.hypot(v.root.position.x - p.x, v.root.position.z - p.z);
    if (d < bestD) { bestD = d; best = v; }
  }
  const id = best?.data.id || null;
  const a = id && STATE.agents.find((x) => x.id === id);
  const last = a?.activity?.[a.activity.length - 1];
  const sig = a ? `${id}|${a.status}|${last?.at || ''}` : '';
  if (sig !== w.near) {
    w.near = sig;
    $('#walkNear').innerHTML = a ? `<b>${esc(a.emoji)} ${esc(a.name)}</b> · <span style="color:${STATUS_COLOR[a.status]}">${esc(a.status)}</span><p>${esc(last ? last.text : a.role || '')}</p>` : '';
  }
}
function tick() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const nowMs = performance.now();
  for (const v of starters) wanderStep(v, nowMs);
  for (const v of employees) employeeStep(v, nowMs);
  if (revolver) revolver.rotation.y += dt * 0.55;
  for (const v of [...agents.values(), ...starters, ...employees]) {
    if (!v.mixer) continue;
    if (v.path.length) {
      const target = v.path[0];
      const p = v.root.position;
      const dir = new THREE.Vector3(target.x - p.x, 0, target.z - p.z);
      const d = dir.length();
      if (d < 0.05) {
        p.y = target.y;
        v.path.shift();
        if (!v.path.length) v.onArrive?.();
      } else {
        play(v, 'walk');
        dir.normalize();
        const step = Math.min(d, WALK_SPEED * dt);
        p.y += (target.y - p.y) * (step / d); // up and down steps and stage stairs
        p.addScaledVector(dir, step);
        v.root.rotation.y = Math.atan2(dir.x, dir.z);
      }
    }
    v.mixer.update(dt);
    const pulse = ['working', 'problem', 'briefing'].includes(v.status) ? 0.75 + 0.25 * Math.sin(clock.elapsedTime * (v.status === 'problem' ? 9 : 4)) : 0.9;
    if (v.ring) v.ring.material.opacity = pulse;
  }
  // day/night
  const T = night ? NIGHT : DAY;
  scene.background.lerp(T.bg, 0.05);
  scene.fog.color.lerp(T.fog, 0.05);
  sun.intensity += (T.sun - sun.intensity) * 0.05;
  hemi.intensity += (T.hemi - hemi.intensity) * 0.05;
  fill.intensity += (T.fill - fill.intensity) * 0.05;
  sky.material.uniforms.top.value.lerp(T.top, 0.05);
  sky.material.uniforms.bottom.value.copy(scene.background);
  sky.position.copy(camera.position);
  for (const c of clouds) { c.position.x += c.userData.speed * dt; if (c.position.x > 110) c.position.x = -110; }
  scene.environmentIntensity += (T.env - scene.environmentIntensity) * 0.05;
  for (const l of lamps) { const want = l.userData.neon ? Math.max(T.lamps, 2.5) : T.lamps; l.intensity += (want - l.intensity) * 0.05; }
  if (tween && !walker) {
    tween.t = Math.min(1, tween.t + dt * 1.6);
    const k = 1 - Math.pow(1 - tween.t, 3);
    controls.target.lerpVectors(tween.from, tween.to, k);
    camera.position.lerpVectors(tween.camFrom, tween.camTo, k);
    if (tween.t >= 1) tween = null;
  }
  if (walker) walkStep(dt); else controls.update();
  renderer.render(scene, camera);
  labels.render(scene, camera);
  declutter();
  requestAnimationFrame(tick);
}

function connect() {
  if (STATIC) {
    $('#live').textContent = '● Demo'; $('#live').classList.add('on');
    const box = $('#chatBox'); if (box) box.remove(); document.querySelectorAll('a[href="/2d"]').forEach((e) => e.remove());
    const s = STATIC.state;
    S0 = s;
    build(s).then(() => { tick(); onState(s); setTimeout(() => $('#btn-demo').click(), 6000); });
    return;
  }
  const es = new EventSource('/api/stream');
  let version = ''; // reload after an update, so an open page never keeps old buttons
  es.addEventListener('version', (m) => { if (version && version !== m.data) location.reload(); version = m.data; });
  es.onopen = () => { $('#live').textContent = '● Live'; $('#live').classList.add('on'); };
  es.onmessage = async (m) => {
    const s = JSON.parse(m.data);
    if (!S0) { S0 = s; await build(s); tick(); }
    onState(s);
  };
  es.onerror = () => { $('#live').textContent = '● Reconnecting'; $('#live').classList.remove('on'); };
}
connect();

{
  // Live feed and Team panels fold down to their title; the choice is remembered on this browser
  for (const b of document.querySelectorAll('.foldBtn')) {
    const panel = document.getElementById(b.dataset.fold), key = 'vit-fold-' + b.dataset.fold;
    const set = (folded) => { panel.classList.toggle('folded', folded); b.textContent = folded ? '+' : '–'; b.title = folded ? 'Expand' : 'Collapse'; b.setAttribute('aria-expanded', String(!folded)); try { localStorage.setItem(key, folded ? '1' : ''); } catch {} };
    try { if (localStorage.getItem(key) === '1') set(true); } catch {}
    b.onclick = () => set(!panel.classList.contains('folded'));
  }
}

// ---------- test chat: talk to the IT agents from the office ----------
{
  const box = $('#chatBox'), who = $('#chatWho'), log = $('#chatLog'), text = $('#chatText');
  if (box && !STATIC) {
    who.value = localStorage.getItem('vit-chat-user-name') || who.value;
    // pick anyone from HR by first name (the people walking around the office are in HR too)
    fetch('/chat/api/people').then((r) => r.json()).then((list) => {
      if (!Array.isArray(list)) return;
      $('#chatPeople').innerHTML = '<option value="Senior IT">Senior IT · approves changes and gives the team tasks</option>' + list.map((p) => `<option value="${esc(p.first_name)}">${esc(p.name)} · ${esc(p.job_title || '')}, ${esc(p.department || '')}</option>`).join('');
    }).catch(() => {});
    who.onchange = () => { localStorage.setItem('vit-chat-user-name', who.value.trim()); lastChat = ''; prevMsgs = []; justClosed.clear(); loadChat(); };
    // like the Live feed and Team panels, the chat remembers whether it was folded away on this browser
    const chatMin = (min) => { box.classList.toggle('min', min); $('#chatToggle').textContent = min ? '+' : '–'; try { localStorage.setItem('vit-chat-min', min ? '1' : ''); } catch {} };
    try { if (localStorage.getItem('vit-chat-min') === '1') chatMin(true); } catch {}
    $('#chatToggle').onclick = () => chatMin(!box.classList.contains('min'));
    let lastChat = '';
    let cleared = null, shown = 0; // "Clear all": only newer messages show
    // When a ticket closes, the service drops its messages from the chat. Keep the conversation on screen for
    // 10 more minutes, so you can read how it ended (and it stays in a screen recording).
    let prevMsgs = [];
    const justClosed = new Map(); // ticket id -> { msgs, until }
    async function loadChat() {
      try {
        const r = await fetch('/chat/api/messages?user=' + encodeURIComponent(who.value.trim()));
        let msgs = await r.json();
        if (!r.ok) { log.innerHTML = `<li class="muted">${esc(msgs.error || 'Chat is off')}</li>`; lastChat = ''; return; }
        const at = STATE?.cleared_at || null;
        if (at) msgs = msgs.filter((m) => m.at > at);
        const live = new Set(msgs.map((m) => m.ticket));
        for (const m of prevMsgs) if (m.ticket && !live.has(m.ticket) && !justClosed.has(m.ticket)) justClosed.set(m.ticket, { msgs: prevMsgs.filter((x) => x.ticket === m.ticket), until: Date.now() + 10 * 60e3 });
        for (const [k, v] of justClosed) if (v.until < Date.now() || live.has(k)) justClosed.delete(k);
        const kept = [...justClosed.values()].flatMap((v) => v.msgs).filter((m) => !at || m.at > at);
        if (kept.length) msgs = [...kept, ...msgs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        prevMsgs = msgs;
        shown = msgs.length;
        if (at !== cleared) { if (cleared !== null || at) { flowTicket = ''; lastFlow = ''; lastChat = ''; } cleared = at; loadFlow(); }
        const sig = JSON.stringify(msgs);
        if (sig === lastChat) return;
        lastChat = sig;
        log.innerHTML = msgs.length ? msgs.slice(-30).map((m) => `<li class="${m.from === 'user' ? 'user' : 'it'}">${esc(m.text)}<small>${m.from === 'user' ? 'You' : 'IT Help'}${m.ticket ? ' · ' + esc(m.ticket) : ''} · ${hhmm(m.at)}</small></li>`).join('')
          : '<li class="muted">No messages yet. Say what\'s wrong and watch the agents react.</li>';
        log.scrollTop = log.scrollHeight;
      } catch { /* office server restarting */ }
    }
    // ---------- ask the IT team a question (no ticket) ----------
    const askLog = $('#askLog');
    let mode = 'ticket', lastAsk = '';
    const placeholder = text.placeholder;
    function setMode(m) {
      mode = m;
      document.querySelectorAll('#chatMode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
      const show = (el, on) => { el.hidden = !on; el.style.display = on ? '' : 'none'; };
      show(log, m !== 'ask'); show(askLog, m === 'ask'); show($('#chatDemos'), m !== 'ask');
      $('#chatFlow').style.display = m === 'ask' ? 'none' : '';
      text.placeholder = m === 'ask' ? 'Ask the IT team, e.g. "Are all C-level requests P1?" (no ticket is created)' : placeholder;
      if (m === 'ask') { lastAsk = ''; loadAsk(); }
      text.focus();
    }
    document.querySelectorAll('#chatMode button').forEach((b) => b.onclick = () => setMode(b.dataset.mode));
    // light markdown for answers: **bold**, `code`, and list dashes
    const md = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/^(\s*)- /gm, '$1• ');
    async function loadAsk() {
      if (mode !== 'ask') return;
      try {
        const r = await fetch('/chat/api/ask?user=' + encodeURIComponent(who.value.trim()));
        const qs = await r.json();
        if (!r.ok) { askLog.innerHTML = `<li class="a failed">${esc(qs.error || 'Questions are off')}</li>`; lastAsk = ''; return; }
        const sig = JSON.stringify(qs);
        if (sig === lastAsk) return;
        lastAsk = sig;
        askLog.innerHTML = qs.length ? qs.map((q) => `<li class="q">${esc(q.question)}<small>You · ${hhmm(q.at)}</small></li>` +
          (q.status === 'thinking' ? '<li class="a thinking">The IT team is looking into it… (usually under a minute)</li>'
            : `<li class="a ${q.status === 'failed' ? 'failed' : ''}">${md(q.answer || '')}<small>${q.status === 'failed' ? 'Could not answer' : 'IT team (' + esc(who2(q.by)) + ')'} · no ticket · ${hhmm(q.answered_at || q.at)}</small></li>`)).join('')
          : '<li class="a">Ask how IT works, for example "Are all C-level requests P1?" or "Who approves new software?". The team answers from its own rules. No ticket is created.</li>';
        askLog.scrollTop = askLog.scrollHeight;
      } catch { /* restarting */ }
    }
    setInterval(loadAsk, 3000);
    who.addEventListener('change', () => { lastAsk = ''; loadAsk(); });

    // Dictation with the browser's own speech recognition: words fill the box as you speak, nothing is sent until Send
    {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition, mic = $('#chatMic');
      if (SR && mic) {
        mic.hidden = false;
        let rec = null, base = '';
        mic.onclick = () => {
          if (rec) return rec.stop();
          rec = new SR(); rec.lang = navigator.language || 'en-GB'; rec.continuous = true; rec.interimResults = true;
          base = text.value ? text.value.replace(/\s*$/, ' ') : '';
          rec.onresult = (e) => { let said = ''; for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript; text.value = base + said.trimStart(); };
          rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') alert('The browser blocked the microphone. Allow it for this page (the icon in the address bar) and try again.'); };
          rec.onend = () => { rec = null; mic.classList.remove('on'); mic.title = 'Dictate (speak your message)'; text.focus(); };
          rec.start(); mic.classList.add('on'); mic.title = 'Listening… press to stop';
        };
        $('#chatForm').addEventListener('submit', () => { if (rec) rec.stop(); });
      }
    }
    $('#chatForm').onsubmit = async (e) => {
      e.preventDefault();
      const t = text.value.trim();
      if (!t) return;
      if (mode === 'ask') {
        text.value = '';
        const r = await fetch('/chat/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: who.value.trim(), question: t }) });
        if (!r.ok) askLog.insertAdjacentHTML('beforeend', `<li class="a failed">${esc((await r.json()).error || 'Could not send')}</li>`);
        lastAsk = ''; loadAsk();
        return;
      }
      text.value = '';
      const r = await fetch('/chat/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: who.value.trim(), text: t }) });
      // if you're testing as someone on the team floor, they say it out loud
      const me = employees.find((e) => e.name.toLowerCase() === who.value.trim().toLowerCase().split(/[\s.@]/)[0]);
      if (me && r.ok) empSay(me, '💬 ' + (t.length > 70 ? t.slice(0, 67) + '…' : t));
      if (!r.ok) log.insertAdjacentHTML('beforeend', `<li class="muted">${esc((await r.json()).error || 'Could not send')}</li>`);
      if (r.ok) flowTicket = ''; // back to following your own ticket after a demo
      loadChat();
    };
    loadChat();
    setInterval(loadChat, 3000);

    // ---------- demos: one ticket, played from start to finish by a script (chat/demo.mjs) ----------
    const asSenior = () => /^senior[\s-]*it$/i.test(who.value.trim());
    let lastPerson = localStorage.getItem('vit-chat-last-person') || 'Maya';
    function testAs(name) {
      if (who.value.trim().toLowerCase() === name.toLowerCase()) return;
      who.value = name;
      localStorage.setItem('vit-chat-user-name', name);
      who.dispatchEvent(new Event('change'));
    }
    document.querySelectorAll('#chatDemos button').forEach((b) => b.onclick = async () => {
      // the senior IT demo talks as Senior IT; the others as the last person you tested as
      if (b.dataset.demo === 'senior') { if (!asSenior()) { lastPerson = who.value.trim() || lastPerson; localStorage.setItem('vit-chat-last-person', lastPerson); } testAs('Senior IT'); }
      else if (asSenior()) testAs(lastPerson);
      const all = document.querySelectorAll('#chatDemos button');
      all.forEach((x) => { x.disabled = true; });
      try {
        const r = await fetch('/chat/api/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: who.value.trim(), demo: b.dataset.demo }) });
        const j = await r.json();
        if (r.ok) flowTicket = j.ticket_id; // follow it (or the one that is already playing)
        lastChat = ''; lastFlow = '';
        await loadChat();
        if (!r.ok) log.insertAdjacentHTML('beforeend', `<li class="muted">${esc(j.error || 'Could not start the demo')}</li>`);
        loadFlow();
      } catch { /* restarting */ } finally { all.forEach((x) => { x.disabled = false; }); }
    });
    const flow = $('#chatFlow');
    const who2 = (a) => (a ? String(a).replace(/^(user|it):/, '').replace(/@.*/, '').split(/[-._]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : 'unassigned');
    const ICON = { new: '○', triaged: '◔', in_progress: '◑', waiting_on_user: '…', escalated: '↑', resolved: '✓', closed: '✓' };
    const KIND = { handoff: '↪ handoff', change: 'change request', project: 'project', subtask: 'step' };
    let flowTicket = '', lastFlow = '';
    async function loadFlow() {
      try {
        const r = await fetch('/chat/api/workflow?user=' + encodeURIComponent(who.value.trim()) + (flowTicket ? '&ticket=' + encodeURIComponent(flowTicket) : ''));
        const w = await r.json();
        // cleared: hide a ticket only if nothing has happened on it since; one worked after the clear stays, to the end (Closed)
        const lastAct = w.activity?.at(-1)?.at;
        if (cleared && !shown && !flowTicket && !(lastAct && lastAct > cleared)) w.ticket = null;
        if (watchingTicket !== (w.ticket?.id || null)) { watchingTicket = w.ticket?.id || null; if (STATE) aiTotal(STATE.tickets); }
        if (!r.ok || (!w.ticket && !w.waiting?.length)) { flow.hidden = true; lastFlow = ''; return; }
        const tc = w.ticket && STATE ? ticketCost(w.ticket.id, STATE.tickets) : null;
        const sig = JSON.stringify(w) + (tc ? tc.usd + ':' + tc.tokens : '');
        if (sig === lastFlow) return;
        lastFlow = sig;
        const t = w.ticket;
        flow.hidden = false;
        // testing as senior IT: the change requests waiting for you, with approve / reject
        const approvals = w.waiting?.length ? `<h4>Waiting for your approval (${w.waiting.length})</h4><ul class="steps approvals">${w.waiting.map((c) => `<li><span>${esc(c.id)} ${esc(c.summary)} <small>${esc(who2(c.raised_by))}${c.risk ? ' · ' + esc(c.risk) + ' risk' : ''}${c.from ? ' · from ' + esc(c.from) : ''}</small></span><button type="button" data-approve="${esc(c.id)}">Approve</button><button type="button" data-reject="${esc(c.id)}">Reject</button></li>`).join('')}</ul>` : '';
        if (!t) { flow.innerHTML = approvals; return; }
        flow.innerHTML = approvals + `<div class="fhead"><b>${esc(t.id)}</b><span class="tag">${esc((t.itil || t.type || 'ticket').replace(/_/g, ' '))}</span><span class="tag">${esc(t.priority || '')}</span><span class="tag">owner: ${esc(who2(t.assignee))}</span><span class="tag cost" title="AI cost to fix this ticket so far">${tc && tc.runs ? costText(tc) : '$0.00 so far'}</span></div>
          <div>${esc(t.summary)}</div>
          <ol class="stages">${w.stages.map((s) => `<li class="${s.state}">${s.state === 'done' ? '✓ ' : s.state === 'blocked' ? '✕ ' : ''}${esc(s.label)}</li>`).join('')}</ol>
          ${t.approval ? `<div>Approval: <b>${esc(t.approval.status)}</b> by ${esc(t.approval.approver || 'manager')}${t.approval.status === 'pending' ? ' (test as them and reply "approve")' : ''}</div>` : ''}
          ${w.steps.length ? `<h4>Steps and handoffs</h4><ul class="steps">${w.steps.map((s) => `<li><i>${ICON[s.status] || '○'}</i><span>${esc(s.summary)} <small>${esc(KIND[s.kind])} · ${esc(who2(s.assignee))} · ${esc(s.status.replace(/_/g, ' '))}${s.approval === 'pending' ? ' · waiting for senior IT (test as Senior IT to approve)' : ''}</small></span></li>`).join('')}</ul>` : ''}
          ${w.activity.length ? `<h4>What the agents did</h4><ul class="acts">${w.activity.slice(-3).map((a) => `<li>${esc(a.body.length > 160 ? a.body.slice(0, 157) + '…' : a.body)}<br><small>${esc(who2(a.author))} · ${a.visibility === 'internal' ? 'internal note' : 'to the user'} · ${hhmm(a.at)}</small></li>`).join('')}</ul>` : '<small>Waiting for the agents to pick it up…</small>'}`;
      } catch { /* chat off or restarting */ }
    }
    flow.addEventListener('click', async (e) => {
      const id = e.target.dataset?.approve || e.target.dataset?.reject;
      if (!id) return;
      let msg = `approve ${id}`;
      if (e.target.dataset.reject) { const why = prompt(`Why are you rejecting ${id}?`, ''); if (why === null) return; msg = `reject ${id} ${why}`; }
      e.target.disabled = true;
      const r = await fetch('/chat/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: who.value.trim(), text: msg }) });
      if (!r.ok) log.insertAdjacentHTML('beforeend', `<li class="muted">${esc((await r.json()).error || 'Could not send')}</li>`);
      lastFlow = ''; loadChat(); loadFlow();
    });
    who.addEventListener('change', () => { flowTicket = ''; lastFlow = ''; loadFlow(); });
    loadFlow();
    setInterval(loadFlow, 3000);
  }
}
techBar.zone = { name: 'IT Tech Bar', color: '#38bdf8' };
serverRoom.zone = { name: 'Server Room', color: '#6366f1', enclosed: true };
library.zone = { name: 'Library', color: '#a16207' };
phoneBooths.zone = { name: 'Phone Booths', color: '#64748b' };
