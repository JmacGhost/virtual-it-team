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
const STATUS_COLOR = { idle: '#8a96a6', briefing: '#4cc3ff', working: '#f5b942', reporting: '#a78bfa', done: '#3fcf8e', meeting: '#2dd4bf', problem: '#ff5c5c' };
const CHARACTERS = ['character-female-a', 'character-male-b', 'character-female-c', 'character-male-d', 'character-female-e', 'character-male-a', 'character-female-b', 'character-male-c', 'character-female-d', 'character-male-e', 'character-female-f', 'character-male-f'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---------- renderer / scene ----------
const host = $('#scene');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
host.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
labels.setSize(innerWidth, innerHeight);
Object.assign(labels.domElement.style, { position: 'absolute', top: 0, left: 0, pointerEvents: 'none' });
host.appendChild(labels.domElement);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const DAY = { bg: new THREE.Color('#9fc4e6'), fog: new THREE.Color('#9fc4e6'), sun: 2.6, hemi: 0.55, env: 0.3, lamps: 0 };
const NIGHT = { bg: new THREE.Color('#0d1626'), fog: new THREE.Color('#0d1626'), sun: 0.25, hemi: 0.25, env: 0.18, lamps: 7 };
scene.background = DAY.bg.clone();
scene.fog = new THREE.Fog(DAY.fog.clone(), 90, 200);
scene.environmentIntensity = DAY.env;

const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.1, 200);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.44;
controls.minDistance = 6;
controls.maxDistance = 105;
controls.autoRotateSpeed = 0.6;

