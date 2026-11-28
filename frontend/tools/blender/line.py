"""ไลน์ checkweigher ทั้งชุดใน Blender → assets/models/line.glb
ทุกชิ้นลบมุม (bevel) ให้รับแสงเหมือนของจริง, สายพานเป็นวงรอบลูกกลิ้ง (UV ตามความยาว — หน้าเว็บเลื่อนลายได้)
พิกัดในโค้ดนี้ใช้แบบ three.js (Y ขึ้น) แล้วแปลงเป็น Blender (Z ขึ้น) ด้วย B()
ชิ้นที่หน้าเว็บต้องขยับ/เปลี่ยนสี ตั้งชื่อไว้: belt_in/belt_weigh/belt_out, pusher_rod, pusher_paddle,
lamp_red/lamp_amber/lamp_green, hmi_screen, bin_label, hood_glass, beam — ที่เหลือรวมเป็นก้อนตามวัสดุ"""
import bpy, bmesh, sys, math, os, glob, mathutils
args = sys.argv[sys.argv.index('--') + 1:]
OUT, PROPS, WOOD = args[0], args[1], args[2]
bpy.ops.wm.read_factory_settings(use_empty=True)
SC = bpy.context.scene
def B(x, y, z): return (x, -z, y)

# ---------- วัสดุ (หน้าเว็บแทนที่ด้วยวัสดุของตัวเองตามชื่อ ยกเว้น Wood/ของจาก Poly Haven) ----------
def mat(name, color, rough=0.5, metal=0.0, alpha=1.0):
    m = bpy.data.materials.get(name)
    if m: return m
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    return m
M = dict(
    steel=mat('Steel', (0.78, 0.8, 0.83), 0.35, 1), steeld=mat('SteelDark', (0.62, 0.65, 0.7), 0.45, 1),
    chrome=mat('Chrome', (0.85, 0.87, 0.9), 0.15, 1), blue=mat('PaintBlue', (0.05, 0.2, 0.75), 0.35),
    motor=mat('PaintMotor', (0.32, 0.38, 0.45), 0.45), black=mat('BlackPlastic', (0.03, 0.035, 0.04), 0.45),
    rubber=mat('Rubber', (0.05, 0.05, 0.055), 0.85), acrylic=mat('Acrylic', (0.95, 0.97, 1), 0.05),
    red=mat('RedPlastic', (0.75, 0.08, 0.06), 0.45), belt=mat('BeltPU', (0.9, 0.92, 0.93), 0.55),
    screen=mat('Screen', (0.02, 0.03, 0.05), 0.3), lr=mat('LampRed', (0.9, 0.1, 0.08), 0.25),
    la=mat('LampAmber', (1, 0.6, 0.05), 0.25), lg=mat('LampGreen', (0.1, 0.8, 0.3), 0.25),
    yellow=mat('YellowPaint', (0.95, 0.7, 0.02), 0.45), estop=mat('EStopRed', (0.8, 0.04, 0.03), 0.3),
    green=mat('ButtonGreen', (0.05, 0.6, 0.2), 0.3), alu=mat('Aluminum', (0.8, 0.82, 0.85), 0.32, 1),
    uhmw=mat('WhitePlastic', (0.92, 0.93, 0.92), 0.4), pillar=mat('PillarPaint', (0.78, 0.79, 0.8), 0.7),
    beam=mat('Beam', (1, 0.1, 0.05), 0.5), label=mat('BinLabel', (1, 1, 1), 0.5),
)
# ไม้พาเลท: texture จาก Poly Haven (rough_wood, CC0)
def wood_mat():
    m = bpy.data.materials.new('Wood'); m.use_nodes = True; nt = m.node_tree; b = nt.nodes['Principled BSDF']
    def img(fn, non_color=False):
        n = nt.nodes.new('ShaderNodeTexImage'); n.image = bpy.data.images.load(os.path.join(WOOD, fn))
        if non_color: n.image.colorspace_settings.name = 'Non-Color'
        return n
    d = img('rough_wood_diff_1k.jpg'); nt.links.new(d.outputs['Color'], b.inputs['Base Color'])
    r = img('rough_wood_rough_1k.jpg', True); nt.links.new(r.outputs['Color'], b.inputs['Roughness'])
    n = img('rough_wood_nor_gl_1k.jpg', True); nm = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(n.outputs['Color'], nm.inputs['Color']); nt.links.new(nm.outputs['Normal'], b.inputs['Normal'])
    return m
