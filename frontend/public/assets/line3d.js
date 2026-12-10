/**
 * line3d.js — ภาพ 3D สายพานเครื่องชั่ง (checkweigher) ที่ถุงวิ่งตามข้อมูลจริง
 *
 *   สายพานเข้า → สายพานชั่ง (จอแสดงน้ำหนัก + ไฟสัญญาณ) → สายพานออก (แขนผลักถุงหลุดสเปกลงถังคัดออก)
 *   ถุง 1 ใบ = 1 แถวจาก /api/weights ของเครื่องที่เลือก — สีตามโซนเดียวกับหน้า Dashboard
 *
 * ใช้ three.js ที่เก็บไว้ในโปรเจกต์ (assets/vendor/three) จึงไม่ต้องต่ออินเทอร์เน็ต
 * ถ้ามีไฟล์ assets/models/pouch.glb (เช่น "Sealed Food Pouch" โดย firstprospect, CC BY 4.0)
 * ระบบจะใช้แทนถุงแบบจำลองอย่างง่ายโดยอัตโนมัติ
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

const T_ = (s) => (typeof window.t === 'function' ? window.t(String(s)) : String(s));
const $ = (id) => document.getElementById(id);

// ================= ข้อมูล / backend =================
const API_BASE = new URLSearchParams(location.search).get('api') || '';
let SCALE_ID = (() => { const n = Number.parseInt(new URLSearchParams(location.search).get('scale'), 10); return Number.isFinite(n) ? n : null; })();
const scaleQS = () => (SCALE_ID != null ? `&scaleId=${SCALE_ID}` : '');
const POLL_MS = 1000, STATUS_MS = 5000, STAT_N = 200, RECENT_N = 10;

const SPEC = { LSL: 80.5, TARGET: 82, USL: 85 };
let ZONE = { yellowPct: 60, redPct: 85 };
const ZC = { GREEN: '#0E9466', YELLOW: '#E3A008', RED: '#F0602B', OUT: '#D23A31', NONE: '#9AA6B8' };

async function api(path) {
  const res = await fetch(API_BASE + path, { cache: 'no-store', headers: { accept: 'application/json' } });
  let payload = null;
  try { payload = await res.json(); } catch (e) { /* ไม่ใช่ JSON */ }
  if (!res.ok) throw new Error((payload && payload.error) || `HTTP ${res.status}`);
  return payload || {};
}
/** โซนของน้ำหนัก (เหมือนหน้า Dashboard): GREEN | YELLOW | RED | OUT */
function zoneOf(v) {
  if (v > SPEC.USL || v < SPEC.LSL) return 'OUT';
  const d = v - SPEC.TARGET, lim = d >= 0 ? SPEC.USL - SPEC.TARGET : SPEC.TARGET - SPEC.LSL;
  if (!(lim > 0)) return 'GREEN';
  const r = Math.abs(d) / lim * 100;
  return r >= ZONE.redPct ? 'RED' : r >= ZONE.yellowPct ? 'YELLOW' : 'GREEN';
}
const fmt1 = (v) => Number(v).toFixed(1);
const fmtN = (v) => Number(v).toLocaleString('en-US');

// ================= ฉาก =================
// แสง/วัสดุแบบ PBR: HDRI โกดังจริง (Poly Haven, CC0) เป็นแสงรอบทิศ + เงาสะท้อน, ไฟนีออนเพดาน (RectAreaLight),
// พื้นคอนกรีต (Poly Haven, CC0), สแตนเลสลายขนแมว, อะคริลิกใส, แสงเรือง (bloom) ที่ไฟสัญญาณ/หลอดไฟ, เงาตามซอก (GTAO)
const stage = $('l3Stage'), canvas = $('l3Canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();
RectAreaLightUniformsLib.init();

const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.style.position = 'absolute';
labelRenderer.domElement.style.inset = '0';
$('l3Labels').appendChild(labelRenderer.domElement);

const scene = new THREE.Scene();
// เครื่องจักรแบบสร้างด้วยโค้ด (สำรอง) — ถูกแทนด้วย assets/models/line.glb ที่ปั้นใน Blender เมื่อโหลดสำเร็จ
const procRoot = new THREE.Group(); procRoot.name = 'procedural'; scene.add(procRoot);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;   // ใช้ชั่วคราวจนกว่า HDRI จะโหลดเสร็จ
scene.environmentIntensity = 0.7;
let hdrBg = null;
/** HDRI โกดัง: แสงรอบทิศ + เงาสะท้อนบนโลหะ/อะคริลิก + ฉากหลัง */
async function loadEnvironment() {
  try {
    const hdr = await new RGBELoader().loadAsync('assets/textures/warehouse_1k.hdr');
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = pmrem.fromEquirectangular(hdr).texture;
    hdrBg = hdr;
    applyTheme();
  } catch (err) {
    console.error('โหลด HDRI ไม่ได้ — ใช้แสงสำรอง:', err);
  }
}

const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.05, 120);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.49;
controls.minDistance = 0.8;
controls.maxDistance = 9;

const hemi = new THREE.HemisphereLight(0xf2f6ff, 0x6e665c, 0.3);
scene.add(hemi);
// ไฟเพดานหลัก (โทนขาวอุ่นเล็กน้อย ~4,500 K) — ตัวเดียวที่ทำเงา
const sun = new THREE.DirectionalLight(0xfff0dc, 1.7);
sun.position.set(0.9, 9, 3.4);
sun.target.position.set(0.3, 0, 0);
scene.add(sun.target);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -5.8, right: 5.8, top: 3.2, bottom: -3.2, near: 3, far: 15 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.015;
scene.add(sun);

// ---- ขนาด (หน่วยเมตร) ----
const BELT_Y = 0.80, BELT_W = 0.42;
const SEGS = [[-3.9, -1.04], [-0.96, 0.96], [1.04, 4.3]]; // เข้า / ชั่ง / ออก
const X_SPAWN = -3.72, X_WEIGH = 0, X_REJECT = 2.35, X_END = 4.22;
const GAP = 0.42;                                    // ระยะห่างระหว่างถุงตอนเครื่องเดินปกติ
const BIN = { x: X_REJECT, z: BELT_W / 2 + 0.36, floor: 0.2, top: 0.6, w: 0.56, d: 0.46 };
const CRATE = { x: 4.66, y: 0.5, w: 0.52, d: 0.4, h: 0.22 };   // ลังรับถุงที่ผ่าน (ปลายสายพาน)

// ---- texture ที่สร้างเอง ----
function canvasTex(w, h, draw, { srgb = false, repeat = 1 } = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat);
  t.anisotropy = MAX_ANISO;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
/** สแตนเลสลายขนแมว: เส้นยาวแนวนอนความเรียบไม่เท่ากัน (ใช้เป็น roughnessMap) */
const brushedRough = canvasTex(512, 512, (g, W, H) => {
  g.fillStyle = '#8a8a8a'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 3200; i++) {
    const y = Math.random() * H, x = Math.random() * W, len = 40 + Math.random() * 300, v = 95 + Math.random() * 90;
    g.strokeStyle = `rgba(${v},${v},${v},${0.15 + Math.random() * 0.35})`; g.lineWidth = 0.5 + Math.random() * 1.4;
    for (const off of [0, -W]) { g.beginPath(); g.moveTo(x + off, y); g.lineTo(x + off + len, y + (Math.random() - 0.5)); g.stroke(); }
  }
});
/** รอยยับของถุง (bumpMap) */
const crinkle = canvasTex(256, 256, (g, W, H) => {
  g.fillStyle = '#808080'; g.fillRect(0, 0, W, H);
  g.filter = 'blur(1.4px)';
  for (let i = 0; i < 70; i++) {
    let x = Math.random() * W, y = Math.random() * H, a = Math.random() * Math.PI;
    const v = Math.random() < 0.5 ? 60 : 200;
    g.strokeStyle = `rgba(${v},${v},${v},${0.25 + Math.random() * 0.35})`; g.lineWidth = 1 + Math.random() * 2.5;
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 4; k++) { a += (Math.random() - 0.5) * 1.2; x += Math.cos(a) * 22; y += Math.sin(a) * 22; g.lineTo(x, y); }
    g.stroke();
  }
});
/** กล่องกระดาษลูกฟูก */
const cartonTex = canvasTex(512, 384, (g, W, H) => {
  g.fillStyle = '#b8925f'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 2500; i++) { const v = Math.random() * 30 - 15; g.fillStyle = `rgba(${120 + v},${90 + v},${50 + v},.18)`; g.fillRect(Math.random() * W, Math.random() * H, 2, 1); }
  g.fillStyle = 'rgba(205,180,140,.75)'; g.fillRect(0, H / 2 - 26, W, 52);                  // เทปกาว
  g.fillStyle = '#3b2c1a'; g.font = '700 44px sans-serif'; g.textAlign = 'center';
  g.fillText('PET FOOD · POUCH', W / 2, 110); g.font = '600 30px sans-serif'; g.fillText('48 x 80 g', W / 2, 300);
  g.strokeStyle = '#3b2c1a'; g.lineWidth = 5; g.strokeRect(24, 24, W - 48, H - 48);
}, { srgb: true });

const texLoader = new THREE.TextureLoader();
const FLOOR = 80, TILE = 1.6;   // พื้น 80 ม. / ลาย texture 1 รอบ = 1.6 ม. (เห็นรอยพื้นชัด)
function polyTex(file, srgb, rep) {
  const t = texLoader.load(`assets/textures/${file}`);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep); t.anisotropy = MAX_ANISO;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---- วัสดุ ----
const M = {
  steel: new THREE.MeshPhysicalMaterial({ color: 0xc9cfd6, metalness: 1, roughness: 0.75, roughnessMap: brushedRough, envMapIntensity: 0.55 }),
  steelDark: new THREE.MeshPhysicalMaterial({ color: 0xb3bbc5, metalness: 1, roughness: 0.8, roughnessMap: brushedRough, envMapIntensity: 0.55 }),
  roller: new THREE.MeshStandardMaterial({ color: 0xcfd5dc, metalness: 1, roughness: 0.22, envMapIntensity: 0.6 }),
  frameBlue: new THREE.MeshPhysicalMaterial({ color: 0x1f4fd1, metalness: 0.1, roughness: 0.38, clearcoat: 0.6, clearcoatRoughness: 0.22 }),
  black: new THREE.MeshStandardMaterial({ color: 0x15191f, metalness: 0.1, roughness: 0.5 }),
  acrylicHQ: new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0.04, transmission: 1, thickness: 0.006, ior: 1.49, side: THREE.DoubleSide, envMapIntensity: 0.6 }),
  acrylicLQ: new THREE.MeshPhysicalMaterial({ color: 0xe8f0ff, metalness: 0, roughness: 0.04, clearcoat: 1, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false }),
  red: new THREE.MeshPhysicalMaterial({ color: 0xd3302a, metalness: 0, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.3 }),
  rubber: new THREE.MeshStandardMaterial({ color: 0x2f343b, roughness: 0.85 }),
  yellow: new THREE.MeshStandardMaterial({ color: 0xf0b400, roughness: 0.48 }),
  fixture: new THREE.MeshStandardMaterial({ color: 0xe9edf2, metalness: 0.4, roughness: 0.45 }),
  tube: new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 0.97).multiplyScalar(8) }),
  cable: new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.6 }),
  crate: new THREE.MeshPhysicalMaterial({ color: 0x1f5fd6, roughness: 0.5, clearcoat: 0.2 }),
  wood: new THREE.MeshStandardMaterial({ color: 0xb08a5a, roughness: 0.85 }),
  carton: new THREE.MeshStandardMaterial({ map: cartonTex, roughness: 0.92 }),
};

