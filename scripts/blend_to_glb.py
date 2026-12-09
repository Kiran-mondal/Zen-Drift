"""Turn a .blend file into .glb pieces, from the command line.

Blender cannot run inside the build sandbox, so this script is the bridge: it
runs on the machine that has Blender, and produces the files the game can load.

    blender --background Mountain_Terrain_Rock_and_Tree.blend \
        --python scripts/blend_to_glb.py -- --out ./exports --max-mb 1.5

What it does
  - exports every top-level object as its own .glb, named after the object
  - skips empties, cameras and lights
  - reports triangles and weight for each piece, and says which ones are over
    the budget the game asks for (1 MB, 20,000 triangles)
  - with --one-file, exports the whole scene as a single .glb instead

Options after the `--`
  --out DIR        where the files go (default: ./exports)
  --max-mb N       flag anything heavier than N megabytes (default: 1.0)
  --max-tris N     flag anything with more triangles (default: 20000)
  --one-file       one .glb for the whole scene
  --apply-scale    apply object scale before export
"""

import argparse
import os
import sys

import bpy


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="blend_to_glb")
    parser.add_argument("--out", default="./exports")
    parser.add_argument("--max-mb", type=float, default=1.0)
    parser.add_argument("--max-tris", type=int, default=20000)
    parser.add_argument("--one-file", action="store_true")
    parser.add_argument("--apply-scale", action="store_true")
    return parser.parse_args(argv)


def triangles(obj) -> int:
    if obj.type != "MESH":
        return 0
    mesh = obj.data
    mesh.calc_loop_triangles()
    return len(mesh.loop_triangles)


def export(path: str, objects=None) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    if objects:
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=bool(objects),
        export_apply=True,
        export_yup=True,
    )


def main() -> int:
    args = parse_args()
    os.makedirs(args.out, exist_ok=True)

    if args.apply_scale:
        for obj in bpy.data.objects:
            obj.select_set(True)
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        bpy.ops.object.select_all(action="DESELECT")

    scene = bpy.context.scene
    meshes = [o for o in scene.objects if o.type == "MESH"]

    if not meshes:
        print("No mesh objects in this file.")
        return 1

    if args.one_file:
        name = os.path.splitext(os.path.basename(bpy.data.filepath))[0] or "scene"
        target = os.path.join(args.out, f"{name}.glb")
        export(target)
        size = os.path.getsize(target) / 1e6
        tris = sum(triangles(o) for o in meshes)
        flag = "  <-- over budget" if size > args.max_mb or tris > args.max_tris else ""
        print(f"{target}: {tris:,} triangles, {size:.2f} MB{flag}")
        return 0

    over = 0
    for obj in meshes:
        safe = "".join(c if c.isalnum() or c in "-_" else "-" for c in obj.name).strip("-")
        target = os.path.join(args.out, f"{safe or 'piece'}.glb")
        try:
            export(target, [obj])
        except Exception as exc:  # noqa: BLE001 - one bad object must not stop the rest
            print(f"{obj.name}: export failed - {exc}")
            continue
        if not os.path.exists(target):
            print(f"{obj.name}: nothing written")
            continue
        size = os.path.getsize(target) / 1e6
        tris = triangles(obj)
        flag = ""
        if size > args.max_mb or tris > args.max_tris:
            flag = "  <-- over budget"
            over += 1
        print(f"{safe}.glb: {tris:,} triangles, {size:.2f} MB{flag}")

    print(f"\nDone. {len(meshes)} pieces, {over} over budget.")
    print(f"Budget: {args.max_mb} MB, {args.max_tris:,} triangles per piece.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