M['wood'] = wood_mat()

KEEP = set()
def finish(o, m, bev=0.0, seg=2, keep=None):
    o.data.materials.clear(); o.data.materials.append(m)
    if bev:
        md = o.modifiers.new('bevel', 'BEVEL'); md.width = bev; md.segments = seg; md.limit_method = 'ANGLE'; md.angle_limit = math.radians(35)
        md.harden_normals = True
    for p in o.data.polygons: p.use_smooth = True
    if not bev:
        o.data.set_sharp_from_angle(angle=math.radians(35)) if hasattr(o.data, 'set_sharp_from_angle') else None
    if keep: o.name = keep; KEEP.add(keep)
    return o
def box(sx, sy, sz, x, y, z, m, bev=0.003, seg=2, keep=None, rot=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=B(x, y, z))
    o = bpy.context.active_object; o.scale = (sx, sz, sy)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if rot: o.rotation_euler = rot
    return finish(o, m, bev, seg, keep)
def cyl(r, h, x, y, z, m, axis='y', seg=32, bev=0.0012, keep=None, r2=None):
    if r2 is None: bpy.ops.mesh.primitive_cylinder_add(vertices=seg, radius=r, depth=h, location=B(x, y, z))
    else: bpy.ops.mesh.primitive_cone_add(vertices=seg, radius1=r, radius2=r2, depth=h, location=B(x, y, z))
    o = bpy.context.active_object
    if axis == 'x': o.rotation_euler = (0, math.pi / 2, 0)
    elif axis == 'z': o.rotation_euler = (math.pi / 2, 0, 0)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    return finish(o, m, bev, 2, keep)

BELT_Y, BELT_W = 0.80, 0.42

def belt_loop(name, x0, x1, r, width, mat_):
    """สายพานวงรอบลูกกลิ้ง 2 ตัว: ผิวบนที่ y=BELT_Y, UV u = ระยะทางตามวง / 0.5 ม. (หน้าเว็บเลื่อน offset)"""
    cyA, cyB = x0 + r, x1 - r; yc = BELT_Y - r
    pts = []
    n_arc = 16
    pts.append((cyA, BELT_Y)); pts.append((cyB, BELT_Y))
    for k in range(1, n_arc): a = math.pi / 2 - math.pi * k / n_arc; pts.append((cyB + r * math.cos(a), yc + r * math.sin(a)))
    pts.append((cyB, yc - r)); pts.append((cyA, yc - r))
    for k in range(1, n_arc): a = -math.pi / 2 - math.pi * k / n_arc; pts.append((cyA + r * math.cos(a), yc + r * math.sin(a)))
    me = bpy.data.meshes.new(name); bm = bmesh.new(); uvl = bm.loops.layers.uv.new('UVMap')
    nz = 4; zs = [-width / 2 + width * k / nz for k in range(nz + 1)]
    ring = [[bm.verts.new(B(px, py, z)) for z in zs] for (px, py) in pts]
    cum = [0.0]
    for i in range(1, len(pts) + 1):
        a, b = pts[i - 1], pts[i % len(pts)]; cum.append(cum[-1] + math.dist(a, b))
    for i in range(len(pts)):
        j = (i + 1) % len(pts)
        for k in range(nz):
            f = bm.faces.new([ring[i][k], ring[j][k], ring[j][k + 1], ring[i][k + 1]])
            for loop, (u, v) in zip(f.loops, [(cum[i], k), (cum[i + 1], k), (cum[i + 1], k + 1), (cum[i], k + 1)]):
                loop[uvl].uv = (u / 0.5, v / nz)
            f.smooth = True
    bm.normal_update(); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); SC.collection.objects.link(o)
    me.materials.append(mat_); KEEP.add(name)
    # ให้ normal ชี้ออกนอกวง
    bpy.context.view_layer.objects.active = o; o.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode='OBJECT')
    o.select_set(False)
    return o

