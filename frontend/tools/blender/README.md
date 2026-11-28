# โมเดล 3D ของหน้า สายพาน 3D (`line3d.html`)

ไฟล์ที่หน้าเว็บใช้: `frontend/public/assets/models/line.glb` (เครื่องชั่ง + สายพาน + ของประกอบฉาก) และ `pouch.glb` (ถุง)
สร้างด้วย Blender ผ่าน Python (`pip install bpy` — Blender 5.3, Python 3.13) ไม่ต้องเปิดโปรแกรม Blender

```
python3 -m venv bvenv && bvenv/bin/pip install bpy
python3 fetch_assets.py src                                   # โมเดล/texture CC0 จาก Poly Haven
bvenv/bin/python pouch.py -- ../../public/assets/models/pouch.glb
bvenv/bin/python line.py  -- ../../public/assets/models/line.glb src/models src/wood
bvenv/bin/python preview.py -- ../../public/assets/models/line.glb line.png ../../public/assets/textures/warehouse_1k.hdr   # ภาพตัวอย่าง (Cycles)
```

- พิกัดใน `line.py` ใช้แบบ three.js (Y ขึ้น, หน่วยเมตร) ตรงกับ `assets/line3d.js`
- ชิ้นที่หน้าเว็บขยับ/เปลี่ยนสีต้องคงชื่อไว้: `belt_in` `belt_weigh` `belt_out` `pusher_rod` `pusher_paddle` `lamp_red` `lamp_amber` `lamp_green` `hmi_screen` `bin_label` `hood_glass` `beam`
- วัสดุตั้งชื่อไว้ (Steel, PaintBlue, …) หน้าเว็บแทนด้วยวัสดุของตัวเองตามชื่อ — ดู `GLB_MATS` ใน `line3d.js`
- ของจาก Poly Haven เป็น CC0 (ไม่ต้องใส่เครดิต): cardboard_box_01, plastic_crate_03, mounted_fluorescent_lights, steel_frame_shelves_01, WetFloorSign_01, power_box_01, texture rough_wood