/** สายพาน PU สีขาว (เกรดอาหาร): ลายผ้าละเอียด + รอยต่อ — เลื่อน offset ตามความเร็วสายพานทุกเฟรม */
function beltTexture() {
  return canvasTex(512, 128, (g, W, H) => {
    g.fillStyle = '#e7ecee'; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 5000; i++) { const v = 205 + Math.random() * 40; g.fillStyle = `rgba(${v},${v + 3},${v + 5},.55)`; g.fillRect(Math.random() * W, Math.random() * H, 1 + Math.random() * 3, 1); }
    for (let i = 0; i < 14; i++) { g.fillStyle = `rgba(150,160,170,${0.05 + Math.random() * 0.08})`; g.fillRect(0, Math.random() * H, W, 1 + Math.random() * 3); }  // รอยสึกตามแนววิ่ง
    g.fillStyle = 'rgba(120,135,150,.3)'; g.fillRect(0, 0, 2, H);                                    // รอยต่อสายพาน
    g.fillStyle = 'rgba(90,105,120,.25)'; g.fillRect(W * 0.55, H * 0.3, 10, 3);                        // คราบเล็ก ๆ ให้เห็นว่าเลื่อน
  }, { srgb: true });
}
const RIB = 0.5; // ความยาวลายสายพาน 1 รอบ (ม.)
const beltTextures = [];

function box(w, h, d, mat, x, y, z, parent, shadow = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow; m.receiveShadow = true;
  (parent || procRoot).add(m);
  return m;
}
function cyl(r, h, mat, parent, seg = 24) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), mat);
  m.castShadow = true; m.receiveShadow = true;
  (parent || procRoot).add(m);
  return m;
}

/** สายพาน 1 ช่วง: ผิวสายพาน + ลูกกลิ้งหัวท้าย + โครงข้าง + ขา */
function conveyor(x0, x1, frameMat, legs = true) {
  const len = x1 - x0, cx = (x0 + x1) / 2;
  const tex = beltTexture(); tex.repeat.set(len / RIB, 1);
  beltTextures.push(tex);
  const beltMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0 });
  box(len, 0.012, BELT_W, beltMat, cx, BELT_Y - 0.006, 0).castShadow = false;
  box(len - 0.04, 0.05, BELT_W - 0.02, M.rubber, cx, BELT_Y - 0.04, 0);
  for (const x of [x0 + 0.02, x1 - 0.02]) {
    const r = cyl(0.03, BELT_W + 0.02, M.roller); r.rotation.x = Math.PI / 2; r.position.set(x, BELT_Y - 0.032, 0);
  }
  for (const s of [-1, 1]) box(len, 0.07, 0.025, frameMat, cx, BELT_Y - 0.05, s * (BELT_W / 2 + 0.018));
  if (!legs) return;
  const lh = BELT_Y - 0.085;
  for (const x of [x0 + 0.12, x1 - 0.12]) {
    for (const s of [-1, 1]) {
      box(0.04, lh, 0.04, M.steel, x, lh / 2, s * (BELT_W / 2 - 0.02));
      const f = cyl(0.035, 0.02, M.black); f.position.set(x, 0.01, s * (BELT_W / 2 - 0.02));
    }
    box(0.035, 0.035, BELT_W - 0.04, M.steel, x, 0.22, 0);
  }
  box(len - 0.24, 0.035, 0.035, M.steel, cx, 0.22, -(BELT_W / 2 - 0.02));
}

// ---- พื้นโรงงาน: คอนกรีตขัด (Poly Haven, CC0) + พื้นอีพ็อกซีใต้ไลน์ + เส้นเหลืองทางเดิน ----
// คอนกรีตขัดเคลือบเงา: ลาย/รอยจาก concrete_floor_worn_001 + ความเรียบไม่สม่ำเสมอจาก painted_concrete_02 + ชั้นเคลือบ (clearcoat)
const floorMat = new THREE.MeshPhysicalMaterial({
  map: polyTex('concrete_diff.jpg', true, FLOOR / TILE), normalMap: polyTex('concrete_nor_gl.jpg', false, FLOOR / TILE),
  roughnessMap: polyTex('epoxy_rough.jpg', false, FLOOR / 2.5), roughness: 0.95, metalness: 0, normalScale: new THREE.Vector2(1.4, 1.4),
  color: 0xd9dcda, clearcoat: 0.45, clearcoatRoughness: 0.25,
});
const floor = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR, FLOOR), floorMat);
floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
// ร่องรอยต่อพื้น (ตัดคอนกรีตทุก 4.5 ม.)
{
  const jm = new THREE.MeshStandardMaterial({ color: 0x3a3d40, roughness: 0.9 });
  for (let x = -8.25; x < 9.6; x += 4.5) { const j = new THREE.Mesh(new THREE.PlaneGeometry(0.012, 12.4), jm); j.rotation.x = -Math.PI / 2; j.position.set(x, 0.0008, 1.4); j.receiveShadow = true; scene.add(j); }
  for (let z = -3.3; z < 7.6; z += 4.5) { const j = new THREE.Mesh(new THREE.PlaneGeometry(18.2, 0.012), jm); j.rotation.x = -Math.PI / 2; j.position.set(0.5, 0.0008, z); j.receiveShadow = true; scene.add(j); }
}
// พื้นอีพ็อกซีสีเขียว (ลายจาก painted_concrete_02 ของ Poly Haven) — ระดับคุณภาพสูงสะท้อนเงาเครื่องจักรด้วย Reflector
const zoneMat = new THREE.MeshPhysicalMaterial({ color: 0x86b3a0, roughness: 0.9, clearcoat: 0.85, clearcoatRoughness: 0.1,
  map: polyTex('epoxy_diff.jpg', true, 10.2 / 2.5), roughnessMap: polyTex('epoxy_rough.jpg', false, 10.2 / 2.5),
  normalMap: polyTex('epoxy_nor_gl.jpg', false, 10.2 / 2.5), normalScale: new THREE.Vector2(0.6, 0.6) });
zoneMat.map.repeat.set(10.2 / 2.5, 2.6 / 2.5); zoneMat.roughnessMap.repeat.copy(zoneMat.map.repeat); zoneMat.normalMap.repeat.copy(zoneMat.map.repeat);
const zonePlane = new THREE.Mesh(new THREE.PlaneGeometry(10.2, 2.6), zoneMat);
zonePlane.rotation.x = -Math.PI / 2; zonePlane.position.set(0.25, 0.002, 0.15); zonePlane.receiveShadow = true; scene.add(zonePlane);
const floorMirror = new Reflector(new THREE.PlaneGeometry(10.2, 2.6), { textureWidth: 1024, textureHeight: 512, color: 0x8a9a94 });
floorMirror.rotation.x = -Math.PI / 2; floorMirror.position.set(0.25, 0.0012, 0.15); floorMirror.visible = false; scene.add(floorMirror);
for (const z of [-1.15, 1.45]) { const s = new THREE.Mesh(new THREE.PlaneGeometry(10.2, 0.08), M.yellow); s.rotation.x = -Math.PI / 2; s.position.set(0.25, 0.003, z); s.receiveShadow = true; scene.add(s); }
for (const x of [-4.85, 5.35]) { const s = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 2.68), M.yellow); s.rotation.x = -Math.PI / 2; s.position.set(x, 0.003, 0.15); s.receiveShadow = true; scene.add(s); }