def conveyor(name, x0, x1, frame_m, legs=True, motor_at=None, guides=False):
    r = 0.032
    belt_loop(name, x0, x1, r, BELT_W, M['belt'])
    L = x1 - x0; cx = (x0 + x1) / 2
    for x in (x0 + r, x1 - r):                       # ลูกกลิ้ง + เพลา + ตลับลูกปืน
        cyl(r - 0.004, BELT_W - 0.01, x, BELT_Y - r, 0, M['chrome'], axis='z', seg=40)
        cyl(0.009, BELT_W + 0.1, x, BELT_Y - r, 0, M['chrome'], axis='z', seg=20)
        for s in (-1, 1):
            box(0.055, 0.05, 0.03, x, BELT_Y - r, s * (BELT_W / 2 + 0.035), M['steeld'], bev=0.004)
            cyl(0.012, 0.006, x, BELT_Y - r, s * (BELT_W / 2 + 0.052), M['black'], axis='z', seg=24)
    for s in (-1, 1):                                # โครงข้าง (ร่องตัว C) + น็อต
        box(L, 0.08, 0.004, cx, BELT_Y - 0.045, s * (BELT_W / 2 + 0.014), frame_m, bev=0.0015)
        box(L, 0.004, 0.03, cx, BELT_Y - 0.083, s * (BELT_W / 2 + 0.002), frame_m, bev=0.0012)
        box(L - 0.02, 0.004, 0.02, cx, BELT_Y - 0.0065, s * (BELT_W / 2 + 0.006), frame_m, bev=0.0012)
        nb = int(L / 0.28)
        for i in range(nb + 1):
            bx = x0 + 0.08 + i * (L - 0.16) / max(1, nb)
            cyl(0.0055, 0.004, bx, BELT_Y - 0.05, s * (BELT_W / 2 + 0.018), M['chrome'], axis='z', seg=6, bev=0.0006)
    box(L - 2 * r - 0.02, 0.006, BELT_W - 0.02, cx, BELT_Y - 0.008, 0, M['steeld'], bev=0.001)   # แผ่นรองสายพาน
    if legs:
        lh = BELT_Y - 0.09
        for x in (x0 + 0.16, x1 - 0.16):
            for s in (-1, 1):
                z = s * (BELT_W / 2 - 0.025)
                box(0.04, lh - 0.06, 0.04, x, 0.06 + (lh - 0.06) / 2, z, M['steel'], bev=0.004, seg=3)
                cyl(0.008, 0.05, x, 0.04, z, M['chrome'], seg=12)
                cyl(0.035, 0.014, x, 0.007, z, M['rubber'], seg=32, bev=0.003)
                box(0.06, 0.006, 0.06, x, lh + 0.003, z, M['steel'], bev=0.0015)
            box(0.03, 0.03, BELT_W - 0.08, x, 0.24, 0, M['steel'], bev=0.003)
        box(L - 0.36, 0.03, 0.03, cx, 0.24, -(BELT_W / 2 - 0.025), M['steel'], bev=0.003)
    if motor_at is not None:                         # มอเตอร์เกียร์ ติดข้างลูกกลิ้งขับ
        mx = motor_at; my = BELT_Y - r; mz = -(BELT_W / 2 + 0.11)
        box(0.1, 0.1, 0.09, mx, my, mz, M['motor'], bev=0.008, seg=3)
        cyl(0.048, 0.17, mx, my, mz - 0.13, M['motor'], axis='z', seg=40, bev=0.004)
        for k in range(7): cyl(0.051, 0.006, mx, my, mz - 0.07 - k * 0.018, M['motor'], axis='z', seg=40, bev=0.001)
        cyl(0.045, 0.03, mx, my, mz - 0.23, M['black'], axis='z', seg=40, bev=0.005)
        box(0.06, 0.04, 0.06, mx, my + 0.065, mz - 0.1, M['motor'], bev=0.004)
        cyl(0.007, 0.02, mx + 0.02, my + 0.09, mz - 0.1, M['black'], seg=12)
    if guides:                                       # รางกั้นข้าง (ท่อกลม) บนเสาเล็ก
        for s in (-1, 1):
            z = s * (BELT_W / 2 - 0.004)
            cyl(0.006, L - 0.12, cx, BELT_Y + 0.035, z, M['chrome'], axis='x', seg=16)
            for i in range(4):
                px = x0 + 0.15 + i * (L - 0.3) / 3
                cyl(0.005, 0.06, px, BELT_Y + 0.01, s * (BELT_W / 2 + 0.012), M['chrome'], seg=12)
                box(0.02, 0.018, 0.03, px, BELT_Y + 0.035, s * (BELT_W / 2 + 0.006), M['black'], bev=0.002)

