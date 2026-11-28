"""ดาวน์โหลดโมเดล/texture CC0 จาก Poly Haven ที่ line.py ใช้ (ไม่ต้องใช้ Blender)
    python3 fetch_assets.py <โฟลเดอร์ปลายทาง>
ได้ <ปลายทาง>/models/<ชื่อ>/*.gltf และ <ปลายทาง>/wood/rough_wood_*_1k.jpg"""
import json, os, sys, urllib.request
OUT = sys.argv[1] if len(sys.argv) > 1 else 'assets_src'
MODELS = ['cardboard_box_01', 'plastic_crate_03', 'mounted_fluorescent_lights', 'steel_frame_shelves_01', 'WetFloorSign_01', 'power_box_01']
def get(url, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    urllib.request.urlretrieve(url, path)
for a in MODELS:
    files = json.load(urllib.request.urlopen(f'https://api.polyhaven.com/files/{a}'))['gltf']['1k']['gltf']
    get(files['url'], os.path.join(OUT, 'models', a, os.path.basename(files['url'])))
    for rel, info in files.get('include', {}).items(): get(info['url'], os.path.join(OUT, 'models', a, rel))
    print('ok', a)
for m in ('diff', 'nor_gl', 'rough'):
    get(f'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rough_wood/rough_wood_{m}_1k.jpg', os.path.join(OUT, 'wood', f'rough_wood_{m}_1k.jpg'))
print('ok rough_wood')
