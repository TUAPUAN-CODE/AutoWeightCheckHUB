"""ถุง pouch (อาหารเปียก) วางนอน — ปั้นใน Blender แล้ว export GLB
Blender: X = ความยาว (แนวสายพาน), Y = ความกว้าง, Z = ความหนา → glTF แปลงเป็น Y-up ให้เอง
รูปทรง: ตรงกลางพองโค้ง (ด้านบนค่อนข้างแบน), ด้านล่างแบนติดสายพาน, แถบซีลแบน 4 ด้าน (ด้านบนถุงกว้างกว่า),
รอยย่นตั้งฉากกับขอบซีล + ที่มุม แบบถุงจริงที่ถูกบีบตอนซีล
material: PouchLabel (หน้า), PouchBack (หลัง), PouchSeal (ขอบซีล) — หน้าเว็บใส่ลายฉลาก/สีโซนเอง"""
import bpy, bmesh, sys, math, random
OUT = sys.argv[sys.argv.index('--') + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
random.seed(7)
L, W, T = 0.20, 0.135, 0.030
SX0, SX1, SY = 0.008, 0.014, 0.008            # ความกว้างซีล: ก้น / ปากถุง (ด้าน +x) / ข้าง
NX, NY = 60, 40
IX0, IX1 = -L / 2 + SX0, L / 2 - SX1
IY0, IY1 = -W / 2 + SY, W / 2 - SY
cx, hx, cy, hy = (IX0 + IX1) / 2, (IX1 - IX0) / 2, (IY0 + IY1) / 2, (IY1 - IY0) / 2
waves = [(random.uniform(0, 6.283), random.uniform(0.009, 0.015)) for _ in range(4)]

def shape(x, y, side):
    """z ของจุด (x, y) บนด้าน side = +1 (หน้า) / -1 (หลัง)"""
    u, w = (x - cx) / hx, (y - cy) / hy
    inside = abs(u) < 1 and abs(w) < 1
    dx, dy = hx - abs(x - cx), hy - abs(y - cy)
    along = y if dx < dy else x
    wr = sum(math.sin(along * 6.283 / lam + p) for p, lam in waves) / len(waves)
    if not inside:                                   # แถบซีล: แบน มีรอยย่นจาง ๆ
        return side * 0.0006 + 0.0004 * wr
    prof = max(0.0, 1 - abs(u) ** 3.4) ** 0.5 * max(0.0, 1 - abs(w) ** 3.0) ** 0.55
    d = min(dx, dy)
    edge = math.exp(-d / 0.011)
    corner = math.exp(-((1 - abs(u)) ** 2 + (1 - abs(w)) ** 2) / 0.03) * math.sin(math.atan2(abs(w), abs(u)) * 10)
    wrinkle = 0.0018 * wr * edge + 0.0010 * corner
    return (T * 0.82 * prof + wrinkle) if side > 0 else (-T * 0.18 * prof + 0.35 * wrinkle)

me = bpy.data.meshes.new('Pouch'); bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap')
verts = {}
def vert(i, j, side):
    border = i in (0, NX) or j in (0, NY)
    key = ('b', i, j) if border else (side, i, j)
    if key not in verts:
        x, y = -L / 2 + L * i / NX, -W / 2 + W * j / NY
        verts[key] = bm.verts.new((x, y, 0.0 if border else shape(x, y, side)))
    return verts[key]
for side in (1, -1):
    for j in range(NY):
        for i in range(NX):
            ks = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            if side < 0: ks = ks[::-1]
            f = bm.faces.new([vert(a, b, side) for a, b in ks])
            mx, my = -L / 2 + L * (i + 0.5) / NX, -W / 2 + W * (j + 0.5) / NY
            f.material_index = 2 if not (IX0 < mx < IX1 and IY0 < my < IY1) else (0 if side > 0 else 1)
            f.smooth = True
            for loop, (a, b) in zip(f.loops, ks): loop[uv].uv = (a / NX, b / NY)
zmin = min(v.co.z for v in bm.verts)
for v in bm.verts: v.co.z -= zmin
bm.normal_update(); bm.to_mesh(me); bm.free()
ob = bpy.data.objects.new('Pouch', me); bpy.context.collection.objects.link(ob)
def mat(name, color, rough, metal=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    return m
for m in (mat('PouchLabel', (0.9, 0.92, 0.95), 0.32), mat('PouchBack', (0.8, 0.82, 0.86), 0.25, 0.8), mat('PouchSeal', (0.85, 0.87, 0.9), 0.3, 0.6)):
    me.materials.append(m)
zs = [v.co.z for v in me.vertices]
print('pouch thickness', round(max(zs) - min(zs), 4), 'verts', len(me.vertices), 'tris', 2 * len(me.polygons))
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_texcoords=True, export_normals=True)