# ---------- สายพาน 3 ช่วง ----------
conveyor('belt_in', -3.9, -1.04, M['steeld'], motor_at=-3.9 + 0.032, guides=True)
conveyor('belt_weigh', -0.96, 0.96, M['blue'], legs=False)
conveyor('belt_out', 1.04, 4.3, M['steeld'], motor_at=4.3 - 0.032)

# ---------- ตัวเครื่องชั่ง ----------
CB_Y0, CB_Y1 = 0.08, 0.66
box(1.78, CB_Y1 - CB_Y0, 0.6, 0, (CB_Y0 + CB_Y1) / 2, 0, M['steel'], bev=0.012, seg=3)
box(1.62, 0.44, 0.006, -0.04, 0.35, 0.302, M['steel'], bev=0.003)              # บานประตู
for x in (-0.86, 0.78): box(0.006, 0.46, 0.004, x, 0.35, 0.304, M['black'], bev=0)   # ร่องขอบประตู
box(1.64, 0.006, 0.004, -0.04, 0.575, 0.304, M['black'], bev=0); box(1.64, 0.006, 0.004, -0.04, 0.125, 0.304, M['black'], bev=0)
for x in (-0.55, 0.35):                                                         # มือจับ
    cyl(0.008, 0.16, x, 0.42, 0.33, M['chrome'], axis='x', seg=16)
    for dx in (-0.07, 0.07): cyl(0.006, 0.03, x + dx, 0.42, 0.318, M['chrome'], axis='z', seg=12)
cyl(0.012, 0.012, 0.6, 0.42, 0.31, M['chrome'], axis='z', seg=24)               # กุญแจ
for k in range(8): box(0.16, 0.007, 0.006, -0.72, 0.2 + k * 0.022, 0.306, M['black'], bev=0.001)   # ช่องระบายอากาศ
# แผงปุ่มกด (ด้านหน้าขวาบน): ปุ่มหยุดฉุกเฉิน + เริ่ม/หยุด
box(0.3, 0.09, 0.04, 0.62, 0.6, 0.31, M['steel'], bev=0.006)
cyl(0.03, 0.012, 0.52, 0.6, 0.334, M['yellow'], axis='z', seg=40, bev=0.002)
cyl(0.021, 0.028, 0.52, 0.6, 0.352, M['estop'], axis='z', seg=40, bev=0.006)
cyl(0.013, 0.012, 0.63, 0.6, 0.336, M['green'], axis='z', seg=32, bev=0.003)
cyl(0.013, 0.012, 0.7, 0.6, 0.336, M['black'], axis='z', seg=32, bev=0.003)
for x in (-0.82, 0.82):                                                         # ขาปรับระดับ
    for z in (-0.25, 0.25):
        cyl(0.01, 0.07, x, 0.045, z, M['chrome'], seg=12)
        cyl(0.04, 0.016, x, 0.008, z, M['rubber'], seg=32, bev=0.004)
for x in (-0.5, 0.5):                                                           # แท่นโหลดเซลล์
    box(0.12, 0.05, 0.12, x, CB_Y1 + 0.025, 0, M['alu'], bev=0.004)
    cyl(0.02, 0.03, x, CB_Y1 + 0.06, 0, M['chrome'], seg=24)
# ฝาครอบอะคริลิก + โครงท่อสแตนเลส
HX, HZ, HY0, HY1 = 0.92, 0.3, CB_Y1, 1.14
for x in (-HX, HX):
    for z in (-HZ, HZ): cyl(0.012, HY1 - HY0, x, (HY0 + HY1) / 2, z, M['steel'], seg=20)
