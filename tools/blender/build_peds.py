"""Headless Blender builder for the modular pedestrian (public/models/pedestrian_parts.glb).

Run: npm run assets:peds   (add `-- --preview` for a fast render)

The game animates and tints these parts itself (one InstancedMesh per part), so each part is
exported as its own node with its ORIGIN AT ITS PIVOT, in game axes (+Y up, +Z forward, meters):
  torso  origin = waist          head   origin = neck base       sleeve/hand/phone origin = shoulder
  leg/shoe origin = hip          hair/cap origin = neck base     hood/backpack origin = waist (torso-local)
Rest pose: standing, arms down, ~1.72 m tall. Hip height 0.92, shoulder 0.58 above the waist.
"""
import math
import os
import sys

import bmesh
import bpy

sys.path.insert(0, os.path.dirname(__file__))
import build_assets as B  # noqa: E402  (helpers: reset, setup_render, render, export_glb paths)

MATS = {
    "ped_jacket_a": ((0.10, 0.55, 0.80, 1), 0.7, 0.0, None, 0),
    "ped_jacket_b": ((0.80, 0.25, 0.30, 1), 0.7, 0.0, None, 0),
    "ped_jacket_c": ((0.85, 0.65, 0.15, 1), 0.7, 0.0, None, 0),
    "ped_jacket_d": ((0.25, 0.75, 0.50, 1), 0.7, 0.0, None, 0),
    "ped_jacket_e": ((0.55, 0.35, 0.80, 1), 0.7, 0.0, None, 0),
    "ped_pants": ((0.07, 0.08, 0.11, 1), 0.8, 0.0, None, 0),
    "ped_skin": ((0.78, 0.55, 0.42, 1), 0.6, 0.0, None, 0),
    "ped_hair": ((0.05, 0.04, 0.04, 1), 0.7, 0.0, None, 0),
    "ped_shoe": ((0.92, 0.92, 0.95, 1), 0.5, 0.0, None, 0),
}
B.MATERIALS.update(MATS)


# ----------------------------------------------------------------------------------------------
# Geometry helpers (author in game axes; one rotation at the end maps them to Blender Z-up)

def new_bm():
    return bmesh.new()


def add_box(bm, y0, y1, hx0, hx1, hz0, hz1, cx=0.0, cz=0.0):
    """Tapered box: half-widths hx0/hz0 at y0, hx1/hz1 at y1."""
    res = bmesh.ops.create_cube(bm, size=2.0)
    for v in res["verts"]:
        bottom = v.co.y < 0
        v.co.x = v.co.x * (hx0 if bottom else hx1) + cx
        v.co.z = v.co.z * (hz0 if bottom else hz1) + cz
        v.co.y = y0 if bottom else y1


def add_ellipsoid(bm, cx, cy, cz, rx, ry, rz, segs=16, rings=10):
    res = bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    for v in res["verts"]:
        v.co.x = v.co.x * rx + cx
        v.co.y = v.co.y * ry + cy
        v.co.z = v.co.z * rz + cz


def finish(name, bm, mat, bevel=0.0, uv=False):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    if bevel:
        m = ob.modifiers.new("bevel", "BEVEL")
        m.width = bevel
        m.segments = 3
        m.limit_method = "ANGLE"
        bpy.ops.object.modifier_apply(modifier="bevel")
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.materials.append(B.material(mat))
    if uv:  # fabric patterns are sampled over the whole torso
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.cube_project(cube_size=1.0, correct_aspect=True, clip_to_bounds=False, scale_to_bounds=True)
        bpy.ops.object.mode_set(mode="OBJECT")
    return ob


# ----------------------------------------------------------------------------------------------
# Parts

HIP = 0.92  # hip pivot height above the ground
TORSO_H = 0.62
SHOULDER_Y = 0.57  # above waist
ARM_LEN = 0.55


