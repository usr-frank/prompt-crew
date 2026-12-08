"""Headless Blender builder for the modular street kit (public/models/street_kit.glb).

Run: npm run assets:street   (add `-- --preview` for a fast render)

Every kit piece is authored in game axes (+Y up, +Z = "toward the street" / forward, meters) with its
origin where the game places it (base centre, or the wall mount point for facade pieces). Each piece is
exported as one object PER MATERIAL named `<piece>__<material>`, so the game can turn every
(piece, material) pair into a single InstancedMesh: dozens of lamps, trees and signs cost a handful of
draw calls and still cast real shadows.

Material names matter to the game (world/StreetKit.ts):
  kit_glow_lamp  -> lamp light (scales with night), kit_neon / kit_band / kit_beacon -> neon (tinted per
  instance where noted, brightens at night); everything else stays a lit PBR material.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
import build_assets as B  # noqa: E402  (reset, material, setup_render, paths)

MATS = {
    "kit_iron": ((0.030, 0.032, 0.040, 1), 0.5, 0.7, None, 0),
    "kit_steel": ((0.50, 0.53, 0.58, 1), 0.35, 0.85, None, 0),
    # Fire escapes: painted steel, light enough to read against dark facades.
    "kit_escape": ((0.30, 0.32, 0.38, 1), 0.45, 0.6, None, 0),
    "kit_concrete": ((0.42, 0.43, 0.46, 1), 0.9, 0.0, None, 0),
    "kit_soil": ((0.06, 0.045, 0.035, 1), 1.0, 0.0, None, 0),
    "kit_bark": ((0.16, 0.10, 0.07, 1), 0.9, 0.0, None, 0),
    "kit_leaf": ((0.10, 0.42, 0.36, 1), 0.75, 0.0, None, 0),
    "kit_leaf_light": ((0.20, 0.58, 0.42, 1), 0.75, 0.0, None, 0),
    "kit_wood": ((0.35, 0.20, 0.10, 1), 0.8, 0.0, None, 0),
    "kit_panel": ((0.04, 0.045, 0.06, 1), 0.4, 0.3, None, 0),
    "kit_hvac": ((0.55, 0.58, 0.62, 1), 0.5, 0.5, None, 0),
    "kit_grille": ((0.02, 0.02, 0.025, 1), 0.6, 0.4, None, 0),
    "kit_glow_lamp": ((1.0, 0.85, 0.6, 1), 0.3, 0.0, (1.0, 0.85, 0.6, 1), 8.0),
    "kit_neon": ((1.0, 1.0, 1.0, 1), 0.3, 0.0, (0.2, 0.9, 1.0, 1), 6.0),
    "kit_band": ((1.0, 0.7, 0.2, 1), 0.3, 0.0, (1.0, 0.6, 0.15, 1), 2.0),
    "kit_beacon": ((1.0, 0.1, 0.1, 1), 0.3, 0.0, (1.0, 0.1, 0.1, 1), 8.0),
}
B.MATERIALS.update(MATS)

# Materials whose faces stay flat-shaded (faceted low-poly look).
FLAT = {"kit_leaf", "kit_leaf_light", "kit_concrete", "kit_soil"}

ROT_Z_TO_Y = Matrix.Rotation(-math.pi / 2, 4, "X")  # bmesh primitives are built along Z


class Part:
    """Collects geometry per material for one kit piece."""

    def __init__(self, name):
        self.name = name
        self.bms = {}

    def bm(self, mat):
        if mat not in self.bms:
            self.bms[mat] = bmesh.new()
        return self.bms[mat]

    # --- primitives (game axes, sizes are full extents) -------------------------------------
    def box(self, mat, center, size, rot=None):
        bm = self.bm(mat)
        res = bmesh.ops.create_cube(bm, size=1.0)
        m = Matrix.Diagonal((*size, 1.0))
        if rot is not None:
            m = rot.to_4x4() @ m
        m = Matrix.Translation(Vector(center)) @ m
        bmesh.ops.transform(bm, matrix=m, verts=res["verts"])

    def beam(self, mat, a, b, thick):
        """Square beam from point a to point b."""
        a, b = Vector(a), Vector(b)
        d = b - a
        length = d.length
        rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix()
        self.box(mat, (a + b) / 2, (thick, thick, length), rot)

    def cyl(self, mat, base, r1, r2, h, segs=12, axis="y"):
        """Cylinder/cone standing on `base` (axis y), or lying along x/z centred on `base`."""
        bm = self.bm(mat)
        res = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=h)
        if axis == "y":
            m = Matrix.Translation(Vector(base) + Vector((0, h / 2, 0))) @ ROT_Z_TO_Y
        elif axis == "x":
            m = Matrix.Translation(Vector(base)) @ Matrix.Rotation(math.pi / 2, 4, "Y")
        else:
            m = Matrix.Translation(Vector(base))
        bmesh.ops.transform(bm, matrix=m, verts=res["verts"])

    def ico(self, mat, center, radius, scale=(1, 1, 1), subdiv=1):
        bm = self.bm(mat)
        res = bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=radius)
        m = Matrix.Translation(Vector(center)) @ Matrix.Diagonal((*scale, 1.0))
        bmesh.ops.transform(bm, matrix=m, verts=res["verts"])

    # --- output ---------------------------------------------------------------------------------
    def build(self):
        objs = []
        for mat, bm in self.bms.items():
            name = f"{self.name}__{mat}"
            mesh = bpy.data.meshes.new(name)
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
            bm.to_mesh(mesh)
            bm.free()
            mesh.polygons.foreach_set("use_smooth", [mat not in FLAT] * len(mesh.polygons))
            mesh.materials.append(B.material(mat))
            ob = bpy.data.objects.new(name, mesh)
            bpy.context.scene.collection.objects.link(ob)
            objs.append(ob)
        return objs


# ------------------------------------------------------------------------------------------------
# Kit pieces

def street_lamp():
    """Slim modern lamp, 6.4 m. Arm reaches toward +Z (the road)."""
    p = Part("lamp")
    p.cyl("kit_concrete", (0, 0, 0), 0.26, 0.22, 0.32, segs=8)
    p.cyl("kit_iron", (0, 0.32, 0), 0.10, 0.065, 5.9, segs=10)
    p.cyl("kit_neon", (0, 2.4, 0), 0.085, 0.085, 0.12, segs=10)  # accent ring, tinted per lamp
    p.beam("kit_iron", (0, 6.1, -0.05), (0, 6.32, 1.75), 0.09)
    p.box("kit_iron", (0, 6.28, 1.62), (0.36, 0.12, 0.62))
    p.box("kit_glow_lamp", (0, 6.21, 1.62), (0.28, 0.03, 0.52))
    return p


def bollard():
    p = Part("bollard")
    p.cyl("kit_steel", (0, 0, 0), 0.13, 0.13, 0.86, segs=12)
    p.ico("kit_steel", (0, 0.86, 0), 0.13, scale=(1, 0.55, 1), subdiv=2)
    p.cyl("kit_band", (0, 0.66, 0), 0.136, 0.136, 0.07, segs=12)
    return p


def street_tree():
    """Planter box + faceted low-poly canopy (keeps the sidewalk readable under it)."""
    p = Part("tree")
    p.box("kit_concrete", (0, 0.22, 0), (1.3, 0.44, 1.3))
    p.box("kit_soil", (0, 0.45, 0), (1.12, 0.04, 1.12))
    p.cyl("kit_bark", (0, 0.4, 0), 0.13, 0.08, 2.9, segs=7)
    p.beam("kit_bark", (0, 2.4, 0), (0.55, 3.1, 0.2), 0.08)
    p.beam("kit_bark", (0, 2.6, 0), (-0.45, 3.3, -0.25), 0.07)
    p.ico("kit_leaf", (0.1, 3.7, 0), 1.25, scale=(1.1, 0.85, 1.05))
    p.ico("kit_leaf_light", (0.65, 3.35, 0.35), 0.8, scale=(1, 0.85, 1))
    p.ico("kit_leaf", (-0.6, 3.45, -0.3), 0.85, scale=(1, 0.8, 1))
    p.ico("kit_leaf_light", (-0.1, 4.35, 0.15), 0.7, scale=(1, 0.8, 1))
    return p


def blade_sign():
    """Projecting neon blade sign. Origin on the wall; the blade sticks out along +Z, 3.2 m tall."""
    p = Part("sign")
    for y in (-1.1, 1.1):
        p.box("kit_iron", (0, y, 0.25), (0.08, 0.08, 0.5))
    p.box("kit_panel", (0, 0, 1.05), (0.16, 3.2, 1.1))
    # Neon outline + three glyph bars on both faces (tinted per instance in the game).
    for side in (-1, 1):
        x = side * 0.1
        p.box("kit_neon", (x, 1.52, 1.05), (0.04, 0.06, 1.0))
        p.box("kit_neon", (x, -1.52, 1.05), (0.04, 0.06, 1.0))
        p.box("kit_neon", (x, 0, 0.55), (0.04, 3.1, 0.06))
        p.box("kit_neon", (x, 0, 1.55), (0.04, 3.1, 0.06))
        for i, y in enumerate((0.85, 0.0, -0.85)):
            p.box("kit_neon", (x, y, 1.05 + (0.12 if i == 1 else 0)), (0.04, 0.07, 0.55 if i != 1 else 0.35))
    # Top cap catches the key light and reads from above.
    p.box("kit_iron", (0, 1.64, 1.05), (0.22, 0.06, 1.16))
    return p


def ac_unit():
    p = Part("ac")
    p.box("kit_hvac", (0, 0.45, 0), (1.4, 0.9, 1.0))
    p.cyl("kit_grille", (0.25, 0.9, 0), 0.34, 0.34, 0.03, segs=14)
    p.cyl("kit_steel", (0.25, 0.93, 0), 0.07, 0.07, 0.03, segs=8)
    for i in range(5):
        p.box("kit_grille", (-0.69, 0.25 + i * 0.12, 0), (0.03, 0.04, 0.8))
    p.box("kit_iron", (0, 0.03, 0), (1.5, 0.06, 1.1))
    return p


def water_tank():
    """Classic rooftop timber tank on a steel stand, ~3.9 m."""
    p = Part("tank")
    for x in (-0.7, 0.7):
        for z in (-0.7, 0.7):
            p.box("kit_iron", (x, 0.6, z), (0.12, 1.2, 0.12))
    p.beam("kit_iron", (-0.7, 0.2, -0.7), (0.7, 1.1, -0.7), 0.06)
    p.beam("kit_iron", (-0.7, 1.1, 0.7), (0.7, 0.2, 0.7), 0.06)
    p.beam("kit_iron", (-0.7, 0.2, 0.7), (-0.7, 1.1, -0.7), 0.06)
    p.beam("kit_iron", (0.7, 1.1, 0.7), (0.7, 0.2, -0.7), 0.06)
    p.box("kit_iron", (0, 1.24, 0), (1.7, 0.08, 1.7))
    p.cyl("kit_wood", (0, 1.28, 0), 1.0, 0.95, 1.9, segs=16)
    for y in (1.6, 2.4, 3.0):
        p.cyl("kit_iron", (0, y, 0), 1.02 - (y - 1.6) * 0.02, 1.02 - (y - 1.6) * 0.02, 0.05, segs=16)
    p.cyl("kit_panel", (0, 3.18, 0), 1.05, 0.12, 0.65, segs=16)
    return p


def antenna():
    p = Part("antenna")
    p.box("kit_iron", (0, 0.1, 0), (0.6, 0.2, 0.6))
    p.cyl("kit_steel", (0, 0.2, 0), 0.05, 0.03, 4.4, segs=6)
    for y, w in ((1.8, 1.4), (2.7, 1.0), (3.5, 0.7)):
        p.box("kit_steel", (0, y, 0), (w, 0.04, 0.04))
    p.ico("kit_beacon", (0, 4.65, 0), 0.09, subdiv=1)
    return p


def vent():
    p = Part("vent")
    p.cyl("kit_hvac", (0, 0, 0), 0.32, 0.32, 1.1, segs=12)
    p.cyl("kit_iron", (0, 1.2, 0), 0.48, 0.48, 0.06, segs=12)
    for a in range(4):
        ang = a * math.pi / 2
        p.box("kit_iron", (math.cos(ang) * 0.3, 1.15, math.sin(ang) * 0.3), (0.04, 0.12, 0.04))
    return p


def fire_escape():
    """One floor (4 m) of fire escape, 3.6 m wide, protruding 1.25 m from the wall (+Z).
    Stack modules every 4 m. Origin: wall, centre of the module, at its platform level."""
    p = Part("escape")
    w, depth = 3.6, 1.25
    p.box("kit_escape", (0, 0, depth / 2), (w, 0.06, depth))
    for x in (-w / 2 + 0.05, w / 2 - 0.05):  # side rails
        p.box("kit_escape", (x, 0.5, depth / 2), (0.05, 1.0, 0.05 * 0 + depth))
    p.box("kit_escape", (0, 1.0, depth - 0.03), (w, 0.05, 0.05))  # front top rail
    p.box("kit_escape", (0, 0.5, depth - 0.03), (w, 0.04, 0.04))  # mid rail
    for i in range(10):
        x = -w / 2 + 0.2 + i * (w - 0.4) / 9
        p.box("kit_escape", (x, 0.5, depth - 0.03), (0.03, 1.0, 0.03))
    # Brackets back to the wall.
    for x in (-w / 2 + 0.3, w / 2 - 0.3):
        p.beam("kit_escape", (x, -0.9, 0.02), (x, -0.02, depth - 0.1), 0.06)
    # Stair up to the next floor: stringers and treads, inside the railing.
    x0, x1 = -w / 2 + 0.5, w / 2 - 0.5
    z = depth * 0.5
    p.beam("kit_escape", (x0, 0.05, z - 0.32), (x1, 4.0, z - 0.32), 0.06)
    p.beam("kit_escape", (x0, 0.05, z + 0.32), (x1, 4.0, z + 0.32), 0.06)
    steps = 12
    for i in range(1, steps):
        t = i / steps
        p.box("kit_escape", (x0 + (x1 - x0) * t, 0.05 + 3.95 * t, z), (0.18, 0.03, 0.62))
    return p


def bench():
    p = Part("bench")
    for x in (-0.75, 0.75):
        p.box("kit_iron", (x, 0.22, 0), (0.08, 0.44, 0.5))
        p.box("kit_iron", (x, 0.62, -0.22), (0.08, 0.4, 0.06))
    for i in range(3):
        p.box("kit_wood", (0, 0.46, -0.16 + i * 0.16), (1.8, 0.05, 0.12))
    for i in range(2):
        p.box("kit_wood", (0, 0.7 + i * 0.16, -0.25), (1.8, 0.11, 0.04))
    return p


PIECES = [street_lamp, bollard, street_tree, blade_sign, ac_unit, water_tank, antenna, vent, fire_escape, bench]


def to_blender_space(objs):
    """Game axes -> Blender Z-up: one +90 deg X rotation, undone by the glTF exporter's Y-up conversion."""
    bpy.ops.object.select_all(action="DESELECT")
    for ob in objs:
        ob.select_set(True)
        ob.rotation_euler = (math.radians(90), 0, 0)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.transform_apply(rotation=True)