const hemi = new THREE.HemisphereLight('#ffffff', '#c9b79c', DAY.hemi);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff4e0', DAY.sun);
sun.position.set(-14, 22, 16);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.0004;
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
  floor: mat('#dcdad5', { roughness: 0.38, metalness: 0.05 }),
  frame: mat('#6b7380', { roughness: 0.4, metalness: 0.5 }),
  white: mat('#f7f7f5', { roughness: 0.6 }),
  planter: mat('#3a3f48', { roughness: 0.7 }),
  light: new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#fff1d6', emissiveIntensity: 0.6 }),
  grass: mat('#7fb562'),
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
  const ground = new THREE.Mesh(new THREE.CircleGeometry(90, 64), M.grass);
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
  label('<span style="border-left:4px solid #94a3b8;padding-left:7px">Entrance</span>', 'room-label', anchor, 0);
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
  const c = new THREE.Color(r.color);
  const inlay = box(r.w, 0.01, r.d, mat(new THREE.Color('#e9e6df').lerp(c, 0.14), { roughness: 0.55 }), r.x, 0.066, r.z);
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
  if (r.row === 0) anchor.position.set(r.x, 2.55, r.z - r.d / 2 + 0.6); else anchor.position.set(r.id === 'team' || r.id === 'hall' ? r.x - r.w / 2 + 3.5 : r.x, 0.25, zBack - 0.15); // team label off to the side, clear of the theatre screen
  scene.add(anchor);
  label(`<span style="border-left:4px solid ${esc(r.color)};padding-left:7px">${esc(r.name)}</span>`, 'room-label', anchor, 0);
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
    box(3.0, 0.32, 0.05, mat(r.color, { roughness: 0.6 }), bx, 0.9, bz); // low divider between the two rows, in the team colour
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
      else await place('chairDesk', spot.x, spot.z, front ? 0 : Math.PI, 1.8); // a free seat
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
    await place('chairDesk', st.x, st.z, st.chair, 1.8);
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
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.035, 10, 48), glow('#ec4899', 2.2));
  ring.rotation.x = Math.PI / 2; ring.position.set(cx, 2.35, cz); scene.add(ring);
  for (let i = 0; i < 3; i++) box(0.01, 0.3, 0.01, M.frame, cx + Math.cos(i * 2.1) * 0.75, 2.5, cz + Math.sin(i * 2.1) * 0.75);
  neonLight('#ec4899', cx, 2.0, cz);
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
  box(0.05, 0.03, r.d - 0.4, glow('#22d3ee', 2.2), x1 - 0.12, 0.08, r.z);
  box(0.05, 0.03, r.d - 0.4, glow('#ec4899', 2.2), x0 + 0.12, 0.08, r.z);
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
      await place('chairDesk', px + dx, seatZ, facing ? 0 : Math.PI, 1.8);
      const ax = px + side * POD_PITCH / 2;
      deskSeats.push({ pos: V(px + dx, seatZ), face: facing ? Math.PI : 0, route: route(ax, px + dx, seatZ), dept: dept.name, podAisle: ax, taken: null });
    }
  }
}
// a department's patch of floor: a tinted carpet under its pods and a sign
function deptZone(d, cx, cz, w, signZ) {
  const rug = box(w, 0.01, POD_DEPTH - 0.3, mat(d.color, { transparent: true, opacity: 0.2, roughness: 0.95 }), cx, 0.066, cz);
  rug.castShadow = false;
  const anchor = new THREE.Object3D();
  anchor.position.set(cx, 0.2, signZ);
  scene.add(anchor);
  label(`<span style="border-left:4px solid ${esc(d.color)};padding-left:6px">${esc(d.name)}</span>`, 'dept-label', anchor, 0);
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
  g.addColorStop(0, '#1e1b4b'); g.addColorStop(1, '#4c1d95');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#a855f7'; ctx.fillRect(0, H - 14, W, 14);
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 78px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(title, W / 2, lines.length ? H * 0.3 : H * 0.45);
  ctx.font = '38px system-ui, -apple-system, Segoe UI, sans-serif'; ctx.fillStyle = '#e9d5ff';
  lines.slice(0, 3).forEach((l, i) => ctx.fillText(l.length > 44 ? l.slice(0, 42) + '…' : l, W / 2, H * 0.52 + i * 54, W - 80));
  if (foot) { ctx.font = '30px system-ui, sans-serif'; ctx.fillStyle = '#c4b5fd'; ctx.fillText(foot, W / 2, H - 50); }
  tex.needsUpdate = true;
}
async function buildHall(r) {
  await buildRoom(r);
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2, zb = r.z - r.d / 2, zf = r.z + r.d / 2;
  // carpet, and frosted glass down both sides
  const carpet = box(r.w - 0.2, 0.012, r.d - 0.2, mat('#3b2f55', { roughness: 0.95 }), r.x, 0.075, r.z); carpet.castShadow = false;
  const frost = new THREE.MeshStandardMaterial({ color: '#ffffff', transparent: true, opacity: 0.5, roughness: 0.9 });
  for (const x of [x0 + 0.03, x1 - 0.03]) {
    box(0.04, 2.3, r.d - 2.4, M.glass, x, 1.21, r.z + 0.6);
    box(0.06, 0.06, r.d - 2.4, M.frame, x, 2.36, r.z + 0.6);
    const b = box(0.05, 0.4, r.d - 2.4, frost, x, 1.15, r.z + 0.6); b.castShadow = false;
  }
  // stage with steps, a lectern and a big screen
  const SW = Math.min(9, r.w - 5), SD = 2.6, SH = 0.42, sz = zb + 0.3 + SD / 2;
  box(SW, SH, SD, mat('#1f2937', { roughness: 0.6 }), r.x, SH / 2 + 0.06, sz);
  box(SW, 0.03, 0.05, glow('#a855f7', 2.2), r.x, SH + 0.05, sz + SD / 2 + 0.01);
  const top = SH + 0.06, stairX = r.x + SW / 2 - 0.7;
  for (let i = 0; i < 3; i++) box(1.0, (SH * (i + 1)) / 3, 0.3, mat('#374151'), stairX, (SH * (i + 1)) / 6 + 0.06, sz + SD / 2 + 0.75 - i * 0.3);
  const lecX = r.x + 2.2, lecZ = sz + 0.5;
  const lec = new THREE.Group(); lec.position.set(lecX, top, lecZ); scene.add(lec);
  box(0.6, 1.0, 0.45, mat('#111827', { roughness: 0.4 }), 0, 0.5, 0, lec);
  box(0.7, 0.05, 0.55, mat('#a855f7'), 0, 1.02, 0.02, lec);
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
    neonLight('#c084fc', r.x + sx * (SW / 2 - 0.4), 2.3, sz, 6);
  }
  drawSlide('📣 All hands', ['Next one: Friday, 4 pm', 'Everyone welcome'], 'Town Hall');
  // tiered benches, rising towards the back of the room
  const benchW = HALL_SEATS * SEAT_PITCH, rz0 = zb + 0.3 + SD + 1.4;
  const wood = mat('#b7835a', { roughness: 0.55 }), riser = mat('#2a2140', { roughness: 0.9 });
  for (let i = 0; i < HALL_ROWS; i++) {
    const rz = rz0 + i * ROW_DEPTH + ROW_DEPTH / 2, y = 0.06 + i * TIER_H;
    if (i) box(benchW + 0.5, i * TIER_H, ROW_DEPTH, riser, r.x, (i * TIER_H) / 2 + 0.06, rz);
    if (i) box(benchW + 0.5, 0.02, 0.04, glow('#a855f7', 1.6), r.x, y + 0.005, rz - ROW_DEPTH / 2 + 0.03);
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
    ['📣 All hands', [`Welcome to ${company}`, `${employees.length} colleagues + ${[...agents.values()].filter((v) => v.root).length} IT agents`]],
    ['🎫 Service desk', [`${done} tickets resolved`, `${open} open right now`]],
    ['🗂️ Projects', projects.length ? projects.slice(0, 3) : ['Nothing in flight']],
    ['🛡️ Stay safe', ['Report anything phishy to IT', 'Never share an MFA code']],
    ['🙌 Thanks, everyone', ['Questions? Ask IT Help in the chat']],
  ];
}
function startAllHands() {
  if (allHands.on || !hallSeats.length) return;
  allHands.on = true;
  $('#btn-hall').textContent = '🚪 End all hands';
  const pid = presenterId();
  for (const v of agents.values()) {
    if (!v.root) continue;
    if (v.seatTaken) { v.seatTaken.taken = null; v.seatTaken = null; }
    v.inHall = true;
    if (STATE) updateLabel(v, v.data);
    if (v.data.id === pid) toHall(v, hallStage.pos, hallStage.route, () => { v.root.rotation.y = FACE_TOWARD_CAMERA; play(v, 'interact-right'); });
    else { const s = takeHallSeat(v.data.id); if (!s) { v.inHall = false; continue; } v.hallSeat = s; toHall(v, s.pos, s.route, () => { v.root.rotation.y = Math.PI; play(v, 'sit'); }); }
  }
  for (const v of starters) {
    if (!v.wander) continue; // busy with their onboarding
    releaseSpot(v);
    const s = takeHallSeat('starter'); if (!s) continue;
    v.inHall = true; v.hallSeat = s;
    toHall(v, s.pos, s.route, () => { v.root.rotation.y = Math.PI; play(v, 'sit'); });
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
      pv.el.innerHTML = `<div class="bubble">${esc(s[i][0])}</div><div class="name">${esc(pv.data.emoji)} ${esc(pv.data.name)}</div>`;
    }
  }, 9000);
}
function endAllHands() {
  if (!allHands.on) return;
  allHands.on = false;
  clearInterval(allHands.timer);
  $('#btn-hall').textContent = '📣 All hands';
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
  v.onArrive = () => { v.root.rotation.y = Math.PI; play(v, 'sit'); if (Math.random() < 0.3) empSay(v, ['👋 Morning all', '☕ Brought my coffee', '👀 Good turnout'][Math.floor(Math.random() * 3)]); };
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
  v.el.innerHTML = `${text ? `<div class="bubble">${esc(text)}</div>` : ''}<div class="name emp">${esc(v.name)}</div>`;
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
  model.traverse((c) => (c.userData.agentId = a.id));
  Object.assign(view, { root, model, mixer, clips, ring, el, current: null, path: [], status: 'idle', pose: 'stand' });
  play(view, 'idle');
}