// ---- อาคารโรงงาน: ผนังเมทัลชีท + กระเบื้องส่วนล่าง, หลังคาลอน + คานเหล็ก, เสาคอนกรีต + แถบเตือน, หน้าต่าง, ประตูม้วน, ป้าย ----
// texture จาก Poly Haven (CC0) — ดู assets/textures/CREDITS.txt
const ROOM = { x0: -8.6, x1: 9.6, z0: -4.8, z1: 7.6, h: 6.2, tile: 1.2 };
const roomRoot = new THREE.Group(); roomRoot.name = 'room'; scene.add(roomRoot);
function texSet(name, rx, ry, extra = {}) {
  const t = (m, srgb) => { const x = texLoader.load(`assets/textures/${name}_${m}.jpg`); x.wrapS = x.wrapT = THREE.RepeatWrapping; x.repeat.set(rx, ry); x.anisotropy = MAX_ANISO; if (srgb) x.colorSpace = THREE.SRGBColorSpace; return x; };
  return { map: t('diff', true), normalMap: t('nor_gl'), roughnessMap: t('rough'), ...extra };
}
function plane(w, h, mat, x, y, z, ry = 0, rx = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(x, y, z); m.rotation.set(rx, ry, 0); m.receiveShadow = true; roomRoot.add(m); return m;
}
const steelPaint = new THREE.MeshStandardMaterial({ color: 0x3d434b, roughness: 0.55, metalness: 0.45 });
/** ผนัง 1 ด้าน: ส่วนล่าง 1.2 ม. กระเบื้องขาว + ราวกันชนสแตนเลส, ส่วนบนเมทัลชีทลอน */
function wall(len, cx, cz, ry) {
  const H = ROOM.h, low = ROOM.tile;
  const up = new THREE.MeshStandardMaterial(texSet('wallpanel', len / 3, (H - low) / 3, { roughness: 1, metalness: 0.25 }));
  plane(len, H - low, up, cx, low + (H - low) / 2, cz, ry);
  const tile = new THREE.MeshStandardMaterial(texSet('walltile', len / 1.2, low / 1.2, { roughness: 0.75 }));
  plane(len, low, tile, cx, low / 2, cz, ry);
  const n = new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry));            // ทิศหันเข้าห้อง
  const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.08, 0.04), M.steel);
  rail.position.set(cx + n.x * 0.02, low, cz + n.z * 0.02); rail.rotation.y = ry; rail.castShadow = false; rail.receiveShadow = true; roomRoot.add(rail);
  const cove = new THREE.Mesh(new THREE.BoxGeometry(len, 0.1, 0.03), new THREE.MeshStandardMaterial({ color: 0x5f7a70, roughness: 0.5 }));
  cove.position.set(cx + n.x * 0.015, 0.05, cz + n.z * 0.015); cove.rotation.y = ry; roomRoot.add(cove);
}
const RW = ROOM.x1 - ROOM.x0, RD = ROOM.z1 - ROOM.z0, RCX = (ROOM.x0 + ROOM.x1) / 2, RCZ = (ROOM.z0 + ROOM.z1) / 2;
wall(RW, RCX, ROOM.z0, 0);               // ผนังหลัง
wall(RW, RCX, ROOM.z1, Math.PI);         // ผนังหน้า (อยู่หลังกล้อง)
wall(RD, ROOM.x0, RCZ, Math.PI / 2);     // ผนังซ้าย
wall(RD, ROOM.x1, RCZ, -Math.PI / 2);    // ผนังขวา
// หลังคาลอน + คานเหล็กรูปตัว I + แป
const roofMat = new THREE.MeshStandardMaterial(texSet('roof', RW / 2, RD / 2, { metalness: 0.6, roughness: 1, color: 0xc9ccd0 }));
plane(RW, RD, roofMat, RCX, ROOM.h, RCZ, 0, Math.PI / 2);
for (let x = ROOM.x0 + 1.5; x < ROOM.x1; x += 4.2) {
  for (const [w, h, y] of [[0.2, 0.02, ROOM.h - 0.31], [0.2, 0.02, ROOM.h - 0.01], [0.012, 0.3, ROOM.h - 0.16]]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, RD), steelPaint); b.position.set(x, y, RCZ); roomRoot.add(b);
  }
}
for (let z = ROOM.z0 + 1.2; z < ROOM.z1; z += 1.6) {
  const b = new THREE.Mesh(new THREE.BoxGeometry(RW, 0.1, 0.05), steelPaint); b.position.set(RCX, ROOM.h - 0.36, z); roomRoot.add(b);
}
// เสาคอนกรีตหล่อ + แถบเตือนเหลืองดำที่โคน
const hazardTex = canvasTex(256, 512, (g, W, H) => {
  g.fillStyle = '#f2b400'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#16181b';
  for (let k = -H; k < W + H; k += 90) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k + 45, 0); g.lineTo(k + 45 - H, H); g.lineTo(k - H, H); g.closePath(); g.fill(); }
}, { srgb: true });
const hazardMat = new THREE.MeshStandardMaterial({ map: hazardTex, roughness: 0.5 });
const pillarMat = new THREE.MeshStandardMaterial(texSet('pillar', 0.45 / 1.6, ROOM.h / 1.6, { roughness: 1 }));
for (const [px, pz] of [[-1.4, -2.9], [3.6, -2.9], [-5.6, ROOM.z0 + 0.25], [7.4, ROOM.z0 + 0.25]]) {
  const c = new THREE.Mesh(new THREE.BoxGeometry(0.45, ROOM.h, 0.45), pillarMat); c.position.set(px, ROOM.h / 2, pz); c.castShadow = true; c.receiveShadow = true; roomRoot.add(c);
  const h = new THREE.Mesh(new THREE.BoxGeometry(0.47, 1.0, 0.47), hazardMat); h.position.set(px, 0.5, pz); h.receiveShadow = true; roomRoot.add(h);
}
// หน้าต่างแถวบน (แสงกลางวันเข้า — โหมดมืดเป็นกลางคืน)
const windowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.85, 0.93, 1).multiplyScalar(2.2) });
const frameMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.8, roughness: 0.35 });
for (const wx of [-6.2, -2.2, 1.8, 5.8]) {
  plane(2.6, 1.0, windowMat, wx, 4.7, ROOM.z0 + 0.01);
  for (const [w, h, x, y] of [[2.7, 0.06, wx, 5.2], [2.7, 0.06, wx, 4.2], [0.06, 1.06, wx - 1.32, 4.7], [0.06, 1.06, wx + 1.32, 4.7], [0.04, 1.0, wx, 4.7]]) {
    const f = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), frameMat); f.position.set(x, y, ROOM.z0 + 0.03); roomRoot.add(f);
  }
}
// ประตูม้วน (ลอนแนวนอน) + เสากรอบแถบเตือน + กล่องม้วน
{
  const dx = 6.3, dw = 3.0, dh = 3.4, z = ROOM.z0 + 0.012;
  const doorTex = texSet('roof', 1, dh / 0.6, { metalness: 0.7, roughness: 1, color: 0xd5d9de });
  for (const k of ['map', 'normalMap', 'roughnessMap']) { doorTex[k].rotation = Math.PI / 2; doorTex[k].repeat.set(dh / 1.2, dw / 2); }
  plane(dw, dh, new THREE.MeshStandardMaterial(doorTex), dx, dh / 2, z);
  for (const sx of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.16, dh + 0.3, 0.12), hazardMat); p.position.set(dx + sx * (dw / 2 + 0.08), (dh + 0.3) / 2, z + 0.05); roomRoot.add(p); }
  const drum = new THREE.Mesh(new THREE.BoxGeometry(dw + 0.4, 0.45, 0.4), steelPaint); drum.position.set(dx, dh + 0.5, z + 0.2); roomRoot.add(drum);
}
// ป้ายในโรงงาน (ภาษาไทย + อังกฤษ แบบป้ายจริง)
function signTex(w, h, draw) { return canvasTex(w, h, draw, { srgb: true }); }
function sign(tex, w, h, x, y, z, ry = 0, glow = false) {
  const mat = glow ? new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.6, 1.6, 1.6) }) : new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 });
  tex.repeat.set(1, 1);
  return plane(w, h, mat, x, y, z, ry);
}
const F = () => fontFamily();
sign(signTex(1024, 640, (g, W, H) => {
  g.fillStyle = '#0d7a43'; g.fillRect(0, 0, W, H); g.fillStyle = '#fff'; g.fillRect(14, 14, W - 28, H - 28); g.fillStyle = '#0d7a43'; g.fillRect(24, 24, W - 48, 170);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `700 78px ${F()}`; g.fillText('พื้นที่ผลิตอาหาร', W / 2, 105); g.font = `600 44px ${F()}`; g.fillText('FOOD PRODUCTION AREA', W / 2, 168);
  g.fillStyle = '#0d3b24'; g.font = `600 46px ${F()}`; g.textAlign = 'left';
  ['✓ สวมหมวกคลุมผม · Hair net', '✓ สวมผ้าปิดปาก · Face mask', '✓ ล้างมือก่อนเข้าไลน์ · Wash hands'].forEach((t, i) => g.fillText(t, 70, 280 + i * 105));
}), 1.6, 1.0, -3.6, 2.2, ROOM.z0 + 0.02);
sign(signTex(1024, 640, (g, W, H) => {
  g.fillStyle = '#f2c200'; g.fillRect(0, 0, W, H); g.strokeStyle = '#111'; g.lineWidth = 18; g.strokeRect(20, 20, W - 40, H - 40);
  g.fillStyle = '#111'; g.beginPath(); g.moveTo(W / 2, 70); g.lineTo(W / 2 + 150, 330); g.lineTo(W / 2 - 150, 330); g.closePath(); g.fill();
  g.fillStyle = '#f2c200'; g.font = `800 190px ${F()}`; g.textAlign = 'center'; g.fillText('!', W / 2, 315);
  g.fillStyle = '#111'; g.font = `700 70px ${F()}`; g.fillText('ระวัง! เครื่องจักรกำลังทำงาน', W / 2, 450); g.font = `600 46px ${F()}`; g.fillText('CAUTION · MOVING MACHINERY', W / 2, 530);
}), 1.3, 0.81, 0.6, 2.4, ROOM.z0 + 0.02);
sign(signTex(1024, 384, (g, W, H) => {
  g.fillStyle = '#0a8f4a'; g.fillRect(0, 0, W, H); g.fillStyle = '#fff'; g.font = `800 150px ${F()}`; g.textAlign = 'center'; g.fillText('ทางออก  EXIT', W / 2 + 60, 245);
  g.beginPath(); g.moveTo(80, 190); g.lineTo(190, 110); g.lineTo(190, 160); g.lineTo(260, 160); g.lineTo(260, 220); g.lineTo(190, 220); g.lineTo(190, 270); g.closePath(); g.fill();
}), 1.1, 0.41, 6.3, 4.25, ROOM.z0 + 0.03, 0, true);
// ป้ายชื่อไลน์แขวนเหนือสายพานเข้า (อัปเดตตามเครื่องที่เลือก)
const lineSignCanvas = document.createElement('canvas'); lineSignCanvas.width = 1024; lineSignCanvas.height = 256;
const lineSignTex = new THREE.CanvasTexture(lineSignCanvas); lineSignTex.colorSpace = THREE.SRGBColorSpace; lineSignTex.anisotropy = MAX_ANISO;
{
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.4), new THREE.MeshStandardMaterial({ map: lineSignTex, roughness: 0.4, side: THREE.DoubleSide }));
  m.position.set(-2.3, 3.3, -2.3); roomRoot.add(m);
  for (const sx of [-0.7, 0.7]) { const c = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, ROOM.h - 3.5, 6), M.cable); c.position.set(-2.3 + sx, (ROOM.h + 3.5) / 2, -2.3); roomRoot.add(c); }
}
function drawLineSign() {
  const g = lineSignCanvas.getContext('2d'), W = 1024, H = 256;
  g.fillStyle = '#1d4ed8'; g.fillRect(0, 0, W, H); g.fillStyle = '#ffffff'; g.fillRect(10, 10, W - 20, 6); g.fillRect(10, H - 16, W - 20, 6);
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `600 52px ${fontFamily()}`; g.fillText('LINE', W / 2, 70);
  const name = machine.name || 'Checkweigher'; let fs = 104; g.font = `800 ${fs}px ${fontFamily()}`;
  while (g.measureText(name).width > W - 80 && fs > 40) { fs -= 4; g.font = `800 ${fs}px ${fontFamily()}`; }
  g.fillText(name, W / 2, 160);
  lineSignTex.needsUpdate = true;
}

// ---- โคมไฟนีออนเพดาน (แสงนุ่มแบบโรงงาน + เงาสะท้อนเป็นแถบบนสแตนเลส) ----
const tubeLights = [];
for (const x of [-2.4, 0.1, 2.6]) {
  const ra = new THREE.RectAreaLight(0xf3f7ff, 5, 2.0, 0.2);
  ra.position.set(x, 3.38, 0.15); ra.lookAt(x, 0, 0.15); scene.add(ra); tubeLights.push(ra);
  box(2.12, 0.05, 0.3, M.fixture, x, 3.45, 0.15, null, false);
  const tube = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.03, 0.2), M.tube); tube.position.set(x, 3.41, 0.15); procRoot.add(tube);
  for (const d of [-0.9, 0.9]) cyl(0.004, 3, M.cable, null, 6).position.set(x + d, 4.97, 0.15);
}

// ---- ของประกอบฉาก: พาเลทกล่องสินค้า ----
function pallet(x, z, rows) {
  const g = new THREE.Group(); g.position.set(x, 0, z); procRoot.add(g);
  for (const dz of [-0.45, 0, 0.45]) box(1.2, 0.1, 0.1, M.wood, 0, 0.05, dz, g);
  for (let i = 0; i < 7; i++) box(0.14, 0.022, 1.0, M.wood, -0.53 + i * 0.177, 0.111, 0, g);
  for (let r = 0; r < rows; r++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const b = box(0.38, 0.3, 0.31, M.carton, -0.39 + i * 0.39, 0.274 + r * 0.302, -0.32 + j * 0.32, g);
    b.rotation.y = (Math.random() - 0.5) * 0.03;
  }
  return g;
}
pallet(4.85, -2.05, 3).rotation.y = 0.08;
pallet(-4.4, -2.1, 2).rotation.y = -0.05;