for z in (-HZ, HZ): cyl(0.012, 2 * HX, 0, HY1, z, M['steel'], axis='x', seg=20)
for x in (-HX, HX): cyl(0.012, 2 * HZ, x, HY1, 0, M['steel'], axis='z', seg=20)
for z in (-HZ, HZ): cyl(0.01, 2 * HX, 0, 0.84, z, M['steel'], axis='x', seg=16)
for x, z in [(sx * HX, sz * HZ) for sx in (-1, 1) for sz in (-1, 1)]:
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.016, location=B(x, HY1, z), segments=16, ring_count=8); finish(bpy.context.active_object, M['steel'])
glass = []
glass.append(box(2 * HX - 0.02, HY1 - 0.85, 0.006, 0, (HY1 + 0.85) / 2, HZ, M['acrylic'], bev=0.001))
glass.append(box(2 * HX - 0.02, HY1 - 0.85, 0.006, 0, (HY1 + 0.85) / 2, -HZ, M['acrylic'], bev=0.001))
glass.append(box(2 * HX - 0.02, 0.006, 2 * HZ - 0.02, 0, HY1 - 0.004, 0, M['acrylic'], bev=0.001))
for gl in glass: gl.select_set(True)
bpy.context.view_layer.objects.active = glass[0]; bpy.ops.object.convert(target='MESH'); bpy.ops.object.join()
bpy.context.active_object.name = 'hood_glass'; KEEP.add('hood_glass'); bpy.ops.object.select_all(action='DESELECT')
# เซนเซอร์ตาแมว + แผ่นสะท้อน + ลำแสง
box(0.03, 0.06, 0.03, -0.9, BELT_Y + 0.04, -(BELT_W / 2 + 0.04), M['black'], bev=0.003)
cyl(0.008, 0.008, -0.9, BELT_Y + 0.04, -(BELT_W / 2 + 0.023), M['beam'], axis='z', seg=20)
box(0.03, 0.04, 0.008, -0.9, BELT_Y + 0.04, BELT_W / 2 + 0.035, M['red'], bev=0.002)
for s in (-1, 1): box(0.02, 0.09, 0.004, -0.9, BELT_Y + 0.0, s * (BELT_W / 2 + 0.06), M['steel'], bev=0.001)
cyl(0.0025, BELT_W + 0.06, -0.9, BELT_Y + 0.04, 0, M['beam'], axis='z', seg=8, bev=0, keep='beam')
# จอ HMI บนเสา (ชิ้นส่วนอยู่ใต้ empty ที่หมุนได้)
cyl(0.022, 1.05, -0.45, 0.3 + 1.05 / 2, -0.36, M['steel'], seg=24)
box(0.06, 0.12, 0.06, -0.45, 0.4, -0.33, M['steel'], bev=0.004)
HMI_LOC = mathutils.Vector(B(-0.45, 1.52, -0.36))
hmi = bpy.data.objects.new('hmi', None); SC.collection.objects.link(hmi)
# หมุนรอบแกนตั้ง 0.18 rad (หันเข้าหาคนยืนหน้าเครื่อง) แล้วเอียงหน้าจอขึ้น 0.12 rad
hmi.matrix_world = mathutils.Matrix.Translation(HMI_LOC) @ mathutils.Matrix.Rotation(0.18, 4, 'Z') @ mathutils.Matrix.Rotation(-0.12, 4, 'X')
KEEP.add('hmi')
def hmi_part(o):
    o.parent = hmi; o.matrix_parent_inverse = mathutils.Matrix.Translation(-HMI_LOC); return o
hmi_part(box(0.54, 0.38, 0.065, -0.45, 1.52, -0.36, M['black'], bev=0.012, seg=3))
hmi_part(box(0.5, 0.33, 0.004, -0.45, 1.535, -0.36 + 0.033, M['black'], bev=0.002))
bpy.ops.mesh.primitive_plane_add(size=1, location=B(-0.45, 1.538, -0.36 + 0.0355)); scr = bpy.context.active_object
scr.scale = (0.47, 0.316, 1); scr.rotation_euler = (math.pi / 2, 0, 0); bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
finish(scr, M['screen'], keep='hmi_screen'); hmi_part(scr)
for i, mm in enumerate((M['green'], M['black'], M['black'])): hmi_part(cyl(0.009, 0.006, -0.62 + i * 0.04, 1.355, -0.36 + 0.034, mm, axis='z', seg=20, bev=0.002))
hmi_part(box(0.08, 0.05, 0.05, -0.45, 1.52, -0.42, M['steel'], bev=0.004))
# ไฟสัญญาณ 3 สี
TX, TY, TZ = 0.78, 1.15, -0.24
box(0.08, 0.012, 0.08, TX, TY + 0.006, TZ, M['steel'], bev=0.003)
cyl(0.012, 0.18, TX, TY + 0.09, TZ, M['chrome'], seg=20)
cyl(0.038, 0.03, TX, TY + 0.195, TZ, M['black'], seg=40, bev=0.004)
for i, (nm, mm) in enumerate((('lamp_green', M['lg']), ('lamp_amber', M['la']), ('lamp_red', M['lr']))):
    y = TY + 0.245 + i * 0.07
    cyl(0.036, 0.062, TX, y, TZ, mm, seg=48, bev=0.004, keep=nm)
    cyl(0.038, 0.008, TX, y + 0.035, TZ, M['black'], seg=48, bev=0.002)