function play(view, name) {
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
    const el = label(`<div class="name starter">🆕 ${esc(full.split(' ')[0])}</div>`, 'tag', root, CHAR_H + 0.2);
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
  v.el.innerHTML = `${text ? `<div class="bubble">${esc(text)}</div>` : ''}<div class="name starter">🆕 ${esc(v.name)}</div>`;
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
  const bubble = last && atMs(last.at) > bubblesClearedAt && a.status !== 'idle' && !view.inHall ? `<div class="bubble">${esc(last.text)}</div>` : ''; // quiet in the audience
  view.el.innerHTML = `${bubble}<div class="name"><i class="dot" style="background:${STATUS_COLOR[a.status] || STATUS_COLOR.idle}"></i>${esc(a.emoji)} ${esc(a.name)}</div>`;
}

// ---------- panels ----------
$('.legend').innerHTML = STATUSES.map((s) => `<span><i class="dot" style="background:${STATUS_COLOR[s]}"></i>${s}</span>`).join('');
let STATE = null;

function renderPanels() {
  if (!STATE) return;
  $('#company').textContent = STATE.company;
  $('#team').innerHTML = STATE.agents.filter((a) => !a.planned).map((a) =>
    `<li data-id="${esc(a.id)}" class="${selected === a.id ? 'sel' : ''}"><i class="dot" style="background:${STATUS_COLOR[a.status]}"></i><div>${esc(a.emoji)} ${esc(a.name)}<small>${esc(a.status)}</small></div></li>`).join('');
  if (STATE.feed.length)
    $('#feed').innerHTML = STATE.feed.slice().reverse().map((f) => {
      const a = STATE.agents.find((x) => x.id === f.agent);
      return `<li><time>${hhmm(f.at)}</time><b>${esc(a ? a.emoji + ' ' + a.name : f.agent || '')}</b> ${esc(f.text)}</li>`;
    }).join('');
  const a = STATE.agents.find((x) => x.id === selected);
  if (a) $('#detail').innerHTML = `<b>${esc(a.emoji)} ${esc(a.name)}</b><p>${esc(a.role)}</p><p>Status: <b style="color:${STATUS_COLOR[a.status]}">${esc(a.status)}</b></p>
    <div class="muted">Recent activity</div><ul>${a.activity.slice().reverse().map((x) => `<li>${hhmm(x.at)} ${esc(x.text)}</li>`).join('') || '<li>Nothing yet.</li>'}</ul>`;
  if ($('#board').open) renderBoard();
}
const COLS = [['To do', ['new', 'triaged']], ['In progress', ['in_progress', 'waiting_on_user', 'escalated']], ['Done', ['resolved', 'closed']]];
function steps(t) {
  const subs = STATE.tickets.filter((x) => x.parent === t.id).sort((a, b) => a.step - b.step);
  if (!subs.length) return '';
  const done = subs.filter((x) => ['resolved', 'closed'].includes(x.status)).length;
  return `<div class="meta">Subtasks ${done}/${subs.length}</div><ol class="subs">${subs.map((x) =>
    `<li class="${['resolved', 'closed'].includes(x.status) ? 'ok' : x.status}">${esc(x.summary.replace(/^\[\d+\/\d+\] /, ''))} <span class="muted">· ${esc(x.assignee)}</span>${x.approval_needed ? ' ⚠' : ''}</li>`).join('')}</ol>`;
}
function renderBoard() {
  $('#board-cols').innerHTML = COLS.map(([title, sts]) => {
    const ts = STATE.tickets.filter((t) => t.type !== 'subtask' && sts.includes(t.status));
    return `<div class="col"><h4>${title} ${ts.length}</h4>${ts.map((t) => `<div class="card ${esc(t.priority)}"><b>${esc(t.id)}</b> ${esc(t.summary)}
      <div class="meta">${esc(t.priority)} · ${esc(t.category)} · ${esc(t.status.replace(/_/g, ' '))} · ${esc(t.assignee)}</div>
      ${steps(t)}${t.approval_needed ? '<div class="flag">⚠ Needs human approval</div>' : ''}</div>`).join('') || '<span class="muted">—</span>'}</div>`;
  }).join('');
}