def part_torso():
    bm = new_bm()
    add_box(bm, 0.0, TORSO_H, 0.185, 0.255, 0.115, 0.125)  # jacket, V-taper to broad shoulders
    add_box(bm, -0.06, 0.04, 0.2, 0.2, 0.13, 0.13)  # hem band
    add_box(bm, TORSO_H - 0.02, TORSO_H + 0.05, 0.12, 0.115, 0.095, 0.1)  # collar
    return finish("torso", bm, "ped_jacket_a", bevel=0.045, uv=True)


def part_head():
    bm = new_bm()
    add_ellipsoid(bm, 0, 0.175, 0.012, 0.098, 0.12, 0.108)
    add_box(bm, -0.01, 0.07, 0.045, 0.045, 0.045, 0.045)  # neck
    return finish("head", bm, "ped_skin")


def part_hair():
    bm = new_bm()
    add_ellipsoid(bm, 0, 0.2, -0.012, 0.108, 0.105, 0.112)
    return finish("hair", bm, "ped_hair")


def part_cap():
    bm = new_bm()
    add_ellipsoid(bm, 0, 0.205, -0.004, 0.112, 0.092, 0.12)
    add_box(bm, 0.176, 0.19, 0.075, 0.075, 0.07, 0.07, cz=0.135)  # brim
    return finish("cap", bm, "ped_jacket_b", bevel=0.01)


def part_hood():
    bm = new_bm()
    add_ellipsoid(bm, 0, TORSO_H + 0.04, -0.105, 0.15, 0.09, 0.075)
    return finish("hood", bm, "ped_jacket_a")


def part_backpack():
    bm = new_bm()
    add_box(bm, 0.12, 0.55, 0.15, 0.15, 0.085, 0.085, cz=-0.2)
    return finish("backpack", bm, "ped_jacket_c", bevel=0.04)


def part_sleeve():
    bm = new_bm()
    add_box(bm, -ARM_LEN, 0.0, 0.048, 0.062, 0.052, 0.07)
    add_ellipsoid(bm, 0, 0.0, 0, 0.075, 0.075, 0.075, 12, 8)  # shoulder cap
    return finish("sleeve", bm, "ped_jacket_a", bevel=0.02)


def part_hand():
    bm = new_bm()
    add_ellipsoid(bm, 0, -ARM_LEN - 0.045, 0.0, 0.05, 0.062, 0.05, 10, 8)
    return finish("hand", bm, "ped_skin")


def part_leg():
    bm = new_bm()
    add_box(bm, -(HIP - 0.07), 0.0, 0.052, 0.082, 0.062, 0.095)
    return finish("leg", bm, "ped_pants", bevel=0.03)


def part_shoe():
    bm = new_bm()
    add_box(bm, -HIP, -(HIP - 0.1), 0.058, 0.062, 0.078, 0.07, cz=0.05)
    add_box(bm, -HIP, -(HIP - 0.03), 0.062, 0.062, 0.095, 0.085, cz=0.075)  # sole
    return finish("shoe", bm, "ped_shoe", bevel=0.025)


def part_phone():
    """Raised-arm phone, authored in sleeve-local space: screen faces local +Y (toward the face)."""
    bm = new_bm()
    add_box(bm, -ARM_LEN - 0.075, -ARM_LEN - 0.063, 0.036, 0.036, 0.075, 0.075, cz=0.03)
    ob = finish("phone", bm, "headlight", bevel=0.006)
    return ob


PARTS = [part_torso, part_head, part_hair, part_cap, part_hood, part_backpack, part_sleeve, part_hand,
         part_leg, part_shoe, part_phone]


def to_blender_space(objs):
    """Game axes (+Y up, +Z fwd) -> Blender Z-up with one +90 deg X rotation; the glTF exporter's
    Y-up conversion restores game axes on export (same trick as build_assets.py)."""
    bpy.ops.object.select_all(action="DESELECT")
    for ob in objs:
        ob.select_set(True)
        ob.rotation_euler = (math.radians(90), 0, 0)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.transform_apply(rotation=True)