cyl(0.036, 0.02, TX, TY + 0.47, TZ, M['black'], seg=48, bev=0.008)

# ---------- จุดคัดออก: กระบอกลม + แขนผลัก + รางลง + ถังคัดออก ----------
XR, PY = 2.35, BELT_Y + 0.05
box(0.05, PY + 0.04, 0.05, XR, (PY + 0.04) / 2, -(BELT_W / 2 + 0.38), M['steel'], bev=0.004)
cyl(0.03, 0.012, XR, 0.006, -(BELT_W / 2 + 0.38), M['steel'], seg=32)
box(0.12, 0.1, 0.01, XR, PY, -(BELT_W / 2 + 0.355), M['steel'], bev=0.002)
box(0.06, 0.06, 0.24, XR, PY, -(BELT_W / 2 + 0.23), M['alu'], bev=0.006, seg=3)       # ตัวกระบอก
for dz in (-0.12, 0.12): box(0.07, 0.07, 0.02, XR, PY, -(BELT_W / 2 + 0.23) + dz, M['alu'], bev=0.004)
box(0.04, 0.025, 0.06, XR, PY + 0.045, -(BELT_W / 2 + 0.27), M['blue'], bev=0.003)   # วาล์ว
for dz in (-0.02, 0.02): cyl(0.005, 0.02, XR + 0.01, PY + 0.065, -(BELT_W / 2 + 0.27) + dz, M['black'], seg=12)
bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=0.008, depth=1, location=B(XR, PY, -0.3)); rod = bpy.context.active_object
rod.rotation_euler = (math.pi / 2, 0, 0); bpy.ops.object.transform_apply(location=False, rotation=True, scale=False); finish(rod, M['chrome'], keep='pusher_rod')
box(0.26, 0.09, 0.014, XR, PY, -(BELT_W / 2 + 0.03), M['uhmw'], bev=0.004, seg=3, keep='pusher_paddle')
ch = box(0.36, 0.004, 0.3, XR, BELT_Y - 0.08, BELT_W / 2 + 0.14, M['steel'], bev=0.001); ch.rotation_euler = (-0.55, 0, 0)
for s in (-1, 1):
    l = box(0.004, 0.04, 0.3, XR + s * 0.18, BELT_Y - 0.06, BELT_W / 2 + 0.14, M['steel'], bev=0.001); l.rotation_euler = (-0.55, 0, 0)
BZ, BW, BD, BT = BELT_W / 2 + 0.36, 0.56, 0.46, 0.6
bpy.ops.mesh.primitive_cube_add(size=1, location=B(XR, (0.17 + BT) / 2, BZ)); bn = bpy.context.active_object
bn.scale = (BW, BD, BT - 0.17); bpy.ops.object.transform_apply(scale=True)
bm = bmesh.new(); bm.from_mesh(bn.data); top = [f for f in bm.faces if f.normal.z > 0.9]; bmesh.ops.delete(bm, geom=top, context='FACES'); bm.to_mesh(bn.data); bm.free()
sol = bn.modifiers.new('s', 'SOLIDIFY'); sol.thickness = 0.012; sol.offset = -1
finish(bn, M['red'], bev=0.006, seg=3)
bn.modifiers.move(len(bn.modifiers) - 1, len(bn.modifiers) - 1)
for s in (-1, 1):                                   # ขอบปากถัง (ห่วงรอบ ไม่ใช่ฝา)
    box(BW + 0.03, 0.025, 0.03, XR, BT - 0.012, BZ + s * (BD / 2), M['red'], bev=0.008)
    box(0.03, 0.025, BD + 0.03, XR + s * (BW / 2), BT - 0.012, BZ, M['red'], bev=0.008)