function select(id) {
  selected = id;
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
$('#btn-time').onclick = () => { night = !night; $('#btn-time').textContent = night ? '☀️ Day' : '🌙 Night'; };
$('#btn-tour').onclick = () => { controls.autoRotate = !controls.autoRotate; };
$('#btn-clear').onclick = clearBubbles;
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
  for (const s of steps) { await post({ type: "status", ...s }); await new Promise((r) => setTimeout(r, 2300)); }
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
  for (const beat of beats) { await Promise.all(beat.map((s) => post({ type: 'status', ...s }))); await wait(2400); }
};

// ---------- Floor 2: 200 more staff working upstairs, and how IT keeps up with them ----------
// Press "Floor 2" to go up. Everyone up there works at banks of four desks by department. Their tickets show as
// markers over their heads (red = new, amber = IT on it, green = fixed) and the strip at the bottom keeps score.
// In the public demo the tickets and the odd major incident are made up, so you can watch the team handle them.
const F2_Y = 3.05, F2_PEOPLE = 200;
const F2_DEPTS = [
  { name: 'Product', color: '#22c55e' }, { name: 'Data', color: '#3b82f6' }, { name: 'Support', color: '#f97316' },
  { name: 'Legal', color: '#a855f7' }, { name: 'Partnerships', color: '#eab308' },
];
const F2_FIRST = ['Alex', 'Sam', 'Jo', 'Chris', 'Priya', 'Leo', 'Nadia', 'Tariq', 'Holly', 'Marcus', 'Ines', 'Callum', 'Rosa', 'Dev', 'Kemi', 'Oscar', 'Lara', 'Ravi', 'Sofia', 'Ade'];
const F2_LAST = 'ABCDEFGHJKLMNOPRSTW';
const upper = new THREE.Group();
upper.visible = false;
scene.add(upper);
const f2 = { on: false, people: [], heads: null, open: 0, fixed: 0, fixMins: [], incident: null, markers: new Map(), seq: 2000 };