# ------------------------------------------------------------------------------------------------
# Preview: the kit laid out on a strip of pavement (not exported)

LAYOUT = {  # piece -> (x, y) in Blender ground plane, z rotation
    "lamp": ((-7.5, 0.0), 0),
    "bollard": ((-5.6, -1.2), 0),
    "tree": ((-4.0, 0.0), 0),
    "bench": ((-2.0, -1.0), 0),
    "sign": ((-0.4, 0.4), -90),
    "ac": ((1.4, 0.0), 0),
    "tank": ((3.6, 0.2), 0),
    "antenna": ((5.6, 0.0), 0),
    "vent": ((6.8, -0.8), 0),
    "escape": ((9.4, 0.8), 0),
}


def preview_layout(objs):
    for ob in objs:
        piece = ob.name.split("__")[0]
        (x, y), rz = LAYOUT[piece]
        copy = bpy.data.objects.new(f"pv_{ob.name}", ob.data)
        copy.location = (x, y, 2.4 if piece == "sign" else (4.0 if piece == "escape" else 0))
        copy.rotation_euler = (0, 0, math.radians(rz))
        bpy.context.scene.collection.objects.link(copy)
    # Back wall for the facade pieces.
    bpy.ops.mesh.primitive_cube_add(size=1, location=(4.5, 1.0, 4.0))
    wall = bpy.context.active_object
    wall.scale = (12, 0.4, 8)
    wall.data.materials.append(B.material("kit_panel"))
    wall.name = "_preview_wall"


