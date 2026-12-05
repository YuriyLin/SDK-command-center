"""ORQY 物流世界：用 Blender Python 依 kit.json 的同一組參數產生 .glb。

用途是「程式化建模（Three.js）vs Blender」的比較：兩邊讀同一份參數
（frontend/src/orqy/world/kit.json：占地、層高、屋頂、主色、裝卸口、倒角），
這支腳本在 Blender 裡用 Bevel 修改器做真正的倒角，輸出一個可以直接被 three.js 載入的 .glb。

執行方式（任選一種）：
  blender -b -P tools/blender/orqy_kit.py -- --out tools/blender/out/orqy_kit.glb
  python tools/blender/orqy_kit.py --out tools/blender/out/orqy_kit.glb   # 已 pip install bpy
選項：
  --providers claude,codex,...   要產生的工廠（預設五個內建 provider）
  --render out.png               另外用 Workbench 算一張等角預覽圖
座標：Blender 是 Z 往上；glTF 匯出時會轉成 Y 往上。地塊 (x, y) 對應 Blender (x, -y)，
匯出後剛好等於前端的 (x, 0, y)。
"""
import argparse
import json
import math
import os
import sys

import bpy  # 先載入 bpy，bmesh 才找得到（pip 版 bpy）
import bmesh

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.join(HERE, "..", "..", "frontend", "src", "orqy", "world", "kit.json")


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    p = argparse.ArgumentParser()
    p.add_argument("--out", default=os.path.join(HERE, "out", "orqy_kit.glb"))
    p.add_argument("--kit", default=KIT)
    p.add_argument("--providers", default="claude,codex,antigravity,hermes,opencode")
    p.add_argument("--render", default="")
    return p.parse_args(argv)


def hex_rgba(h):
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, 1.0)