function buildUpperFloor(width) {
  const W = width + 2 * SIDE, D = Z_FRONT - Z_BACK, ZC = (Z_FRONT + Z_BACK) / 2, H = 2.7;
  upper.position.y = F2_Y;
  box(W, 0.14, D, M.floor, 0, -0.04, ZC, upper).castShadow = false;
  const edge = (len, x, z, alongX) => {
    box(alongX ? len : 0.04, H, alongX ? 0.04 : len, M.glass, x, H / 2, z, upper);
    box(alongX ? len : 0.06, 0.06, alongX ? 0.06 : len, M.frame, x, H, z, upper);
    box(alongX ? len : 0.06, 0.08, alongX ? 0.06 : len, M.frame, x, 0.04, z, upper);
    const n = Math.round(len / 1.6);
    for (let i = 0; i <= n; i++) { const t = -len / 2 + (i * len) / n; box(0.035, H, 0.035, M.frame, alongX ? x + t : x, H / 2, alongX ? z : z + t, upper); }
  };
  edge(W, 0, Z_BACK, true); edge(W, 0, Z_FRONT, true); edge(D, -W / 2, ZC, false); edge(D, W / 2, ZC, false);
  const floorSign = new THREE.Object3D(); floorSign.position.set(-W / 2 + 4, 0.3, Z_BACK + 1.2); upper.add(floorSign);
  label('<span style="border-left:4px solid #0ea5e9;padding-left:7px">Floor 2 · 200 people</span>', 'room-label f2', floorSign, 0);
  // IT help point at the front, by the lift
  const hx = 0, hz = Z_FRONT - 2.2;
  box(2.4, 0.95, 0.7, mat('#0ea5e9', { roughness: 0.5 }), hx, 0.48, hz, upper);
  box(2.5, 0.05, 0.8, M.white, hx, 0.98, hz, upper);
  const hp = new THREE.Object3D(); hp.position.set(hx, 1.6, hz); upper.add(hp);
  label('<span style="border-left:4px solid #0ea5e9;padding-left:7px">🛟 IT help point</span>', 'room-label f2', hp, 0);
  box(2.2, 2.4, 0.2, mat('#94a3b8', { roughness: 0.4, metalness: 0.4 }), W / 2 - 2.2, 1.2, Z_FRONT - 0.3, upper); // lift
  // 50 banks of four: 10 across, 5 deep; each department gets two columns
  const cols = 10, rows = 5, px = Math.min(4.6, (W - 6) / cols), pz = Math.min(5.8, (D - 8) / rows);
  const x0 = -((cols - 1) / 2) * px, z0 = ZC - ((rows - 1) / 2) * pz - 0.8;
  const seats = [];
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
    const bx = x0 + c * px, bz = z0 + r * pz, dept = F2_DEPTS[Math.floor(c / 2)];
    for (let k = 0; k < 4; k++) {
      const dx = k % 2 ? 0.72 : -0.72, front = k >= 2;
      seats.push({ x: bx + dx, deskZ: bz + (front ? 0.42 : -0.42), z: bz + (front ? 1.12 : -1.12), front, dept, bank: c * rows + r });
    }
  }
  for (const [i, d] of F2_DEPTS.entries()) {
    const cx = x0 + (i * 2 + 0.5) * px, cz = z0 + ((rows - 1) / 2) * pz;
    const rug = box(px * 2 - 0.5, 0.012, rows * pz - 0.5, mat(d.color, { transparent: true, opacity: 0.18, roughness: 0.95 }), cx, 0.035, cz, upper); rug.castShadow = false;
    const a = new THREE.Object3D(); a.position.set(cx, 0.25, z0 - pz / 2 - 0.1); upper.add(a);
    label(`<span style="border-left:4px solid ${esc(d.color)};padding-left:6px">${esc(d.name)}</span>`, 'dept-label f2', a, 0);
  }
  // desks, screens and people as instanced meshes: 200 of each costs about as much as one
  const n = seats.length, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
  const inst = (geo, material) => { const im = new THREE.InstancedMesh(geo, material, n); im.castShadow = true; im.receiveShadow = true; upper.add(im); return im; };
  const tops = inst(new THREE.BoxGeometry(1.3, 0.05, 0.72), mat('#e7dccb', { roughness: 0.6 }));
  const panels = inst(new THREE.BoxGeometry(1.24, 0.62, 0.04), mat('#cbd5e1', { roughness: 0.7 }));
  const screens = inst(new THREE.BoxGeometry(0.56, 0.34, 0.04), mat('#1f2937', { roughness: 0.4 }));
  const chairs = inst(new THREE.BoxGeometry(0.5, 0.5, 0.5), mat('#334155', { roughness: 0.8 }));
  const bodies = inst(new THREE.CylinderGeometry(0.17, 0.22, 0.58, 10), mat('#ffffff', { roughness: 0.8 }));
  const heads = inst(new THREE.SphereGeometry(0.15, 14, 10), mat('#ffffff', { roughness: 0.7 }));
  const SHIRTS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#4b5563', '#db2777', '#ca8a04', '#1e293b'];
  const SKIN = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac', '#a0673b'];
  const col = new THREE.Color();
  seats.forEach((s, i) => {
    const sign = s.front ? -1 : 1; // back row sits behind (−z) and faces +z
    q.setFromAxisAngle(up, s.front ? Math.PI : 0);
    tops.setMatrixAt(i, m4.compose(new THREE.Vector3(s.x, 0.74, s.deskZ), q, one));
    panels.setMatrixAt(i, m4.compose(new THREE.Vector3(s.x, 0.4, s.deskZ + sign * 0.3), q, one));
    screens.setMatrixAt(i, m4.compose(new THREE.Vector3(s.x, 0.98, s.deskZ + sign * 0.18), q, one));
    chairs.setMatrixAt(i, m4.compose(new THREE.Vector3(s.x, 0.25, s.z - sign * 0.08), q, one));
    bodies.setMatrixAt(i, m4.compose(new THREE.Vector3(s.x, 0.79, s.z), q, one));
    heads.setMatrixAt(i, m4.compose(new THREE.Vector3(s.x, 1.22, s.z), q, one));
    bodies.setColorAt(i, col.set(SHIRTS[i % SHIRTS.length]));
    heads.setColorAt(i, col.set(SKIN[(i * 7) % SKIN.length]));
    const name = `${F2_FIRST[i % F2_FIRST.length]} ${F2_LAST[Math.floor(i / F2_FIRST.length) % F2_LAST.length]}.`;
    f2.people.push({ i, name, email: `${name.replace(/[^A-Za-z]/g, '').toLowerCase()}@contoso.com`, dept: s.dept.name, x: s.x, z: s.z, bank: s.bank, phase: Math.random() * 6 });
  });
  f2.heads = heads;
  ui2();
}
// heads bob a little while people type
const f2m = new THREE.Matrix4(), f2p = new THREE.Vector3(), f2q = new THREE.Quaternion(), f2s = new THREE.Vector3();
function f2Tick(t) {
  if (!f2.on || !f2.heads) return;
  for (const p of f2.people) {
    f2.heads.getMatrixAt(p.i, f2m); f2m.decompose(f2p, f2q, f2s);
    f2p.y = 1.22 + 0.025 * Math.sin(t * 3 + p.phase) + (f2.markers.has(p.i) ? 0.06 * Math.abs(Math.sin(t * 5)) : 0);
    f2.heads.setMatrixAt(p.i, f2m.compose(f2p, f2q, f2s));
  }
  f2.heads.instanceMatrix.needsUpdate = true;
}
function f2Marker(person, t) {
  let m = f2.markers.get(person.i);
  if (!m) {
    const o = new THREE.Object3D(); o.position.set(person.x, 1.75, person.z); upper.add(o);
    m = { o, el: label('', 'tag f2 f2-mark', o, 0), tickets: new Set() };
    f2.markers.set(person.i, m);
  }
  m.tickets.add(t.id);
  const cls = ['resolved', 'closed'].includes(t.status) ? 'ok' : t.status === 'new' || t.status === 'triaged' ? 'new' : 'busy';
  m.el.innerHTML = `<div class="f2-pin ${cls}">${t.major ? '🚒' : '🎫'} ${esc(t.id)}<small>${esc(person.name)} · ${esc(t.summary.length > 34 ? t.summary.slice(0, 32) + '…' : t.summary)}</small></div>`;
}
function f2Unmark(person, id) {
  const m = f2.markers.get(person.i);
  if (!m) return;
  m.tickets.delete(id);
  if (!m.tickets.size) { upper.remove(m.o); m.el.remove(); f2.markers.delete(person.i); }
}
function ui2() {
  const btn = document.createElement('button');
  btn.id = 'btn-floor'; btn.textContent = '⬆ Floor 2'; btn.title = 'Go up to Floor 2: 200 more people, and how IT keeps up with them';
  $('header nav').prepend(btn);
  btn.onclick = () => showFloor(!f2.on);
  const hud = document.createElement('div');
  hud.id = 'f2hud'; hud.className = 'glass';
  document.body.appendChild(hud);
  f2Hud();
}
let f2Tall = null; // ground-floor things that would poke up through Floor 2 (the Town Hall screen)
function showFloor(on) {
  if (!f2Tall) {
    f2Tall = [];
    const bb = new THREE.Box3();
    for (const o of scene.children) if (o !== upper && o.isMesh && bb.setFromObject(o).max.y > F2_Y - 0.05 && bb.max.y < 20) f2Tall.push(o);
  }
  for (const o of f2Tall) o.visible = !on;
  f2.on = on; upper.visible = on;
  document.body.classList.toggle('on-floor2', on);
  $('#btn-floor').textContent = on ? '⬇ Ground floor' : '⬆ Floor 2';
  const dy = on ? F2_Y : -F2_Y;
  tween = { from: controls.target.clone(), to: controls.target.clone().setY(on ? F2_Y : 0), camFrom: camera.position.clone(), camTo: camera.position.clone().setY(camera.position.y + dy), t: 0 };
}
function f2Hud() {
  const el = $('#f2hud');
  if (!el) return;
  const avg = f2.fixMins.length ? Math.round(f2.fixMins.reduce((a, b) => a + b, 0) / f2.fixMins.length) : null;
  el.classList.toggle('alert', !!f2.incident);
  el.innerHTML = `<b>Floor 2</b> · ${F2_PEOPLE} people · 🎫 Open <b>${f2.open}</b> · ✅ Fixed <b>${f2.fixed}</b>${avg != null ? ` · ⏱ Avg fix <b>${avg} min</b>` : ''}`
    + (f2.incident ? ` · <span class="mi">🚒 Major incident: ${esc(f2.incident)}</span>` : ' · 🟢 No major incident');
}
// ---- the made-up Floor 2 workload (public demo only) ----
const F2_ISSUES = [
  ["Laptop won't join the office Wi-Fi", 'network', 'help-desk-tech', 'P3'],
  ['Outlook keeps asking for my password', 'account-access', 'help-desk-tech', 'P3'],
  ['Need access to the Data team SharePoint', 'access-request', 'help-desk-access-manager', 'P3'],
  ['Second monitor is flickering', 'hardware', 'it-asset-manager', 'P4'],
  ['Teams camera not working in calls', 'device', 'help-desk-tech', 'P3'],
  ['How do I share my calendar?', 'how-to', 'help-desk-triage', 'P4'],
  ['Laptop very slow since the update', 'device', 'endpoint-engineer', 'P3'],
  ['Locked out after changing my password', 'account-access', 'help-desk-tech', 'P2'],
  ['Email asking for my login looks fake', 'security', 'security-analyst', 'P2'],
  ['Floor 2 printer jammed', 'hardware', 'help-desk-tech', 'P4'],
  ['Request Figma licence', 'access-request', 'help-desk-access-manager', 'P4'],
  ['Laptop battery swelling', 'hardware', 'it-asset-manager', 'P2'],
];
const f2wait = (ms) => new Promise((r) => setTimeout(r, ms));
const f2rand = (a, b) => a + Math.random() * (b - a);
function f2Open(person, summary, category, priority, extra = {}) {
  const t = { id: `HD-${++f2.seq}`, summary, requester: person.email, category, priority, status: 'new', assignee: 'help-desk-triage', channel: 'teams', type: 'ticket', created_at: new Date().toISOString(), floor: 2, ...extra };
  STATE.tickets.push(t);
  f2.open++;
  f2Marker(person, t); f2Hud(); renderPanels();
  return t;
}
function f2Set(person, t, patch) { Object.assign(t, patch); f2Marker(person, t); renderPanels(); }
async function f2Close(person, t, started) {
  f2Set(person, t, { status: 'resolved' });
  f2.open--; f2.fixed++;
  f2.fixMins.push(Math.max(1, Math.round((Date.now() - started) / 1000 / 2))); // demo time runs fast: 2 s = 1 min
  f2Hud();
  await f2wait(5000);
  f2Unmark(person, t.id);
}
async function f2Ticket() {
  if (f2.incident) return;
  const person = f2.people[Math.floor(Math.random() * f2.people.length)];
  if (f2.markers.has(person.i)) return;
  const [summary, category, owner, priority] = F2_ISSUES[Math.floor(Math.random() * F2_ISSUES.length)];
  const started = Date.now();
  const t = f2Open(person, summary, category, priority);
  await f2wait(f2rand(1500, 3000));
  f2Set(person, t, { status: 'triaged' });
  await post({ type: 'status', agent: 'help-desk-triage', status: 'briefing', text: `Floor 2: ${t.id} from ${person.name} (${person.dept}): ${summary}. ${owner === 'help-desk-triage' ? 'Answered from the KB' : 'Routed to ' + (STATE.agents.find((a) => a.id === owner)?.name || owner)}` });
  if (owner !== 'help-desk-triage') {
    await f2wait(f2rand(2000, 4000));
    f2Set(person, t, { status: 'in_progress', assignee: owner });
    await post({ type: 'status', agent: owner, status: 'working', text: `Floor 2: ${t.id} ${summary}` });
    await f2wait(f2rand(6000, 14000));
    await post({ type: 'status', agent: owner, status: 'done', text: `Floor 2: ${t.id} fixed and documented, ${person.name} confirmed` });
    setTimeout(() => post({ type: 'status', agent: owner, status: 'idle', text: 'Waiting for the next ticket' }), 4000);
  }
  await f2Close(person, t, started);
  setTimeout(() => post({ type: 'status', agent: 'help-desk-triage', status: 'idle', text: 'Waiting for the next ticket' }), 3000);
}
async function f2MajorIncident() {
  if (f2.incident) return;
  const dept = F2_DEPTS[Math.floor(Math.random() * F2_DEPTS.length)];
  const hit = f2.people.filter((p) => p.dept === dept.name && !f2.markers.has(p.i)).sort(() => Math.random() - 0.5).slice(0, 7);
  if (hit.length < 4) return;
  const what = `Wi-Fi down for ${dept.name} on Floor 2`;
  f2.incident = `${what} · ${hit.length} reports`;
  const started = Date.now();
  const parent = f2Open(hit[0], `[MAJOR INCIDENT] Wi-Fi: down for ${dept.name}, Floor 2`, 'incident', 'P1', { major: true, assignee: 'incident-manager' });
  const kids = [];
  for (const p of hit.slice(1)) { kids.push([p, f2Open(p, "Can't connect to Wi-Fi", 'network', 'P1', { major: true, parent: parent.id })]); await f2wait(700); }
  await post({ type: 'status', agent: 'help-desk-triage', status: 'problem', text: `Floor 2: ${hit.length} Wi-Fi reports from ${dept.name} in a minute. Sent to the Incident Manager` });
  await f2wait(2500);
  f2Set(hit[0], parent, { status: 'in_progress' });
  await post({ type: 'status', agent: 'incident-manager', status: 'working', text: `Declared major incident ${parent.id}: ${what}. ${kids.length} reports linked, human in charge paged` });
  await f2wait(2500);
  await post({ type: 'status', agent: 'network-engineer', status: 'working', text: `${parent.id}: access point AP-F2-${10 + F2_DEPTS.indexOf(dept)} offline, the rest of Floor 2 is fine` });
  for (const [p, t] of kids) f2Set(p, t, { status: 'in_progress', assignee: 'network-engineer' });
  await f2wait(3500);
  await post({ type: 'status', agent: 'incident-manager', status: 'reporting', text: `Update 1 (${parent.id}): Wi-Fi down for ${dept.name}. Cause found, fix waiting on senior IT. Use the guest Wi-Fi meanwhile. Next update in 30 min` });
  await f2wait(3000);
  await post({ type: 'status', agent: 'network-engineer', status: 'reporting', text: `Change request raised for senior IT: power-cycle AP-F2-${10 + F2_DEPTS.indexOf(dept)} from the controller` });
  await f2wait(4500);
  await post({ type: 'status', agent: 'incident-manager', status: 'working', text: `Senior IT approved the change for ${parent.id}. Network Engineer watching the access point come back` });
  await f2wait(5000);
  await post({ type: 'status', agent: 'network-engineer', status: 'done', text: `${parent.id}: access point back, ${dept.name} reconnected` });
  await f2wait(2000);
  for (const [p, t] of kids) f2Close(p, t, started);
  f2.incident = null;
  await f2Close(hit[0], parent, started);
  await post({ type: 'status', agent: 'incident-manager', status: 'done', text: `${parent.id} resolved: all clear sent to ${hit.length} people. Post-incident review published` });
  await post({ type: 'status', agent: 'help-desk-triage', status: 'idle', text: 'Waiting for the next ticket' });
  setTimeout(() => { for (const a of ['incident-manager', 'network-engineer']) post({ type: 'status', agent: a, status: 'idle', text: 'Waiting for the next request' }); }, 5000);
}
function startFloor2Sim() {
  const next = () => setTimeout(() => { f2Ticket(); next(); }, f2rand(7000, 12000));
  setTimeout(next, 9000);
  setTimeout(function mi() { f2MajorIncident(); setTimeout(mi, f2rand(120000, 180000)); }, 45000);
}
// live office: real open tickets from people who aren't on the ground floor show up on Floor 2
function f2Live(tickets) {
  if (STATIC || !f2.people.length) return;
  const open = tickets.filter((t) => t.type !== 'subtask' && t.type !== 'change' && t.type !== 'project' && !t.parent && t.requester && t.requester.includes('@'));
  const live = new Set();
  for (const t of open) {
    const h = [...t.requester].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % f2.people.length;
    const p = f2.people[h];
    if (['resolved', 'closed'].includes(t.status)) { f2Unmark(p, t.id); continue; }
    live.add(t.id); f2Marker(p, t);
  }
  f2.open = live.size;
  for (const [i, m] of [...f2.markers]) for (const id of [...m.tickets]) if (!live.has(id)) f2Unmark(f2.people[i], id);
  f2Hud();
}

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
  if (!STATIC && s.tickets) f2Live(s.tickets);
  renderPanels();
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
  buildUpperFloor(width);
  let i = 0;
  for (const v of agents.values()) await makeCharacter(v, i++);
  spawnStarters(true); // the new starters are already in the lounge when the page opens
  spawnEmployees();
  const zc = (Z_FRONT + Z_BACK) / 2;
  const dist = Math.max(30, width * 1.15);
  camera.position.set(0, dist * 0.66, zc + 2 + dist * 0.74);
  controls.target.set(0, 0, zc + 1.4); // a little forward, so the entrance is in view
  $('#loading').style.opacity = 0;
  setTimeout(() => $('#loading').remove(), 700);
}