// ---- สายพาน 3 ช่วง ----
conveyor(SEGS[0][0], SEGS[0][1], M.steelDark);
conveyor(SEGS[1][0], SEGS[1][1], M.frameBlue, false);
conveyor(SEGS[2][0], SEGS[2][1], M.steelDark);
// รางกั้นข้างของสายพานเข้า
for (const s of [-1, 1]) {
  box(SEGS[0][1] - SEGS[0][0] - 0.2, 0.03, 0.012, M.steel, (SEGS[0][0] + SEGS[0][1]) / 2, BELT_Y + 0.05, s * (BELT_W / 2 + 0.005));
  for (const x of [-3.5, -2.4, -1.3]) box(0.012, 0.07, 0.012, M.steel, x, BELT_Y + 0.0, s * (BELT_W / 2 + 0.005));
}

// ---- เครื่องชั่ง: ตู้ด้านล่าง + ฝาครอบอะคริลิก + เซนเซอร์ + จอ + ไฟสัญญาณ ----
box(1.78, BELT_Y - 0.12, 0.6, M.steel, 0, (BELT_Y - 0.12) / 2, 0);
box(1.7, 0.4, 0.008, M.steelDark, 0, 0.36, 0.302, null, false);           // ฝาตู้ด้านหน้า
box(0.14, 0.03, 0.01, M.black, 0.6, 0.48, 0.308, null, false);             // มือจับ
box(0.14, 0.03, 0.01, M.black, -0.6, 0.48, 0.308, null, false);
const hood = new THREE.Group(); procRoot.add(hood);
let hoodPanel = box(1.84, 0.32, 0.6, M.acrylicHQ, 0, BELT_Y + 0.17, 0, hood, false);
hoodPanel.castShadow = false; hoodPanel.receiveShadow = false;
for (const [x, z] of [[-0.92, -0.3], [0.92, -0.3], [-0.92, 0.3], [0.92, 0.3]]) box(0.025, 0.34, 0.025, M.steel, x, BELT_Y + 0.17, z, hood);
for (const z of [-0.3, 0.3]) box(1.86, 0.025, 0.025, M.steel, 0, BELT_Y + 0.335, z, hood);
for (const x of [-0.92, 0.92]) box(0.025, 0.025, 0.62, M.steel, x, BELT_Y + 0.335, 0, hood);
// เซนเซอร์ตาแมว (photo eye) ตรงทางเข้า
for (const s of [-1, 1]) box(0.04, 0.06, 0.04, M.black, -0.9, BELT_Y + 0.04, s * (BELT_W / 2 + 0.04));
const beamMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3b30).multiplyScalar(14), transparent: true, opacity: 0.55 });
const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, BELT_W + 0.06, 6), beamMat);
beam.rotation.x = Math.PI / 2; beam.position.set(-0.9, BELT_Y + 0.04, 0); procRoot.add(beam);

// จอแสดงผล (HMI) บนเสา
const hmi = new THREE.Group(); hmi.position.set(-0.45, 0, -0.42); procRoot.add(hmi);
cyl(0.025, 1.4, M.steel, hmi).position.set(0, 0.7, 0);
cyl(0.09, 0.02, M.steelDark, hmi).position.set(0, 0.01, 0);
const scrHousing = box(0.52, 0.36, 0.06, M.black, 0, 1.52, 0, hmi);
scrHousing.rotation.x = -0.12;
const scrCanvas = document.createElement('canvas'); scrCanvas.width = 1024; scrCanvas.height = 688;
const scrTex = new THREE.CanvasTexture(scrCanvas); scrTex.colorSpace = THREE.SRGBColorSpace; scrTex.anisotropy = MAX_ANISO;
const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.48, 0.322), new THREE.MeshBasicMaterial({ map: scrTex, color: new THREE.Color(1.6, 1.6, 1.6) }));   // จอสว่างพอหลัง tone mapping แต่ไม่ถึงขั้นเรือง
screen.position.set(0, 0, 0.031); scrHousing.add(screen);
hmi.rotation.y = 0.18;

// ไฟสัญญาณ 3 สี บนฝาครอบ
const tower = new THREE.Group(); tower.position.set(0.78, BELT_Y + 0.35, -0.24); procRoot.add(tower);
cyl(0.012, 0.18, M.steel, tower).position.y = 0.09;
const lampDefs = [['red', 0xff3b30], ['amber', 0xffb020], ['green', 0x22c55e]];
const lamps = {};
lampDefs.forEach(([k, col], i) => {
  const mat = new THREE.MeshPhysicalMaterial({ color: col, emissive: col, emissiveIntensity: 0.05, roughness: 0.25, clearcoat: 1, transparent: true, opacity: 0.94 });
  const l = cyl(0.036, 0.062, mat, tower); l.position.y = 0.33 - i * 0.066;
  mat.userData.base = new THREE.Color(col);
  lamps[k] = mat;
});
cyl(0.038, 0.012, M.black, tower).position.y = 0.37;
cyl(0.038, 0.02, M.black, tower).position.y = 0.19;

// ---- จุดคัดออก: แขนผลัก (กระบอกลม) + ถังคัดออก ----
const pusher = new THREE.Group(); pusher.position.set(X_REJECT, BELT_Y + 0.05, 0); procRoot.add(pusher);
const PUSH_REST = -(BELT_W / 2 + 0.03), PUSH_OUT = BELT_W / 2 - 0.02;
const cylBody = cyl(0.04, 0.3, M.steel, pusher); cylBody.rotation.x = Math.PI / 2; cylBody.position.z = -(BELT_W / 2 + 0.27);
box(0.06, 0.08, 0.06, M.frameBlue, 0, 0, -(BELT_W / 2 + 0.44), pusher);
const post = box(0.05, BELT_Y + 0.05, 0.05, M.steelDark, 0, -(BELT_Y + 0.05) / 2, -(BELT_W / 2 + 0.36), pusher);
post.castShadow = true;
let rod = cyl(0.012, 1, M.roller, pusher); rod.rotation.x = Math.PI / 2;
let paddle = box(0.26, 0.09, 0.016, M.frameBlue, 0, 0, PUSH_REST, pusher);
let pushT = -1; // เวลาเริ่มผลัก (วินาที) — -1 = อยู่กับที่
function placePusher(z) {
  paddle.position.z = z;
  const back = -(BELT_W / 2 + 0.12);
  const len = Math.max(0.01, z - back);
  if (rod.userData.alongZ) rod.scale.z = len; else rod.scale.y = len;   // แกนก้านสูบ: ของ Blender ยาวตามแกน z
  rod.position.z = (z + back) / 2;
}
placePusher(PUSH_REST);
// ถังคัดออก (เปิดด้านบน)
const bin = new THREE.Group(); bin.position.set(BIN.x, 0, BIN.z); procRoot.add(bin);
const binH = BIN.top;
box(BIN.w, 0.02, BIN.d, M.red, 0, 0.17, 0, bin);
box(BIN.w, binH - 0.16, 0.02, M.red, 0, (binH + 0.16) / 2, BIN.d / 2, bin);
box(BIN.w, binH - 0.16, 0.02, M.red, 0, (binH + 0.16) / 2, -BIN.d / 2, bin);
for (const s of [-1, 1]) box(0.02, binH - 0.16, BIN.d, M.red, s * BIN.w / 2, (binH + 0.16) / 2, 0, bin);
for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const w = cyl(0.03, 0.04, M.black, bin); w.rotation.z = Math.PI / 2; w.position.set(x * (BIN.w / 2 - 0.06), 0.03, z * (BIN.d / 2 - 0.06)); }
for (const s of [-1, 1]) box(0.03, 0.14, 0.03, M.steelDark, s * (BIN.w / 2 - 0.06), 0.1, 0, bin);
const binLabelCanvas = document.createElement('canvas'); binLabelCanvas.width = 512; binLabelCanvas.height = 160;
const binLabelTex = new THREE.CanvasTexture(binLabelCanvas); binLabelTex.colorSpace = THREE.SRGBColorSpace;
const binLabel = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.137), new THREE.MeshStandardMaterial({ map: binLabelTex, roughness: 0.6 }));
binLabel.position.set(0, 0.42, BIN.d / 2 + 0.012); bin.add(binLabel);
function drawBinLabel() {
  const g = binLabelCanvas.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 512, 160);
  g.fillStyle = '#d23a31'; g.fillRect(10, 10, 492, 140);
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `700 64px ${fontFamily()}`; g.fillText('REJECT', 256, 62);
  g.font = `600 34px ${fontFamily()}`; g.fillText(T_('ถังคัดออก'), 256, 118);
  binLabelTex.needsUpdate = true;
}
// ลังพลาสติกรับถุงที่ผ่าน ตั้งบนโต๊ะสแตนเลสที่ปลายสายพาน
{
  const t = new THREE.Group(); t.position.set(CRATE.x, 0, 0); procRoot.add(t);
  box(0.62, 0.03, 0.56, M.steel, 0, CRATE.y - 0.015, 0, t);
  for (const [dx, dz] of [[-0.28, -0.25], [0.28, -0.25], [-0.28, 0.25], [0.28, 0.25]]) box(0.035, CRATE.y - 0.03, 0.035, M.steel, dx, (CRATE.y - 0.03) / 2, dz, t);
  box(0.52, 0.02, 0.48, M.steel, 0, 0.16, 0, t);
  const c = new THREE.Group(); c.position.set(0, CRATE.y, 0); t.add(c);
  box(CRATE.w, 0.015, CRATE.d, M.crate, 0, 0.008, 0, c);
  for (const s of [-1, 1]) { box(CRATE.w, CRATE.h, 0.015, M.crate, 0, CRATE.h / 2, s * CRATE.d / 2, c); box(0.015, CRATE.h, CRATE.d, M.crate, s * CRATE.w / 2, CRATE.h / 2, 0, c); }
}
// รางลาดจากขอบสายพานลงถัง
const chute = box(0.34, 0.012, 0.3, M.steel, X_REJECT, BELT_Y - 0.08, BELT_W / 2 + 0.14);
chute.rotation.x = 0.55;