for dx in (-1, 1):
    for dz in (-1, 1):
        wx, wz = XR + dx * (BW / 2 - 0.07), BZ + dz * (BD / 2 - 0.07)
        box(0.05, 0.05, 0.03, wx, 0.11, wz, M['steeld'], bev=0.003)
        cyl(0.034, 0.03, wx, 0.04, wz, M['rubber'], axis='x', seg=32, bev=0.004)
bpy.ops.mesh.primitive_plane_add(size=1, location=B(XR, 0.42, BZ + BD / 2 + 0.0135)); lb = bpy.context.active_object
lb.scale = (0.44, 0.137, 1); lb.rotation_euler = (math.pi / 2, 0, 0); bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
finish(lb, M['label'], keep='bin_label')

# ---------- โต๊ะรับที่ปลายสายพาน ----------
EX, EY = 4.62, 0.5
box(0.62, 0.03, 0.56, EX, EY - 0.015, 0, M['steel'], bev=0.004)
for dx in (-0.28, 0.28):
    for dz in (-0.25, 0.25):
        box(0.035, EY - 0.05, 0.035, EX + dx, (EY - 0.03) / 2 + 0.02, dz, M['steel'], bev=0.004)
        cyl(0.03, 0.012, EX + dx, 0.006, dz, M['rubber'], seg=24, bev=0.003)
box(0.52, 0.02, 0.48, EX, 0.16, 0, M['steel'], bev=0.003)

# ---------- โครงสร้างโรงงาน: เสา + ตู้ไฟ ----------
for px in (-1.4, 3.6):
    box(0.45, 4.2, 0.45, px, 2.1, -2.9, M['pillar'], bev=0.01)
    box(0.47, 0.25, 0.47, px, 0.125, -2.9, M['yellow'], bev=0.006)

# ---------- พาเลทไม้ (EUR 1.2 × 0.8) ----------
def pallet(x, z, rz):
    objs = []
    for dz in (-0.35, 0, 0.35):
        for dx in (-0.53, 0, 0.53): objs.append(box(0.14, 0.078, 0.1, x + dx, 0.039, z + dz, M['wood'], bev=0.004))
        objs.append(box(1.2, 0.022, 0.1, x, 0.089, z + dz, M['wood'], bev=0.003))
    for i in range(5): objs.append(box(0.14 if i % 2 == 0 else 0.1, 0.022, 0.8, x - 0.53 + i * 0.265, 0.111, z, M['wood'], bev=0.003))
    for o in objs:   # หมุนทั้งพาเลทรอบจุดกลาง
        p = mathutils.Vector(o.location) - mathutils.Vector(B(x, 0, z))
        o.location = mathutils.Vector(B(x, 0, z)) + mathutils.Matrix.Rotation(rz, 3, 'Z') @ p
        o.rotation_euler = (0, 0, rz)
pallet(4.85, -2.05, 0.08)
pallet(-4.4, -2.1, -0.05)

# ---------- ของจาก Poly Haven (CC0) ----------
def import_prop(name, decimate=None, target_h=None):
    g = glob.glob(os.path.join(PROPS, name, '*.gltf'))[0]
    before = set(bpy.data.objects); bpy.ops.import_scene.gltf(filepath=g)
    objs = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in objs if o.type == 'MESH']
    objs = [o for o in objs if o.type != 'MESH']
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes: o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1: bpy.ops.object.join()
    o = bpy.context.active_object
    names = [e.name for e in objs if e.type != 'MESH']
    for nm in names:
        e = bpy.data.objects.get(nm)
        if e is not None and e != o: bpy.data.objects.remove(e)
    if decimate:
        d = o.modifiers.new('dec', 'DECIMATE'); d.ratio = decimate
        bpy.ops.object.modifier_apply(modifier='dec')
    mn = mathutils.Vector([min(v.co[i] for v in o.data.vertices) for i in range(3)]); mx = mathutils.Vector([max(v.co[i] for v in o.data.vertices) for i in range(3)])
    if target_h:
        s = target_h / (mx.z - mn.z)
        for v in o.data.vertices: v.co *= s
        mn *= s; mx *= s
    c = (mn + mx) / 2
    for v in o.data.vertices: v.co -= mathutils.Vector((c.x, c.y, mn.z))   # จุดอ้างอิง = กึ่งกลางฐาน
    o.name = 'prop_' + name; o.select_set(False)
    return o, (mx - mn)