class Kit:
    def __init__(self, kit):
        self.kit = kit
        self.pal = kit["palette"]
        self.mats = {}
        self.parent = None

    # ---------- 材質：同色只建一次（對應前端的 mat() 快取） ----------
    def mat(self, color, rough=0.82, metal=0.0, emit=0.0):
        key = (color, rough, metal, emit)
        if key in self.mats:
            return self.mats[key]
        m = bpy.data.materials.new(f"orqy_{color.lstrip('#')}_{int(rough * 100)}")
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = hex_rgba(color)
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
        if emit:
            bsdf.inputs["Emission Color"].default_value = hex_rgba(color)
            bsdf.inputs["Emission Strength"].default_value = emit
        m.diffuse_color = hex_rgba(color)
        self.mats[key] = m
        return m

    def glass(self):
        return self.mat(self.pal["glass"], rough=0.22, metal=0.25)

    def _link(self, obj, material):
        obj.data.materials.append(material)
        obj.parent = self.parent
        return obj

    # ---------- 基本零件 ----------
    def box(self, name, c, s, color=None, bevel=0.03, material=None):
        """c：中心（前端座標 x, y_up, z），s：尺寸。轉成 Blender (x, -z, y)"""
        me = bpy.data.meshes.new(name)
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(s[0], s[2], s[1]), verts=bm.verts)
        bmesh.ops.translate(bm, vec=(c[0], -c[2], c[1]), verts=bm.verts)
        r = min(bevel, s[0] / 2 - 1e-3, s[1] / 2 - 1e-3, s[2] / 2 - 1e-3)
        if r > 0.004:
            bmesh.ops.bevel(bm, geom=bm.verts[:] + bm.edges[:], offset=r, segments=2, affect="EDGES", profile=0.5)
        bm.to_mesh(me)
        bm.free()
        obj = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(obj)
        return self._link(obj, material or self.mat(color or self.pal["wall"]))

    def prism(self, name, c, length, depth, height, kind, color):
        """三角柱：截面在 (z, y)，沿 x 延伸；kind=saw 垂直面朝 +z（南），gable 對稱"""
        me = bpy.data.meshes.new(name)
        bm = bmesh.new()
        if kind == "saw":
            prof = [(-depth / 2, 0), (depth / 2, 0), (depth / 2, height)]
        else:
            prof = [(-depth / 2, 0), (depth / 2, 0), (0, height)]
        rings = []
        for x in (-length / 2, length / 2):
            rings.append([bm.verts.new((c[0] + x, -(c[2] + z), c[1] + y)) for z, y in prof])
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[1])
        for i in range(3):
            j = (i + 1) % 3
            bm.faces.new((rings[0][i], rings[0][j], rings[1][j], rings[1][i]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        obj = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(obj)
        return self._link(obj, self.mat(color))

    def vault(self, name, c, length, depth, height, color, seg=24):
        """壓扁的半圓拱頂，沿 x 延伸"""
        me = bpy.data.meshes.new(name)
        bm = bmesh.new()
        rings = []
        for x in (-length / 2, length / 2):
            ring = []
            for k in range(seg + 1):
                a = math.pi * k / seg
                z, y = -math.cos(a) * depth / 2, math.sin(a) * height
                ring.append(bm.verts.new((c[0] + x, -(c[2] + z), c[1] + y)))
            rings.append(ring)
        for k in range(seg):
            bm.faces.new((rings[0][k], rings[0][k + 1], rings[1][k + 1], rings[1][k]))
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        obj = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(obj)
        for f in obj.data.polygons:
            f.use_smooth = True
        return self._link(obj, self.mat(color))

    def group(self, name, x, y):
        e = bpy.data.objects.new(name, None)
        bpy.context.collection.objects.link(e)
        e.location = (x, -y, 0)
        self.parent = e
        return e

    # ---------- 共用骨架 ----------
    def shell(self, n, w, d, h, accent, bevel, parapet):
        p = self.pal
        self.box(f"{n}_plinth", (w / 2, 0.035, d / 2), (w + 0.12, 0.07, d + 0.12), p["wallShade"], 0.02)
        self.box(f"{n}_walls", (w / 2, h / 2, d / 2), (w, h, d), p["wall"], bevel)
        if parapet > 0:
            self.box(f"{n}_band", (w / 2, h - parapet / 2 + 0.02, d / 2), (w + 0.05, parapet, d + 0.05), accent, 0.025)
        self.box(f"{n}_roofdeck", (w / 2, h + 0.03, d / 2), (w - 0.12, 0.04, d - 0.12), p["wallShade"], 0.01)

    def dock(self, n, x, z, face, accent, w=1.2, h=0.95):
        p = self.pal
        o = face * 0.02
        self.box(f"{n}_frame", (x, h / 2 + 0.03, z + o), (w + 0.12, h + 0.08, 0.05), p["wallShade"], 0.015)
        self.box(f"{n}_door", (x, h / 2, z + o * 2), (w, h, 0.04), p["door"], 0.01)
        self.box(f"{n}_canopy", (x, h + 0.13, z + face * 0.2), (w + 0.3, 0.05, 0.4), accent, 0.015)

    # ---------- 建築 ----------
    def factory(self, lot, accent):
        b = self.kit["buildings"]["factory"]
        n, w, d = lot["id"], lot["w"], lot["d"]
        h = b["floors"] * b["floorHeight"]
        self.group(n, lot["x"], lot["y"])
        self.shell(n, w, d, h, accent, b["bevel"], b["parapet"])
        teeth = 3
        td = (d - 0.3) / teeth
        light = lighten(accent, 0.12)
        for i in range(teeth):
            z = 0.15 + i * td + td / 2
            self.prism(f"{n}_saw{i}", (w / 2, h + 0.05, z), w - 0.5, td, 0.42, "saw", light)
            self.box(f"{n}_sawglass{i}", (w / 2, h + 0.25, z + td / 2 + 0.005), (w - 0.56, 0.34, 0.02), material=self.glass(), bevel=0)
        self.dock(f"{n}_dock", w / 2, d, 1, accent)
        for i, z in enumerate((0.6, 1.5, 2.4)):
            if z + 0.5 < d:
                self.box(f"{n}_win{i}", (w + 0.015, 0.92, z + 0.25), (0.03, 0.34, 0.5), material=self.glass(), bevel=0.008)
        self.box(f"{n}_sign", (w / 2, h - 0.34, d + 0.025), (1.9, 0.16, 0.03), accent, 0.01)

    def hq(self, lot):
        b, p = self.kit["buildings"]["hq"], self.pal
        n, w, d = "hq", lot["w"], lot["d"]
        fh = b["floorHeight"]
        h = b["floors"] * fh
        self.group(n, lot["x"], lot["y"])
        self.box("hq_plinth", (w / 2, 0.035, d / 2), (w + 0.16, 0.07, d + 0.16), p["wallShade"], 0.02)
        self.box("hq_lobby", (w / 2, fh / 2, d / 2), (w - 0.3, fh, d - 0.3), material=self.glass(), bevel=0.02)
        self.box("hq_office", (w / 2, fh + (h - fh) / 2, d / 2), (w, h - fh, d), p["ink"], b["bevel"])
        for i in range(b["floors"] - 1):
            y = fh + i * fh + fh * 0.5
            self.box(f"hq_bandS{i}", (w / 2, y, d + 0.01), (w - 0.4, fh * 0.42, 0.03), material=self.glass(), bevel=0.01)
            self.box(f"hq_bandE{i}", (w + 0.01, y, d / 2), (0.03, fh * 0.42, d - 0.4), material=self.glass(), bevel=0.01)
        self.box("hq_cornice", (w / 2, h - 0.05, d / 2), (w + 0.06, 0.1, d + 0.06), p["teal"], 0.02)
        tw, tdp, th = w * b["tower"]["w"], d * b["tower"]["d"], b["tower"]["floors"] * fh
        self.box("hq_tower", (w / 2 + 0.5, h + th / 2, d / 2 - 0.1), (tw, th, tdp), lighten(p["ink"], 0.08), b["bevel"])
        self.box("hq_towercap", (w / 2 + 0.5, h + th + 0.04, d / 2 - 0.1), (tw + 0.06, 0.08, tdp + 0.06), p["teal"], 0.02)
        self.box("hq_canopy", (w / 2, fh * 0.95, d + 0.28), (1.8, 0.06, 0.55), p["fog"], 0.02)

    def checkpoint(self, lot):
        p = self.pal
        w, d, h = lot["w"], lot["d"], self.kit["buildings"]["checkpoint"]["floorHeight"]
        self.group("checkpoint", lot["x"], lot["y"])
        self.box("cp_base", (w / 2, h * 0.28, d / 2), (w, h * 0.56, d), p["ink"], 0.04)
        self.box("cp_glass", (w / 2, h * 0.72, d / 2), (w - 0.08, h * 0.34, d - 0.08), material=self.glass(), bevel=0.02)
        self.box("cp_roof", (w / 2, h + 0.03, d / 2), (w + 0.24, 0.07, d + 0.24), p["fog"], 0.025)
        self.box("cp_post", (0.05, 0.3, 0.2), (0.14, 0.6, 0.14), p["ink"], 0.03)
        for i in range(6):
            self.box(f"cp_arm{i}", (-(i + 0.5) * (2.3 / 6) - 0.06, 0.6, 0.2), (2.3 / 6, 0.06, 0.06), p["red"] if i % 2 == 0 else p["fog"], 0.01)

    def queue(self, lot):
        b, p = self.kit["buildings"]["queue"], self.pal
        w, d = lot["w"], lot["d"]
        h = b["floors"] * b["floorHeight"]
        vh = 0.6
        self.group("queue", lot["x"], lot["y"])
        self.box("queue_plinth", (w / 2, 0.035, d / 2), (w + 0.12, 0.07, d + 0.12), p["wallShade"], 0.02)
        self.box("queue_walls", (w / 2, (h - vh) / 2, d / 2), (w, h - vh, d), p["wall"], b["bevel"])
        self.vault("queue_vault", (w / 2, h - vh, d / 2), w + 0.1, d + 0.06, vh, p["teal"])
        for i, x in enumerate((1.1, 2.8)):
            self.dock(f"queue_dock{i}", x, d, 1, p["teal"], 1.15, 1.05)

    def flat(self, lot, kind, accent):
        b, p = self.kit["buildings"][kind], self.pal
        w, d = lot["w"], lot["d"]
        h = b["floors"] * b["floorHeight"]
        self.group(kind, lot["x"], lot["y"])
        if b["roof"] == "gable":
            gh = 0.6
            self.box(f"{kind}_plinth", (w / 2, 0.035, d / 2), (w + 0.12, 0.07, d + 0.12), p["wallShade"], 0.02)
            self.box(f"{kind}_walls", (w / 2, (h - gh) / 2, d / 2), (w, h - gh, d), p["wall"], b["bevel"])
            self.prism(f"{kind}_gable", (w / 2, h - gh, d / 2), w + 0.12, d + 0.12, gh, "gable", accent)
        else:
            self.shell(kind, w, d, h, accent, b["bevel"], b["parapet"])
        if b.get("windows") == "strip":
            self.box(f"{kind}_strip", (w / 2, 0.9, d + 0.015), (w - 0.6, 0.28, 0.03), material=self.glass(), bevel=0.008)
        if kind == "delivery":
            self.dock("delivery_dock", 1.7, d, 1, accent, 1.5, 0.85)
            self.box("delivery_canopy", (w / 2, 1.18, d + 0.35 + 0.62), (w - 0.2, 0.06, 1.5), p["fog"], 0.02)


def lighten(hex_color, k):
    n = int(hex_color.lstrip("#"), 16)
    rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    return "#" + "".join(f"{round(v + (255 - v) * k):02x}" for v in rgb)


def main():
    a = args()
    kit = json.load(open(a.kit, encoding="utf-8"))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    k = Kit(kit)
    L = kit["layout"]
    row = L["providerRow"]
    for slot, pid in enumerate(a.providers.split(",")):
        color = kit["providerColors"].get(pid) or kit["providerColors"]["_extra"][slot % 4]
        k.factory({"id": pid, "x": row["x0"] + slot * row["pitch"], "y": row["y"], "w": row["w"], "d": row["d"]}, color)
    lots = {key: dict(v, id=key) for key, v in L["lots"].items()}
    k.hq(lots["hq"])
    k.checkpoint(lots["checkpoint"])
    k.queue(lots["queue"])
    k.flat(lots["qa"], "qa", kit["palette"]["cyan"])
    k.flat(lots["assembly"], "assembly", kit["palette"]["ink"])
    k.flat(lots["delivery"], "delivery", kit["palette"]["taupe"])

    tris = sum(len(o.data.loop_triangles) for o in bpy.data.objects if o.type == "MESH" and (o.data.calc_loop_triangles() or True))
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=a.out, export_format="GLB", export_apply=True, export_yup=True)
    print(f"[orqy_kit] {len(bpy.data.objects)} objects, {len(k.mats)} materials, {tris} triangles -> {a.out} ({os.path.getsize(a.out)} bytes)")

    if a.render:
        scene = bpy.context.scene
        cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
        scene.collection.objects.link(cam)
        cam.data.type = "ORTHO"
        cam.data.ortho_scale = 30
        cam.location = (12 + 30, -6.5 - 30, 33)
        cam.rotation_euler = (math.radians(54.7), 0, math.radians(45))
        scene.camera = cam
        scene.render.engine = "BLENDER_WORKBENCH"
        scene.display.shading.light = "STUDIO"
        scene.display.shading.color_type = "MATERIAL"
        scene.display.shading.show_shadows = True
        scene.display.shading.show_cavity = True
        scene.render.resolution_x, scene.render.resolution_y = 1440, 900
        scene.render.filepath = a.render
        bpy.ops.render.render(write_still=True)
        print(f"[orqy_kit] render -> {a.render}")


if __name__ == "__main__":
    main()