// ================= โมเดลไลน์ที่ปั้นใน Blender (assets/models/line.glb) =================
// ชิ้นที่มีชื่อ = ชิ้นที่หน้าเว็บขยับ/เปลี่ยนสี, ที่เหลือใช้วัสดุของหน้าเว็บตามชื่อวัสดุ (ยกเว้นไม้/ของจาก Poly Haven ที่มี texture ของตัวเอง)
const GLB_MATS = {
  Steel: M.steel, SteelDark: M.steelDark, Chrome: M.roller, PaintBlue: M.frameBlue, BlackPlastic: M.black,
  Rubber: M.rubber, RedPlastic: M.red, YellowPaint: M.yellow,
  PaintMotor: new THREE.MeshPhysicalMaterial({ color: 0x4f5d6e, roughness: 0.42, metalness: 0.2, clearcoat: 0.4, clearcoatRoughness: 0.3 }),
  EStopRed: new THREE.MeshPhysicalMaterial({ color: 0xc8140f, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.08 }),
  ButtonGreen: new THREE.MeshPhysicalMaterial({ color: 0x14a34a, roughness: 0.25, clearcoat: 1, emissive: 0x0d7a35, emissiveIntensity: 0.6 }),
  Aluminum: new THREE.MeshPhysicalMaterial({ color: 0xd2d7dd, metalness: 1, roughness: 0.55, roughnessMap: brushedRough, envMapIntensity: 0.6 }),
  WhitePlastic: new THREE.MeshPhysicalMaterial({ color: 0xeeeeea, roughness: 0.42, clearcoat: 0.2 }),
  PillarPaint: new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.82 }),
};
let lineModel = null;
async function loadLineModel() {
  try {
    const gltf = await new GLTFLoader().loadAsync('assets/models/line.glb');
    const root = gltf.scene, named = {};
    root.traverse((o) => {
      if (o.name) named[o.name] = o;
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      const rep = GLB_MATS[o.material && o.material.name];
      if (rep) o.material = rep;
      else if (o.material && o.material.isMeshStandardMaterial) o.material.envMapIntensity = 0.8;
    });
    // สายพาน: ลายเลื่อนตามความเร็ว (UV ของ Blender = ระยะทางตามวง / 0.5 ม.)
    beltTextures.length = 0;
    for (const nm of ['belt_in', 'belt_weigh', 'belt_out']) {
      const b = named[nm]; if (!b) continue;
      const tx = beltTexture(); tx.repeat.set(1, 1); beltTextures.push(tx);
      b.material = new THREE.MeshStandardMaterial({ map: tx, roughness: 0.55, side: THREE.DoubleSide });
      b.castShadow = false;
    }
    if (named.pusher_rod && named.pusher_paddle) {
      rod = named.pusher_rod; rod.userData.alongZ = true; paddle = named.pusher_paddle;
      paddle.position.z = PUSH_REST; placePusher(PUSH_REST);
    }
    for (const [nm, k] of [['lamp_red', 'red'], ['lamp_amber', 'amber'], ['lamp_green', 'green']]) if (named[nm]) named[nm].material = lamps[k];
    // texture ที่วาดเองบนชิ้นของ glTF: ใช้ UV แบบ glTF (ไม่กลับแนวตั้ง)
    if (named.hmi_screen) { named.hmi_screen.material = screen.material; scrTex.flipY = false; scrTex.needsUpdate = true; named.hmi_screen.castShadow = false; }
    if (named.bin_label) { named.bin_label.material = binLabel.material; binLabelTex.flipY = false; binLabelTex.needsUpdate = true; }
    if (named.beam) { named.beam.material = beamMat; named.beam.castShadow = false; }
    if (named.hood_glass) { hoodPanel = named.hood_glass; hoodPanel.castShadow = false; hoodPanel.receiveShadow = false; }
    // โคมนีออนเพดาน (Poly Haven): ให้หน้าโคมสว่างเหมือนเปิดไฟอยู่
    root.traverse((o) => {
      if (o.isMesh && /fluorescent/i.test(o.name + (o.parent ? o.parent.name : '')) && o.material) {
        o.material = o.material.clone(); o.material.emissive = new THREE.Color(0xffffff); o.material.emissiveMap = o.material.map; o.material.emissiveIntensity = 1.4;
        o.castShadow = false;
      }
    });
    const lampSrc = root.getObjectByName(Object.keys(named).find((k) => /fluorescent/i.test(k)) || '');
    if (lampSrc) {
      for (const z of [-2.6, 2.9]) for (const x of [-5.8, -2.4, 0.1, 2.6, 6.0]) { const c = lampSrc.clone(); c.position.set(x, 3.36, z); root.add(c); }
      root.updateMatrixWorld(true);
      root.traverse((o) => { if (o.isMesh && /fluorescent/i.test(o.name + (o.parent ? o.parent.name : ''))) {
        const p = new THREE.Vector3(); o.getWorldPosition(p);
        for (const dx of [-0.35, 0.35]) { const c = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, ROOM.h - 3.4, 6), M.cable); c.position.set(p.x + dx, (ROOM.h + 3.4) / 2, p.z); roomRoot.add(c); }
      } });
    }
    Object.assign(CRATE, { x: 4.62, y: 0.5, w: 0.2, d: 0.4 });        // ลังพลาสติกของ Poly Haven (หมุนตามแนวขวาง)
    scene.remove(procRoot);
    scene.add(root); lineModel = root;
    applyQuality(qLevel);
    drawScreen(); drawBinLabel();
  } catch (err) {
    console.error('โหลด line.glb ไม่ได้ — ใช้เครื่องแบบสร้างด้วยโค้ดแทน:', err);
  }
}

// ================= ถุง (pouch) =================
const POUCH = { L: 0.2, W: 0.135, T: 0.036 };
/** ถุงแบบจำลอง: กล่องแบ่งละเอียดแล้วดัดให้พองตรงกลาง แบนที่ขอบ มีแถบซีลด้านหนึ่ง (นอนบนสายพาน) */
function pouchGeometry() {
  const { L, W, T } = POUCH;
  const g = new THREE.BoxGeometry(L, T, W, 40, 2, 28);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const u = x / (L / 2), v = z / (W / 2);
    let puff = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u), 5)), 0.55) * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(v), 4)), 0.5);
    const seal = THREE.MathUtils.smoothstep(u, 0.7, 0.78);
    puff = Math.max(0.05, puff * (1 - seal) + 0.07 * seal);
    p.setY(i, y > 1e-6 ? T * 0.8 * puff : y < -1e-6 ? -T * 0.2 * puff : 0);
  }
  g.computeVertexNormals();
  return g;
}
let pouchGeo = null;
const labelMats = new Map(); // ลายฉลากต่อชื่อสินค้า

function fontFamily() { return getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif'; }
function hashHue(s) { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 360; }

/** ฉลากบนหน้าถุง: สีตามชื่อสินค้า (โปรแกรมบนเครื่อง) + น้ำหนักสุทธิ */
function labelMaterial(name) {
  const key = `${name}|${SPEC.TARGET}`;
  if (labelMats.has(key)) return labelMats.get(key);
  const c = document.createElement('canvas'); c.width = 600; c.height = 404;
  const g = c.getContext('2d'), hue = hashHue(name || 'pouch');
  const bg = g.createLinearGradient(0, 0, 600, 404);
  bg.addColorStop(0, '#f1f4f8'); bg.addColorStop(1, '#d9dfe7');
  g.fillStyle = bg; g.fillRect(0, 0, 600, 404);
  g.fillStyle = `hsl(${hue},55%,42%)`; g.fillRect(0, 0, 600, 58);              // แถบสีสินค้า
  // แถบซีล (ปลายถุงด้าน +x)
  const sx = 600 * 0.885;
  const sg = g.createLinearGradient(sx, 0, 600, 0); sg.addColorStop(0, '#cfd6df'); sg.addColorStop(1, '#f4f7fa');
  g.fillStyle = sg; g.fillRect(sx, 0, 600 - sx, 404);
  g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 2;
  for (let x = sx + 8; x < 600; x += 9) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 404); g.stroke(); }
  // หน้าต่างฉลาก
  g.fillStyle = 'rgba(255,255,255,.96)';
  g.beginPath(); g.roundRect(46, 84, 420, 250, 30); g.fill();
  g.fillStyle = `hsl(${hue},60%,28%)`; g.textAlign = 'center'; g.textBaseline = 'middle';
  const words = String(name || 'Pet food pouch').replace(/^No\.\S+\s*/, '').trim() || 'Pet food pouch';
  let fs = 54; g.font = `700 ${fs}px ${fontFamily()}`;
  while (g.measureText(words).width > 380 && fs > 26) { fs -= 2; g.font = `700 ${fs}px ${fontFamily()}`; }
  g.fillText(words, 256, 178);
  g.font = `600 34px ${fontFamily()}`; g.fillStyle = `hsl(${hue},40%,35%)`;
  g.fillText(`NET WT ${SPEC.TARGET} g`, 256, 262);
  g.fillStyle = 'rgba(255,255,255,.85)'; g.font = `700 30px ${fontFamily()}`; g.textAlign = 'left';
  g.fillText('AutoWeight', 48, 30);
  const tx = new THREE.CanvasTexture(c);
  tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = MAX_ANISO; tx.flipY = false;
  const mat = new THREE.MeshPhysicalMaterial({ map: tx, roughness: 0.34, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.14, bumpMap: crinkle, bumpScale: 2 });
  labelMats.set(key, mat);
  return mat;
}
const sealMat = new THREE.MeshPhysicalMaterial({ color: 0xe3e7ec, roughness: 0.3, metalness: 0.6, clearcoat: 0.8, bumpMap: crinkle, bumpScale: 1.2 });
const foilMat = new THREE.MeshPhysicalMaterial({ color: 0xd9dee6, roughness: 0.24, metalness: 0.85, clearcoat: 0.6, bumpMap: crinkle, bumpScale: 2 });

// ไฟล์ .glb (ถ้ามี) — แทนถุงแบบจำลอง
let glbPouch = null;
async function tryLoadPouchGlb() {
  try {
    const head = await fetch('assets/models/pouch.glb', { method: 'HEAD', cache: 'no-store' });
    if (!head.ok) return;
    const gltf = await new GLTFLoader().loadAsync('assets/models/pouch.glb');
    const root = gltf.scene;
    const bb = new THREE.Box3().setFromObject(root), size = bb.getSize(new THREE.Vector3());
    // วางให้ด้านที่ยาวที่สุดตามแนวสายพาน (x) และด้านที่บางที่สุดเป็นความหนา (y)
    const dims = [['x', size.x], ['y', size.y], ['z', size.z]].sort((a, b) => b[1] - a[1]);
    const holder = new THREE.Group(); holder.add(root);
    if (dims[2][0] === 'z') root.rotation.x = Math.PI / 2; else if (dims[2][0] === 'x') root.rotation.z = Math.PI / 2;
    root.updateMatrixWorld(true);
    let bb2 = new THREE.Box3().setFromObject(holder), s2 = bb2.getSize(new THREE.Vector3());
    if (s2.z > s2.x) { root.rotation.y += Math.PI / 2; root.updateMatrixWorld(true); bb2 = new THREE.Box3().setFromObject(holder); s2 = bb2.getSize(new THREE.Vector3()); }
    const k = POUCH.L / s2.x;
    holder.scale.setScalar(k);
    holder.updateMatrixWorld(true);
    bb2 = new THREE.Box3().setFromObject(holder);
    const c = bb2.getCenter(new THREE.Vector3());
    root.position.sub(new THREE.Vector3(c.x / k, bb2.min.y / k, c.z / k));
    holder.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    glbPouch = holder;
    $('l3PouchCredit').textContent = 'ถุง เครื่องชั่ง และสายพาน: โมเดลที่ปั้นใน Blender สำหรับหน้านี้';
  } catch (err) {
    console.error('โหลด pouch.glb ไม่ได้ — ใช้ถุงแบบจำลองแทน:', err);
  }
}

const glowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 8, 64, 64, 62);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.55, 'rgba(255,255,255,.55)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
})();
const glowGeo = new THREE.PlaneGeometry(0.34, 0.25);

const pouches = [];
const pouchLayer = new THREE.Group(); scene.add(pouchLayer);

