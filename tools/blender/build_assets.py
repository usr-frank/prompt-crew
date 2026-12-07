"""Headless Blender asset builder for prompt-crew.

Run (via npm run assets):
  Blender -b --factory-startup -P tools/blender/build_assets.py -- [--preview] [--only NAME]

Builds every asset in ASSETS procedurally, exports each as GLB to public/models/<name>.glb
(meters, +Y up, Principled BSDF materials only, so Three.js loads them as-is) and renders a PNG
preview to tools/blender/renders/<name>.png.
"""
import math
import os
import sys

import bmesh
import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "public", "models")
RENDER_DIR = os.path.join(ROOT, "tools", "blender", "renders")

# name -> (base colour, roughness, metallic, emission colour or None, emission strength)
MATERIALS = {
    "body_red": ((0.80, 0.07, 0.10, 1), 0.35, 0.6, None, 0),
    "dark_metal": ((0.05, 0.055, 0.065, 1), 0.4, 0.8, None, 0),
    "glass": ((0.03, 0.05, 0.07, 1), 0.1, 0.9, None, 0),
    "neon_cyan": ((0.05, 0.9, 1.0, 1), 0.4, 0.0, (0.05, 0.9, 1.0, 1), 6.0),
    "neon_magenta": ((1.0, 0.1, 0.7, 1), 0.4, 0.0, (1.0, 0.1, 0.7, 1), 6.0),
    "headlight": ((1.0, 0.95, 0.85, 1), 0.3, 0.0, (1.0, 0.95, 0.85, 1), 8.0),
    "tyre": ((0.02, 0.02, 0.022, 1), 0.9, 0.0, None, 0),
}


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    only = argv[argv.index("--only") + 1] if "--only" in argv else None
    return "--preview" in argv, only


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    base, rough, metal, emit, strength = MATERIALS[name]
    mat = bpy.data.materials.new(name)  # Blender 5: node tree already exists, don't set use_nodes
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = base
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit:
        bsdf.inputs["Emission Color"].default_value = emit
        bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def box(name, size, loc, mat, bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    ob = bpy.context.active_object
    ob.name = name
    ob.scale = size
    bpy.ops.object.transform_apply(scale=True)
    if bevel:
        m = ob.modifiers.new("bevel", "BEVEL")
        m.width = bevel
        m.segments = 3
        bpy.ops.object.modifier_apply(modifier="bevel")
    ob.data.materials.append(material(mat))
    bpy.ops.object.shade_smooth()
    return ob


def wheel(name, loc):
    bpy.ops.mesh.primitive_cylinder_add(radius=0.36, depth=0.28, location=loc, rotation=(0, math.radians(90), 0))
    ob = bpy.context.active_object
    ob.name = name
    ob.data.materials.append(material("tyre"))
    bpy.ops.object.shade_smooth()
    return ob


def build_getaway_car():
    """Chunky low-slung getaway car. Length along +Z (matches the game's Car), 4.3 m long."""
    parts = [
        box("body", (2.0, 0.7, 4.3), (0, 0.62, 0), "body_red", bevel=0.12),
        box("cabin", (1.72, 0.62, 2.2), (0, 1.27, -0.25), "glass", bevel=0.14),
        box("spoiler", (1.7, 0.08, 0.5), (0, 1.12, -1.95), "dark_metal", bevel=0.02),
        box("underglow_l", (0.06, 0.06, 3.4), (-1.02, 0.3, 0), "neon_cyan"),
        box("underglow_r", (0.06, 0.06, 3.4), (1.02, 0.3, 0), "neon_cyan"),
        box("tail_bar", (1.5, 0.08, 0.05), (0, 0.78, -2.16), "neon_magenta"),
        box("head_l", (0.42, 0.16, 0.06), (-0.62, 0.72, 2.16), "headlight"),
        box("head_r", (0.42, 0.16, 0.06), (0.62, 0.72, 2.16), "headlight"),
    ]
    for i, (x, z) in enumerate([(-0.92, 1.35), (0.92, 1.35), (-0.92, -1.35), (0.92, -1.35)]):
        parts.append(wheel(f"wheel_{i}", (x, 0.36, z)))
    return parts


ASSETS = {"getaway_car": build_getaway_car}


def setup_render(preview):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = True
    scene.cycles.device = "GPU"
    scene.cycles.samples = 24 if preview else 128
    scene.cycles.use_denoising = True
    scale = 0.5 if preview else 1.0
    scene.render.resolution_x = int(1280 * scale)
    scene.render.resolution_y = int(720 * scale)
    scene.render.film_transparent = False
    world = bpy.data.worlds.new("dusk")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.03, 0.04, 0.09, 1)
    bg.inputs["Strength"].default_value = 1.0
    scene.world = world

    ground = bpy.data.objects.new("floor", bpy.data.meshes.new("floor"))
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=12)
    bm.to_mesh(ground.data)
    bm.free()
    ground.data.materials.append(material("dark_metal"))
    ground.name = "_preview_floor"
    scene.collection.objects.link(ground)

    def light(name, kind, energy, loc, color):
        data = bpy.data.lights.new(name, kind)
        data.energy = energy
        data.color = color
        ob = bpy.data.objects.new(name, data)
        ob.location = loc
        scene.collection.objects.link(ob)

    light("key", "AREA", 900, (-5, -4, 6), (1.0, 0.7, 0.5))
    light("rim", "AREA", 700, (5, 5, 4), (0.4, 0.6, 1.0))

    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = 50
    cam = bpy.data.objects.new("cam", cam_data)
    cam.location = (6.2, -6.8, 3.6)
    scene.collection.objects.link(cam)
    target = bpy.data.objects.new("target", None)
    target.location = (0, 0, 0.7)
    scene.collection.objects.link(target)
    track = cam.constraints.new("TRACK_TO")
    track.target = target
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"
    scene.camera = cam


def to_blender_space(parts):
    """Game space is +Y up, car forward +Z. Blender is +Z up, so build in game axes and rotate once.

    Parts are authored with game axes (x right, y up, z forward). Rotate the whole group
    +90 deg about X so game-up becomes Blender-up for lighting/preview; the GLB exporter's
    +Y-up conversion then restores the original game orientation on export.
    """
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    ob = bpy.context.active_object
    ob.rotation_euler = (math.radians(90), 0, 0)
    bpy.ops.object.transform_apply(rotation=True)
    return ob


def export_glb(name, ob):
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    path = os.path.join(OUT_DIR, f"{name}.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True,
                              export_apply=True, export_materials="EXPORT")
    print(f"NNP exported {path} ({os.path.getsize(path) // 1024} KB)")


def render(name, preview):
    os.makedirs(RENDER_DIR, exist_ok=True)
    path = os.path.join(RENDER_DIR, f"{name}.png")
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print(f"NNP rendered {path}")


def main():
    preview, only = args()
    for name, builder in ASSETS.items():
        if only and name != only:
            continue
        reset()
        ob = to_blender_space(builder())
        ob.name = name
        # Authoring above puts the +Y-up car in Blender's Z-up; export first, then stage and render.
        export_glb(name, ob)
        setup_render(preview)
        render(name, preview)


if __name__ == "__main__":
    main()