let tween = null;
const clock = new THREE.Clock();
function tick() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const nowMs = performance.now();
  for (const v of starters) wanderStep(v, nowMs);
  for (const v of employees) employeeStep(v, nowMs);
  f2Tick(clock.elapsedTime);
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
  scene.environmentIntensity += (T.env - scene.environmentIntensity) * 0.05;
  for (const l of lamps) { const want = l.userData.neon ? Math.max(T.lamps, 2.5) : T.lamps; l.intensity += (want - l.intensity) * 0.05; }
  if (tween) {
    tween.t = Math.min(1, tween.t + dt * 1.6);
    const k = 1 - Math.pow(1 - tween.t, 3);
    controls.target.lerpVectors(tween.from, tween.to, k);
    camera.position.lerpVectors(tween.camFrom, tween.camTo, k);
    if (tween.t >= 1) tween = null;
  }
  controls.update();
  renderer.render(scene, camera);
  labels.render(scene, camera);
  requestAnimationFrame(tick);
}

function connect() {
  if (STATIC) {
    $('#live').textContent = '● Demo'; $('#live').classList.add('on');
    const box = $('#chatBox'); if (box) box.remove(); document.querySelectorAll('a[href="/2d"]').forEach((e) => e.remove());
    const s = STATIC.state;
    S0 = s;
    build(s).then(() => { tick(); onState(s); setTimeout(() => $('#btn-demo').click(), 6000); startFloor2Sim(); });
    return;
  }
  const es = new EventSource('/api/stream');
  es.onopen = () => { $('#live').textContent = '● Live'; $('#live').classList.add('on'); };
  es.onmessage = async (m) => {
    const s = JSON.parse(m.data);
    if (!S0) { S0 = s; await build(s); tick(); }
    onState(s);
  };
  es.onerror = () => { $('#live').textContent = '● Reconnecting'; $('#live').classList.remove('on'); };
}
connect();