/** สร้างถุง 1 ใบจากแถวข้อมูล rec = {id, value, zone} */
function makePouch(rec) {
  const g = new THREE.Group();
  let mats = [];
  if (glbPouch) {
    const m = glbPouch.clone(true);
    m.traverse((o) => {
      if (!o.isMesh) return;
      const nm = o.material && o.material.name;
      if (nm === 'PouchLabel') o.material = labelMaterial(machine.program || '').clone();        // หน้าถุง = ฉลาก
      else if (nm === 'PouchBack') o.material = foilMat.clone();                                  // หลังถุง = ฟอยล์
      else if (nm === 'PouchSeal') o.material = sealMat.clone();                                  // ขอบซีล
      else o.material = Array.isArray(o.material) ? o.material.map((x) => x.clone()) : o.material.clone();
      o.castShadow = true; o.receiveShadow = true;
      mats.push(...(Array.isArray(o.material) ? o.material : [o.material]));
    });
    g.add(m);
  } else {
    if (!pouchGeo) pouchGeo = pouchGeometry();
    const foil = foilMat.clone(), label = labelMaterial(machine.program || '').clone();
    const mesh = new THREE.Mesh(pouchGeo, [foil, foil, label, foil, foil, foil]);
    mesh.position.y = POUCH.T * 0.2;
    mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
    mats = [foil, label];
  }
  const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, depthWrite: false, opacity: 0, color: ZC.NONE }));
  glow.rotation.x = -Math.PI / 2; glow.position.y = 0.003;
  g.add(glow);
  pouchLayer.add(g);
  const p = { rec, g, mats, glow, x: X_SPAWN, state: 'in', tag: null, t0: 0, from: null, to: null };
  g.position.set(p.x, BELT_Y, 0);
  pouches.push(p);
  return p;
}
function removePouch(p) {
  pouchLayer.remove(p.g);
  if (p.tag) { p.tag.element.remove(); p.tag.removeFromParent(); }
  p.glow.material.dispose();
  for (const m of new Set(p.mats)) m.dispose();
  const i = pouches.indexOf(p); if (i >= 0) pouches.splice(i, 1);
}
/** ระบายสีถุงตามโซนหลังชั่ง + ป้ายน้ำหนักลอยเหนือถุง */
function tintPouch(p) {
  const col = new THREE.Color(ZC[p.rec.zone]);
  const tint = col.clone().lerp(new THREE.Color(0xffffff), 0.08);
  for (const m of new Set(p.mats)) {                     // ทั้งใบเปลี่ยนเป็นสีโซน (ลายฉลากยังเห็น)
    if (m.color) m.color.copy(tint);
    if (m.emissive) { m.emissive.copy(col); m.emissiveIntensity = 0.08; }
  }
  p.glow.material.color.copy(col); p.glow.material.opacity = 0.85;
  const el = document.createElement('div');
  el.className = 'l3-tag';
  el.style.background = ZC[p.rec.zone];
  el.innerHTML = `${fmt1(p.rec.value)} g<small>${statusWord(p.rec)}</small>`;
  const tag = new CSS2DObject(el); tag.position.set(0, 0.1, 0);
  p.g.add(tag); p.tag = tag;
}
function statusWord(rec) {
  if (rec.zone === 'OUT') return rec.value > SPEC.USL ? 'เกิน' : 'ขาด';
  return 'ผ่าน';
}

// ================= สถานะ / ข้อมูลที่ได้มา =================
const machine = { state: { cls: 'warn', text: 'กำลังเชื่อมต่อ…' }, program: '', speed: null, running: false, opc: false, name: '' };
let lastId = 0, serverStatus = null;
const queue = [];          // แถวที่ได้มาแต่ยังไม่ได้ปล่อยถุงลงสายพาน
const tsHist = [];         // เวลาของชิ้นล่าสุด (ไว้ประมาณอัตราการผลิต)
let lastArrival = 0;       // performance.now() ตอนที่ได้แถวใหม่ล่าสุด
const statWin = [];        // โซนของชิ้นล่าสุด (สูงสุด STAT_N)
const recent = [];         // ชิ้นที่เพิ่งชั่ง (สูงสุด RECENT_N)
let lastWeighed = null;

function toRec(r) {
  const value = Number(r.weight);
  return { id: Number(r.id), value, zone: zoneOf(value), ts: new Date(r.time_stamp).getTime() };
}
function pushStat(rec) {
  statWin.push({ zone: rec.zone, over: rec.value > SPEC.USL });
  if (statWin.length > STAT_N) statWin.shift();
}

async function loadScales() {
  const picker = $('scalePicker');
  try {
    const data = await api('/api/scales');
    const scales = data.scales || [];
    if (!scales.length) { picker.innerHTML = '<option value="">ไม่มีเครื่องชั่ง</option>'; return; }
    if (SCALE_ID == null) SCALE_ID = scales[0].scale_id;
    const label = (s) => `${s.line || s.name || s.ip}${s.name && s.line && s.name !== s.line ? ' · ' + s.name : ''}${s.device_type === 'opcua' ? ' (CW)' : ''}`;
    picker.innerHTML = scales.filter((s) => s.enabled !== false || s.scale_id === SCALE_ID)
      .map((s) => `<option value="${s.scale_id}"${s.scale_id === SCALE_ID ? ' selected' : ''}>${label(s)}</option>`).join('');
    const cur = scales.find((s) => s.scale_id === SCALE_ID); machine.name = cur ? (cur.line || cur.name || '') : '';
    drawLineSign();
    picker.addEventListener('change', () => { const u = new URL(location.href); u.searchParams.set('scale', picker.value); location.href = u.toString(); });
  } catch (err) {
    console.error('loadScales:', err);
    picker.innerHTML = '<option value="">โหลดรายชื่อเครื่องไม่ได้</option>';
  }
}
async function loadZone() {
  try {
    const s = (await api('/api/settings')).settings || {};
    const n = (v, d) => { const x = parseFloat(v); return Number.isFinite(x) ? x : d; };
    ZONE = { yellowPct: n(s['zone.yellowPct'], 60), redPct: n(s['zone.redPct'], 85) };
    if (ZONE.redPct <= ZONE.yellowPct) ZONE.redPct = Math.min(99, ZONE.yellowPct + 1);
  } catch (err) { console.error('loadZone:', err); }
}
/** สเปก: เอกสารที่กำลังรัน (ถ้าไม่ได้เลือกใช้สเปกเครื่องไว้ในหน้า Dashboard) → โปรแกรมบนเครื่อง → ค่าเดิม */
async function loadSpec() {
  const sc = currentScale();
  const L = sc && sc.device_type === 'opcua' && sc.cw && sc.cw.limits;
  const mach = L && L.target != null && L.lo != null && L.hi != null ? { TARGET: +L.target, LSL: +L.lo, USL: +L.hi } : null;
  let doc = null;
  try {
    const s = ((await api(`/api/sessions?scaleId=${SCALE_ID}&status=running&pageSize=1`)).rows || [])[0];
    if (s && s.nw_target != null) doc = { TARGET: +s.nw_target, LSL: +(s.nw_lcl ?? s.nw_target), USL: +((s.nw_max != null && +s.nw_max > +s.nw_ucl ? s.nw_max : s.nw_ucl) ?? s.nw_target) };
  } catch (err) { console.error('loadSpec:', err); }
  let pref = 'doc'; try { pref = localStorage.getItem(`spec_src_${SCALE_ID}`) === 'machine' ? 'machine' : 'doc'; } catch (e) { /* ignore */ }
  const half = mach ? Math.max(0.5, (mach.USL - mach.LSL) / 2) : 0;
  const mismatch = doc && mach && (Math.abs(doc.TARGET - mach.TARGET) > half || doc.USL < mach.LSL || doc.LSL > mach.USL);
  const use = doc && !(mismatch && pref === 'machine') ? doc : mach;
  if (use) Object.assign(SPEC, use);
  $('l3Spec').textContent = `Target ${SPEC.TARGET} g · ผ่าน ${SPEC.LSL}–${SPEC.USL} g`;
}
function currentScale() {
  if (!serverStatus || !Array.isArray(serverStatus.scales)) return null;
  return serverStatus.scales.find((s) => s.scale_id === SCALE_ID) || serverStatus.scales[0] || null;
}
let statusTick = 0;
async function refreshStatus() {
  try {
    serverStatus = await api('/api/status');
    const sc = currentScale();
    machine.opc = !!(sc && sc.device_type === 'opcua');
    if (!sc) machine.state = { cls: 'warn', text: 'ยังไม่มีเครื่องชั่งในระบบ' };
    else if (sc.enabled === false) machine.state = { cls: 'idle', text: 'ปิดใช้งาน' };
    else if (machine.opc) {
      const c = sc.cw || {}, cs = sc.connection_status;
      machine.running = cs === 'connected' && c.run_state === 'running';
      machine.state = cs !== 'connected' ? { cls: cs === 'error' || cs === 'stopped' ? 'down' : 'warn', text: { connecting: 'กำลังเชื่อมต่อ', reconnecting: 'กำลังเชื่อมต่อใหม่', error: 'เชื่อมต่อไม่ได้', stopped: 'หยุดอยู่' }[cs] || cs }
        : machine.running ? { cls: 'ok', text: 'กำลังผลิต' } : { cls: 'idle', text: 'ว่าง / หยุดเดิน' };
      machine.program = c.program_no != null || c.program_name ? `No.${c.program_no ?? '-'} ${c.program_name || ''}`.trim() : '';
      const sp = c.pass_speed ?? c.infeed_speed;
      machine.speed = sp != null ? { v: sp, set: c.speed_setting } : null;
    } else {
      const ok = sc.connection_status === 'connected' || sc.connection_status === 'simulating';
      machine.state = { cls: ok ? 'ok' : 'down', text: ok ? 'รับค่าอยู่' : String(sc.connection_status) };
      machine.program = ''; machine.speed = null;
    }
    if (statusTick++ % 3 === 0) await loadSpec();
  } catch (err) {
    console.error('refreshStatus:', err);
    serverStatus = null;
    machine.state = { cls: 'down', text: 'ต่อ backend ไม่ได้' };
  }
  paintHud();
}
let pollBusy = false;
async function poll() {
  if (pollBusy || SCALE_ID == null) return;
  pollBusy = true;
  try {
    const rows = (await api(`/api/weights?sinceId=${lastId}&limit=500${scaleQS()}`)).rows || [];
    for (const r of rows) {
      const rec = toRec(r);
      if (!Number.isFinite(rec.value) || !(rec.id > lastId)) continue;
      lastId = rec.id;
      queue.push(rec);
      tsHist.push(Number.isFinite(rec.ts) ? rec.ts : Date.now());
      if (tsHist.length > 24) tsHist.shift();
      lastArrival = performance.now();
    }
    // ค้างมากเกินไป (เช่น สลับแท็บไปนาน) — ชิ้นเก่านับเข้าสถิติเลยโดยไม่วาด
    while (queue.length > 30) { const r = queue.shift(); pushStat(r); pushRecent(r); }
  } catch (err) {
    console.error('poll:', err);
    machine.state = { cls: 'down', text: 'ต่อ backend ไม่ได้' };
    paintHud();
  } finally { pollBusy = false; }
}
/** โหลดชิ้นล่าสุดตอนเปิดหน้า: สถิติ 200 ชิ้น + วางถุงที่ชั่งแล้วบนสายพานออก ให้ฉากไม่ว่างตั้งแต่แรก */
async function loadInitial() {
  try {
    const rows = ((await api(`/api/weights/history?limit=${STAT_N}${scaleQS()}`)).rows || []).map(toRec).filter((r) => Number.isFinite(r.value));
    rows.sort((a, b) => a.id - b.id);
    for (const r of rows) { pushStat(r); lastId = Math.max(lastId, r.id); tsHist.push(r.ts); if (tsHist.length > 24) tsHist.shift(); }
    for (const r of rows.slice(-RECENT_N)) pushRecent(r, true);
    lastWeighed = rows[rows.length - 1] || null;
    const recentAge = rows.length ? Date.now() - rows[rows.length - 1].ts : Infinity;
    if (recentAge < 120000) lastArrival = performance.now() - recentAge;
    const lastK = rows.slice(-12).reverse();
    lastK.forEach((r, k) => {
      const x = X_WEIGH + 0.25 + k * GAP;
      if (x > X_END - 0.05) return;
      const p = makePouch(r); p.x = x; p.g.position.x = x; p.state = 'weighed'; tintPouch(p);
      if (r.zone === 'OUT' && x > X_REJECT) dropInBin(p, true);
    });
    limitTags();
  } catch (err) { console.error('loadInitial:', err); }
  paintStats(); paintRecent(); drawScreen();
}

