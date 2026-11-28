"""เรนเดอร์ภาพตัวอย่างของไฟล์ GLB ด้วย Cycles + HDRI โกดัง (ไว้ตรวจรูปทรงก่อนใช้จริง)"""
import bpy, sys, math, mathutils
args = sys.argv[sys.argv.index('--') + 1:]
GLB, OUT, HDR = args[0], args[1], args[2]
cam_loc = tuple(map(float, args[3].split(','))) if len(args) > 3 else (0.25, -0.3, 0.22)
tgt = tuple(map(float, args[4].split(','))) if len(args) > 4 else (0, 0, 0.01)
res = tuple(map(int, args[5].split('x'))) if len(args) > 5 else (900, 560)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=GLB)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'; sc.cycles.samples = 48; sc.cycles.use_denoising = True; sc.cycles.device = 'CPU'
sc.render.resolution_x, sc.render.resolution_y = res
w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
nt = w.node_tree; env = nt.nodes.new('ShaderNodeTexEnvironment'); env.image = bpy.data.images.load(HDR)
nt.links.new(env.outputs['Color'], nt.nodes['Background'].inputs['Color'])
# พื้นสีเทา
bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, -0.0005))
pm = bpy.data.materials.new('floor'); pm.use_nodes = True; pm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.35, 0.36, 0.37, 1)
bpy.context.object.data.materials.append(pm)
cam = bpy.data.cameras.new('c'); co = bpy.data.objects.new('c', cam); sc.collection.objects.link(co); sc.camera = co
co.location = cam_loc
d = mathutils.Vector(tgt) - mathutils.Vector(cam_loc); co.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
cam.lens = 50
sc.render.filepath = OUT
bpy.ops.render.render(write_still=True)