def main():
    preview, _ = B.args()
    B.reset()
    objs = []
    for fn in PIECES:
        objs += fn().build()
    to_blender_space(objs)

    os.makedirs(B.OUT_DIR, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for ob in objs:
        ob.select_set(True)
    path = os.path.join(B.OUT_DIR, "street_kit.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True,
                              export_apply=True, export_materials="EXPORT")
    faces = sum(len(ob.data.polygons) for ob in objs)
    print(f"KIT exported {path} ({os.path.getsize(path) // 1024} KB, {len(objs)} meshes, ~{faces} faces)")

    preview_layout(objs)
    for ob in objs:
        ob.hide_render = True
    B.setup_render(preview)
    scene = bpy.context.scene
    cam = scene.camera
    cam.location = (1.0, -19.0, 9.5)
    bpy.data.objects["target"].location = (1.0, 0.5, 2.0)
    cam.data.lens = 34
    scene.render.resolution_x = 1600 if not preview else 960
    scene.render.resolution_y = 700 if not preview else 420
    bpy.data.objects["_preview_floor"].scale = (2.2, 1.2, 1)
    for name, loc, energy in (("key", (-6, -8, 12), 2200), ("rim", (8, 6, 7), 1200)):
        ob = bpy.data.objects[name]
        ob.location = loc
        ob.data.energy = energy
        ob.data.size = 6
    os.makedirs(B.RENDER_DIR, exist_ok=True)
    scene.render.filepath = os.path.join(B.RENDER_DIR, "street_kit.png")
    bpy.ops.render.render(write_still=True)
    print("KIT rendered street_kit.png")


main()