// ---------- test chat: talk to the IT agents from the office ----------
{
  const box = $('#chatBox'), who = $('#chatWho'), log = $('#chatLog'), text = $('#chatText');
  if (box && !STATIC) {
    who.value = localStorage.getItem('vit-chat-user-name') || who.value;
    // pick anyone from HR by first name (the people walking around the office are in HR too)
    fetch('/chat/api/people').then((r) => r.json()).then((list) => {
      if (!Array.isArray(list)) return;
      $('#chatPeople').innerHTML = list.map((p) => `<option value="${esc(p.first_name)}">${esc(p.name)} · ${esc(p.job_title || '')}, ${esc(p.department || '')}</option>`).join('');
    }).catch(() => {});
    who.onchange = () => { localStorage.setItem('vit-chat-user-name', who.value.trim()); lastChat = ''; loadChat(); };
    $('#chatToggle').onclick = () => { box.classList.toggle('min'); $('#chatToggle').textContent = box.classList.contains('min') ? '+' : '–'; };
    let lastChat = '';
    async function loadChat() {
      try {
        const r = await fetch('/chat/api/messages?user=' + encodeURIComponent(who.value.trim()));
        const msgs = await r.json();
        if (!r.ok) { log.innerHTML = `<li class="muted">${esc(msgs.error || 'Chat is off')}</li>`; lastChat = ''; return; }
        const sig = JSON.stringify(msgs);
        if (sig === lastChat) return;
        lastChat = sig;
        log.innerHTML = msgs.length ? msgs.slice(-30).map((m) => `<li class="${m.from === 'user' ? 'user' : 'it'}">${esc(m.text)}<small>${m.from === 'user' ? 'You' : 'IT Help'}${m.ticket ? ' · ' + esc(m.ticket) : ''} · ${hhmm(m.at)}</small></li>`).join('')
          : '<li class="muted">No messages yet. Say what\'s wrong and watch the agents react.</li>';
        log.scrollTop = log.scrollHeight;
      } catch { /* office server restarting */ }
    }
    $('#chatForm').onsubmit = async (e) => {
      e.preventDefault();
      const t = text.value.trim();
      if (!t) return;
      text.value = '';
      const r = await fetch('/chat/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: who.value.trim(), text: t }) });
      // if you're testing as someone on the team floor, they say it out loud
      const me = employees.find((e) => e.name.toLowerCase() === who.value.trim().toLowerCase().split(/[\s.@]/)[0]);
      if (me && r.ok) empSay(me, '💬 ' + (t.length > 70 ? t.slice(0, 67) + '…' : t));
      if (!r.ok) log.insertAdjacentHTML('beforeend', `<li class="muted">${esc((await r.json()).error || 'Could not send')}</li>`);
      loadChat();
    };
    loadChat();
    setInterval(loadChat, 3000);
  }
}