# ----------------------------------------------------------------------------------------------
# Preview lineup: assembled rest-pose figures with different outfits (not exported)

OUTFITS = [
    ("ped_jacket_a", "ped_pants", (0.78, 0.55, 0.42, 1), (0.05, 0.04, 0.04, 1), False, False),
    ("ped_jacket_b", "ped_pants", (0.45, 0.30, 0.22, 1), (0.40, 0.25, 0.10, 1), True, False),
    ("ped_jacket_c", "ped_pants", (0.90, 0.72, 0.60, 1), (0.60, 0.50, 0.20, 1), False, True),
    ("ped_jacket_d", "ped_pants", (0.30, 0.20, 0.15, 1), (0.02, 0.02, 0.02, 1), False, False),
    ("ped_jacket_e", "ped_pants", (0.85, 0.62, 0.50, 1), (0.30, 0.10, 0.05, 1), True, True),
]


def tinted(src, color):
    m = src.copy()
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = color
    return m


def lineup():
    src = {ob.name: ob for ob in bpy.data.objects}
    mats = {n: B.material(n) for n in MATS}
    for i, (jacket, pants, skin, hair, cap, pack) in enumerate(OUTFITS):
        gx = (i - 2) * 0.9
        jm = mats[jacket]

        def put(name, loc, mat):
            ob = bpy.data.objects.new(f"{name}_{i}", src[name].data)
            ob.location = (gx + loc[0], -loc[2], loc[1])  # game (x,y,z) -> Blender (x,-z,y)
            bpy.context.scene.collection.objects.link(ob)
            ob.material_slots[0].link = "OBJECT"  # shared mesh data, per-figure material
            ob.material_slots[0].material = mat

        skin_m = tinted(mats["ped_skin"], skin)
        hair_m = tinted(mats["ped_hair"], hair)
        put("torso", (0, HIP, 0), jm)
        put("head", (0, HIP + TORSO_H + 0.04, 0), skin_m)
        put("cap" if cap else "hair", (0, HIP + TORSO_H + 0.04, 0), jm if cap else hair_m)
        for side in (-1, 1):
            put("sleeve", (side * 0.3, HIP + SHOULDER_Y, 0), jm)
            put("hand", (side * 0.3, HIP + SHOULDER_Y, 0), skin_m)
            put("leg", (side * 0.1, HIP, 0), mats["ped_pants"])
            put("shoe", (side * 0.1, HIP, 0), mats["ped_shoe"])
        if pack:
            put("backpack", (0, HIP, 0), mats["ped_jacket_c"])


def main():
    preview, _ = B.args()
    B.reset()
    parts = [fn() for fn in PARTS]
    to_blender_space(parts)

    os.makedirs(B.OUT_DIR, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for ob in parts:
        ob.select_set(True)
    path = os.path.join(B.OUT_DIR, "pedestrian_parts.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True,
                              export_apply=True, export_materials="EXPORT")
    tris = sum(len(ob.data.polygons) for ob in parts)
    print(f"NNP exported {path} ({os.path.getsize(path) // 1024} KB, {len(parts)} parts, ~{tris} faces)")

    lineup()
    for ob in parts:
        ob.hide_render = True  # the exported originals sit at the origin; only the lineup copies render
    B.setup_render(preview)
    cam = bpy.context.scene.camera
    cam.location = (0.0, -9.0, 1.25)
    bpy.data.objects["target"].location = (0, 0, 0.88)
    cam.data.lens = 38
    bpy.context.scene.render.resolution_x = 1400 if not preview else 900
    bpy.context.scene.render.resolution_y = 560 if not preview else 360
    bpy.data.objects["_preview_floor"].scale = (3, 3, 1)
    B.RENDER_DIR_OVERRIDE = None
    os.makedirs(B.RENDER_DIR, exist_ok=True)
    bpy.context.scene.render.filepath = os.path.join(B.RENDER_DIR, "pedestrians.png")
    bpy.ops.render.render(write_still=True)
    print("NNP rendered pedestrians.png")


main()