// ================= HUD =================
function paintHud() {
  const s = machine.state;
  $('l3StateDot').className = `l3-dot ${s.cls}`;
  $('l3State').textContent = s.text;
  $('l3ProgPill').hidden = !machine.program; $('l3Prog').textContent = machine.program;
  $('l3SpeedPill').hidden = !machine.speed;
  if (machine.speed) $('l3Speed').textContent = `${machine.speed.v} ชิ้น/นาที${machine.speed.set != null ? ` (ตั้งไว้ ${machine.speed.set})` : ''}`;
}
function pushRecent(rec, silent) {
  recent.push(rec); if (recent.length > RECENT_N) recent.shift();
  if (!silent) paintRecent();
}
function paintRecent() {
  $('l3Recent').innerHTML = recent.map((r) => `<i style="background:${ZC[r.zone]}" title="${fmt1(r.value)} g">${fmt1(r.value)}</i>`).join('');
  const r = lastWeighed;
  $('l3Last').textContent = r ? fmt1(r.value) : '–';
  const b = $('l3LastBadge');
  if (r) {
    b.hidden = false; b.style.background = ZC[r.zone];
    b.textContent = r.zone === 'OUT' ? (r.value > SPEC.USL ? 'เกิน — คัดออก' : 'ขาด — คัดออก') : r.zone === 'RED' ? 'ผ่าน · ใกล้ขอบ' : r.zone === 'YELLOW' ? 'ผ่าน · เริ่มห่าง' : 'ผ่าน';
  } else b.hidden = true;
}
function paintStats() {
  const n = statWin.length, rej = statWin.filter((s) => s.zone === 'OUT'), over = rej.filter((s) => s.over).length;
  const pct = (k) => (n ? `${(k / n * 100).toFixed(1)}%` : '');
  $('l3StatTitle').textContent = `${fmtN(n)} ชิ้นล่าสุด`;
  $('l3Pass').textContent = n ? fmtN(n - rej.length) : '–'; $('l3PassPct').textContent = pct(n - rej.length);
  $('l3Rej').textContent = n ? fmtN(rej.length) : '–'; $('l3RejPct').textContent = pct(rej.length);
  $('l3Over').textContent = n ? fmtN(over) : '–'; $('l3Under').textContent = n ? fmtN(rej.length - over) : '–';
}

/** จอบนเครื่อง: น้ำหนักชิ้นล่าสุด + ผล + สเปก */
function drawScreen() {
  const g = scrCanvas.getContext('2d'), W = 1024, H = 688, r = lastWeighed, f = fontFamily();
  g.fillStyle = '#0b1220'; g.fillRect(0, 0, W, H);
  const col = r ? ZC[r.zone] : '#475569';
  g.fillStyle = '#111c2e'; g.fillRect(0, 0, W, 92);
  g.fillStyle = col; g.fillRect(0, 88, W, 8);
  g.fillStyle = '#e2e8f0'; g.font = `700 40px ${f}`; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText('AutoWeight CW', 32, 46);
  g.textAlign = 'right'; g.fillStyle = '#94a3b8'; g.font = `600 34px ${f}`;
  g.fillText(machine.name || '', W - 32, 46);
  g.textAlign = 'right'; g.fillStyle = '#f8fafc'; g.font = `700 230px ${f}`;
  g.fillText(r ? fmt1(r.value) : '--.-', W - 150, 268);
  g.fillStyle = '#94a3b8'; g.font = `700 80px ${f}`; g.textAlign = 'left';
  g.fillText('g', W - 130, 290);
  const word = !r ? T_('รอชิ้นงาน') : r.zone === 'OUT' ? T_(r.value > SPEC.USL ? 'เกิน → คัดออก' : 'ขาด → คัดออก') : T_(r.zone === 'GREEN' ? 'ผ่าน' : 'ผ่าน · ใกล้ขอบ');
  g.fillStyle = col; g.beginPath(); g.roundRect(32, 440, W - 64, 104, 22); g.fill();
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.font = `700 60px ${f}`; g.fillText(word, W / 2, 494);
  g.fillStyle = '#cbd5e1'; g.font = `600 36px ${f}`;
  g.fillText(`Target ${SPEC.TARGET} g   ·   LSL ${SPEC.LSL}   ·   USL ${SPEC.USL}`, W / 2, 606);
  g.fillStyle = '#64748b'; g.font = `500 30px ${f}`;
  g.fillText(machine.program || '', W / 2, 652);
  scrTex.needsUpdate = true;
}
function setLamps() {
  const r = lastWeighed, live = performance.now() - lastArrival < 8000 || machine.running;
  const on = !live ? null : !r ? 'green' : r.zone === 'OUT' ? 'red' : r.zone === 'GREEN' ? 'green' : 'amber';
  for (const k of ['red', 'amber', 'green']) {
    const m = lamps[k], lit = k === on;               // ดวงที่ดับให้สีหม่น จะได้เห็นชัดว่าดวงไหนติด
    m.color.copy(m.userData.base).multiplyScalar(lit ? 1 : 0.22);
    m.emissiveIntensity = lit ? 14 : 0;   // สว่างเกินขาว = เรืองแสง (bloom)
  }
}

// ================= การเคลื่อนที่ =================
let beltV = 0;
function targetSpeed() {
  const recentData = performance.now() - lastArrival < 6000;
  if (!recentData && !machine.running && !queue.length) return 0;
  let rate = 0; // ชิ้น/วินาที
  if (tsHist.length >= 3) {
    const span = (tsHist[tsHist.length - 1] - tsHist[0]) / 1000;
    if (span > 0) rate = (tsHist.length - 1) / span;
  }
  if (!(rate > 0) && machine.speed && Number(machine.speed.v) > 0) rate = Number(machine.speed.v) / 60;
  let v = rate > 0 ? THREE.MathUtils.clamp(rate * GAP, 0.45, 2.0) : 0.6;
  if (queue.length > 4) v *= Math.min(1.6, 1 + (queue.length - 4) * 0.08); // เร่งตามให้ทันข้อมูล
  return v;
}
function weigh(p) {
  p.state = 'weighed';
  lastWeighed = p.rec;
  tintPouch(p);
  pushStat(p.rec); pushRecent(p.rec); paintStats(); drawScreen(); setLamps();
  limitTags();
}
/** ป้ายน้ำหนักแสดงเฉพาะ 4 ใบล่าสุด + ใบที่หลุดสเปก (กันป้ายซ้อนกันเต็มจอ) */
function limitTags() {
  const tagged = pouches.filter((q) => q.tag && q.state !== 'bin').sort((a, b) => b.rec.id - a.rec.id);
  const keep = stage.clientWidth < 700 ? 2 : 4;          // จอเล็กเหลือ 2 ป้าย
  tagged.forEach((q, i) => { q.tag.visible = i < keep || q.rec.zone === 'OUT'; });
}
function startPush(p) {
  p.state = 'push'; p.t0 = clock.elapsedTime; pushT = clock.elapsedTime;
}
/** ส่งถุงลงถัง (ถ้า instant = วางทันทีตอนเปิดหน้า) */
const binned = [], crated = [];
function dropInBin(p, instant) {
  const i = binned.length;
  const to = new THREE.Vector3(BIN.x + (Math.random() - 0.5) * 0.24, BIN.floor + 0.012 * Math.min(i, 8), BIN.z + (Math.random() - 0.5) * 0.18);
  p.state = instant ? 'bin' : 'fall';
  p.t0 = clock.elapsedTime; p.from = p.g.position.clone(); p.to = to;
  p.rot = (Math.random() - 0.5) * 1.4;
  if (instant) { p.g.position.copy(to); p.g.rotation.y = p.rot; p.binAt = clock.elapsedTime - 10; }
  binned.push(p);
  while (binned.length > 9) removePouch(binned.shift());
}