def place(o, x, y, z, rz=0.0, copy=False):
    if copy:
        n = o.copy(); SC.collection.objects.link(n); o = n
    o.location = B(x, y, z); o.rotation_euler = (0, 0, rz); KEEP.add(o.name)
    return o
box_o, bsz = import_prop('cardboard_box_01', decimate=0.12)
print('box size', [round(v, 3) for v in bsz])
bw, bd, bh = bsz.x, bsz.y, bsz.z
for (px, pz, prz, rows) in ((4.85, -2.05, 0.08, 2), (-4.4, -2.1, -0.05, 2)):
    first = True
    for r in range(rows):
        for i in (-1, 0, 1):
            for j in (-0.5, 0.5):
                if r == rows - 1 and i == 1 and j == 0.5: continue        # กองด้านบนเว้นไว้ 1 กล่องให้ดูธรรมชาติ
                lx, lz = i * (bw + 0.005), j * (bd + 0.005)
                ca, sa = math.cos(prz), math.sin(prz)
                place(box_o, px + lx * ca + lz * sa, 0.122 + r * bh, pz - lx * sa + lz * ca, prz + (0.02 if (i + r) % 2 else -0.015), copy=not first)
                first = False
crate_o, csz = import_prop('plastic_crate_03', decimate=0.35)
print('crate size', [round(v, 3) for v in csz])
place(crate_o, EX, EY, 0, math.pi / 2)
lamp_o, lsz = import_prop('mounted_fluorescent_lights', decimate=0.5)
print('lamp size', [round(v, 3) for v in lsz])
for i, lx in enumerate((-2.4, 0.1, 2.6)): place(lamp_o, lx, 3.36, 0.15, 0, copy=i > 0)
pb, _ = import_prop('power_box_01', decimate=0.3)
place(pb, -1.4, 1.2, -2.9 + 0.225, 0)
pb.rotation_euler = (math.pi / 2 * 0, 0, 0)
shelf, ssz = import_prop('steel_frame_shelves_01', target_h=1.9)
print('shelf size', [round(v, 3) for v in ssz])
place(shelf, 1.1, 0, -3.3, 0)
for k, (sx, sy) in enumerate(((0.85, 0.36), (1.3, 0.36), (1.0, 0.96))): place(box_o, sx, sy + 0.02, -3.3, 0.1 * k, copy=True)
sign, _ = import_prop('WetFloorSign_01')
place(sign, -3.1, 0, 1.0, 0.6)

# ---------- รวมชิ้นที่ไม่ขยับตามวัสดุ (ลด draw call) ----------
bpy.ops.object.select_all(action='DESELECT')
static = [o for o in SC.objects if o.type == 'MESH' and o.name not in KEEP and o.parent is None and not o.name.startswith('prop_')]
for o in static: o.select_set(True)
bpy.context.view_layer.objects.active = static[0]
bpy.ops.object.convert(target='MESH')
by_mat = {}
for o in static: by_mat.setdefault(o.data.materials[0].name if o.data.materials else 'none', []).append(o)
for mname, objs in by_mat.items():
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1: bpy.ops.object.join()
    bpy.context.active_object.name = 'static_' + mname
# ชิ้นที่มี modifier ที่เหลือ: apply ก่อน export
bpy.ops.object.select_all(action='SELECT'); bpy.context.view_layer.objects.active = [o for o in SC.objects if o.type == 'MESH'][0]
for o in SC.objects:
    if o.type == 'MESH' and o.modifiers:
        bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o; bpy.ops.object.convert(target='MESH')
# ย่อ texture ของ props เหลือ 512 px
for img in bpy.data.images:
    if img.size[0] > 512: img.scale(512, 512)
tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in SC.objects if o.type == 'MESH')
print('objects', len([o for o in SC.objects if o.type == 'MESH']), 'tris', tris)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=True, export_image_format='JPEG', export_image_quality=82)