const clock = new THREE.Clock();
function tick() {
  const dt = Math.min(0.25, clock.getDelta()), now = clock.elapsedTime;   // เครื่องช้า (fps ต่ำ) ก็ยังเดินทันเวลาจริง
  beltV += (targetSpeed() - beltV) * Math.min(1, dt * 1.8);
  const dx = beltV * dt;
  for (const tx of beltTextures) tx.offset.x -= dx / RIB;

  // ปล่อยถุงใหม่ที่หัวสายพานเมื่อมีที่ว่างพอ
  const lastOnBelt = pouches.filter((p) => p.state === 'in').reduce((m, p) => Math.min(m, p.x), Infinity);
  if (queue.length && beltV > 0.05 && (lastOnBelt === Infinity || lastOnBelt - X_SPAWN >= GAP * 0.9)) makePouch(queue.shift());

  for (const p of pouches.slice()) {
    if (p.state === 'in' || p.state === 'weighed') {
      p.x += dx; p.g.position.x = p.x;
      if (p.state === 'in' && p.x >= X_WEIGH) weigh(p);
      else if (p.state === 'weighed' && p.rec.zone === 'OUT' && p.x >= X_REJECT && p.x < X_REJECT + 0.3) startPush(p);
      else if (p.x >= X_END) { p.state = 'drop'; p.t0 = now; }
    } else if (p.state === 'push') {
      const k = Math.min(1, (now - p.t0) / 0.2);
      p.g.position.z = THREE.MathUtils.lerp(0, PUSH_OUT + 0.16, k * k);
      if (k >= 1) dropInBin(p, false);
    } else if (p.state === 'fall') {
      const k = Math.min(1, (now - p.t0) / 0.5);
      p.g.position.lerpVectors(p.from, p.to, k);
      p.g.position.y = THREE.MathUtils.lerp(p.from.y, p.to.y, k * k) + Math.sin(k * Math.PI) * 0.06;
      p.g.rotation.y = p.rot * k; p.g.rotation.x = Math.sin(k * Math.PI) * 0.5;
      if (k >= 1) { p.state = 'bin'; p.binAt = now; p.g.rotation.x = 0; }
    } else if (p.state === 'bin') {
      if (p.tag && now - p.binAt > 3) { p.tag.element.remove(); p.tag.removeFromParent(); p.tag = null; }
    } else if (p.state === 'drop') {
      if (!p.to) { p.from = p.g.position.clone(); p.to = new THREE.Vector3(CRATE.x + (Math.random() - 0.5) * 0.22, CRATE.y + 0.02 + 0.014 * Math.min(crated.length, 6), (Math.random() - 0.5) * 0.18); p.rot = (Math.random() - 0.5) * 1.2; }
      const k = Math.min(1, (now - p.t0) / 0.45);
      p.g.position.x = THREE.MathUtils.lerp(p.from.x, p.to.x, k);
      p.g.position.z = THREE.MathUtils.lerp(p.from.z, p.to.z, k);
      p.g.position.y = THREE.MathUtils.lerp(p.from.y, p.to.y, k * k);
      p.g.rotation.z = -Math.sin(k * Math.PI) * 0.6; p.g.rotation.y = p.rot * k;
      if (k >= 1) {
        p.state = 'crate'; p.g.rotation.z = 0;
        if (p.tag) { p.tag.element.remove(); p.tag.removeFromParent(); p.tag = null; }
        crated.push(p); while (crated.length > 8) removePouch(crated.shift());
      }
    }
  }
  // แขนผลัก: ยื่นออก 0.2 วิ แล้วหดกลับ 0.35 วิ
  if (pushT >= 0) {
    const e = now - pushT;
    if (e < 0.2) placePusher(THREE.MathUtils.lerp(PUSH_REST, PUSH_OUT, e / 0.2));
    else if (e < 0.55) placePusher(THREE.MathUtils.lerp(PUSH_OUT, PUSH_REST, (e - 0.2) / 0.35));
    else { placePusher(PUSH_REST); pushT = -1; }
  }
  beamMat.opacity = 0.35 + 0.25 * Math.abs(Math.sin(now * 3));
  if (camAnim) stepCamera(now);
  controls.update();
  if (composer && qLevel >= 2) composer.render(); else renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  trackFps();
  requestAnimationFrame(tick);
}

// ================= กล้อง =================
const VIEWS = {
  overview: { pos: [-1.6, 2.6, 5.2], tgt: [0.35, 0.7, 0.1] },
  scale: { pos: [-1.2, 1.55, 1.75], tgt: [-0.1, 0.98, -0.05] },
  reject: { pos: [3.3, 1.75, 2.3], tgt: [2.3, 0.62, 0.3] },
  top: { pos: [0.3, 7.2, 1.2], tgt: [0.3, 0.6, 0.1] },
};
let camAnim = null;
function viewPose(name) {
  const v = VIEWS[name], tgt = new THREE.Vector3(...v.tgt), pos = new THREE.Vector3(...v.pos);
  const aspect = camera.aspect || 1.6, need = name === 'top' || name === 'overview' ? 1.75 : 1.2;
  if (aspect < need) pos.sub(tgt).multiplyScalar(Math.min(2.6, need / aspect)).add(tgt);  // จอแคบ: ถอยกล้องให้เห็นทั้งไลน์
  return { pos, tgt };
}
function goView(name, instant) {
  const { pos, tgt } = viewPose(name);
  if (instant) { camera.position.copy(pos); controls.target.copy(tgt); controls.update(); camAnim = null; return; }
  camAnim = { t0: clock.elapsedTime, p0: camera.position.clone(), t0v: controls.target.clone(), pos, tgt };
}
function stepCamera(now) {
  const k = Math.min(1, (now - camAnim.t0) / 0.9), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
  camera.position.lerpVectors(camAnim.p0, camAnim.pos, e);
  controls.target.lerpVectors(camAnim.t0v, camAnim.tgt, e);
  if (k >= 1) camAnim = null;
}
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
  goView(b.dataset.view);
}));
controls.addEventListener('start', () => { camAnim = null; });

// ================= คุณภาพภาพ (ปรับเองตาม fps — PC หน้างานบางเครื่องไม่มีการ์ดจอ) =================
// 3 = สูง (เงาตามซอก GTAO + แสงเรือง + อะคริลิกใส + ความละเอียดสูงสุด 2x)
// 2 = กลาง (แสงเรือง + อะคริลิกใส, ความละเอียด ≤ 1.5x) · 1 = ต่ำ (เงาอย่างเดียว) · 0 = ต่ำสุด (ไม่มีเงา, ความละเอียด 0.75x)
const Q_NAMES = ['ต่ำสุด', 'ต่ำ', 'กลาง', 'สูง'];
let qMode = (() => {
  const u = new URLSearchParams(location.search).get('q');
  if (u != null && /^(auto|[0-3])$/.test(u)) return u;
  try { const v = localStorage.getItem('l3-quality'); return /^(auto|[0-3])$/.test(v || '') ? v : 'auto'; } catch (e) { return 'auto'; }
})();
let qLevel = qMode === 'auto' ? 2 : Number(qMode);
let composer = null, bloomPass = null, gtaoPass = null, qLocked = false;
function buildComposer() {
  const w = Math.max(2, stage.clientWidth), h = Math.max(2, stage.clientHeight);
  composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 }));
  composer.addPass(new RenderPass(scene, camera));
  gtaoPass = new GTAOPass(scene, camera, w, h);
  gtaoPass.updateGtaoMaterial({ radius: 0.3, distanceExponent: 1.4, thickness: 1, scale: 1 });
  gtaoPass.blendIntensity = 0.85;
  composer.addPass(gtaoPass);
  bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.4, 0.45, 3);   // threshold สูง = เรืองเฉพาะหลอดไฟ/ไฟสัญญาณ ไม่ใช่เงาสะท้อนบนสแตนเลส
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
}
function applyQuality(level) {
  const shadowsChanged = (level >= 1) !== renderer.shadowMap.enabled;
  qLevel = level;
  renderer.shadowMap.enabled = level >= 1;
  hoodPanel.material = level >= 2 ? M.acrylicHQ : M.acrylicLQ;
  if (gtaoPass) gtaoPass.enabled = level >= 3;
  if (bloomPass) bloomPass.enabled = level >= 2;
  floorMirror.visible = level >= 3;                                   // พื้นอีพ็อกซีสะท้อนเครื่องจักร (เรนเดอร์ฉากซ้ำอีกรอบ)
  zoneMat.transparent = level >= 3; zoneMat.opacity = level >= 3 ? 0.86 : 1; zoneMat.needsUpdate = true;
  if (shadowsChanged) scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((m) => { m.needsUpdate = true; }); });
  resize();
  $('l3QNow').textContent = qMode === 'auto' ? `ตอนนี้: ${Q_NAMES[level]}` : '';
}
let fpsFrames = 0, fpsT0 = performance.now(), fastWins = 0;
function trackFps() {
  fpsFrames++;
  const now = performance.now();
  if (now - fpsT0 < 2000) return;
  const fps = fpsFrames * 1000 / (now - fpsT0);
  fpsFrames = 0; fpsT0 = now;
  $('l3Fps').textContent = `${fps.toFixed(0)} fps`;
  if (qMode !== 'auto' || document.hidden) return;
  if (fps < 24 && qLevel > 0) { applyQuality(qLevel - 1); qLocked = true; fastWins = 0; }     // ช้า → ลดทีละขั้น แล้วไม่ขยับขึ้นอีก
  else if (fps > 55 && qLevel < 3 && !qLocked) { if (++fastWins >= 3) { applyQuality(qLevel + 1); qLocked = true; } }
}
$('l3Quality').value = qMode;
$('l3Quality').addEventListener('change', (e) => {
  qMode = e.target.value; qLocked = false; fastWins = 0;
  try { localStorage.setItem('l3-quality', qMode); } catch (err) { /* จำได้เฉพาะรอบนี้ */ }
  applyQuality(qMode === 'auto' ? 2 : Number(qMode));
});

// ================= ขนาดจอ / ธีม =================
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  renderer.setPixelRatio([0.75, 1, Math.min(dpr, 1.5), Math.min(dpr, 2)][qLevel]);
  renderer.setSize(w, h, false);
  if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
  labelRenderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);
/** โหมดสว่าง = กะกลางวัน, โหมดมืด = กะกลางคืน (ไฟโกดังหรี่ เหลือไฟนีออนเหนือไลน์) */
function applyTheme() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  scene.background = hdrBg || new THREE.Color(dark ? 0x0c1320 : 0xd9dde2);
  scene.backgroundBlurriness = 0.06;
  scene.backgroundIntensity = dark ? 0.22 : 0.95;
  scene.environmentIntensity = dark ? 0.35 : 0.95;
  scene.fog = null;
  renderer.toneMappingExposure = dark ? 0.9 : 1.0;
  sun.intensity = dark ? 0.7 : 1.7;
  hemi.intensity = dark ? 0.12 : 0.3;
  for (const l of tubeLights) l.intensity = dark ? 7 : 5;
  windowMat.color.setRGB(...(dark ? [0.05, 0.07, 0.13] : [1.87, 2.05, 2.2]));
}
window.addEventListener('themechange', applyTheme);

// ================= Sketchfab (กดโหลดเอง — ไม่โหลดตอนเปิดหน้า เพราะหนักและต้องใช้อินเทอร์เน็ต) =================
$('l3SfLoad').addEventListener('click', () => {
  const f = document.createElement('iframe');
  f.title = 'SM_CheckWeigher';
  f.allow = 'autoplay; fullscreen; xr-spatial-tracking';
  f.setAttribute('allowfullscreen', '');
  f.src = 'https://sketchfab.com/models/08d39b5ac3e5488895ecb8307bdbe56b/embed?autostart=1&ui_hint=0';
  $('l3SfFrame').replaceChildren(f);
});

// ================= เริ่ม =================
async function start() {
  buildComposer(); applyQuality(qLevel);
  applyTheme(); resize(); goView('overview', true);
  loadEnvironment();
  drawBinLabel(); drawScreen(); drawLineSign(); paintHud();
  requestAnimationFrame(tick);
  loadLineModel();
  await Promise.all([loadScales(), loadZone(), tryLoadPouchGlb()]);
  await refreshStatus();
  await loadInitial();
  setLamps();
  setInterval(poll, POLL_MS);
  setInterval(() => { refreshStatus(); setLamps(); }, STATUS_MS);
  // ฟอนต์/พจนานุกรมโหลดเสร็จทีหลัง — วาดข้อความบนจอและป้ายถังใหม่
  window.addEventListener('load', () => { drawScreen(); drawBinLabel(); drawLineSign(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { drawScreen(); drawBinLabel(); drawLineSign(); });
}
start();
// ให้สคริปต์ทดสอบเรียกดูสถานะได้
window.__l3 = { pouches, queue, machine, SPEC, camera, controls, get beltV() { return beltV; }, get quality() { return qLevel; }, goView };
