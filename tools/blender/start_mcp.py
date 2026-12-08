"""Startup script for `launch_mcp.sh`: enable the MCP add-on and start its bridge server."""
import bpy


def _start():
    try:
        bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mcp")
        print("MCP bridge:", bpy.ops.blmcp.server_start())
    except Exception as ex:  # keep Blender usable even if the add-on is missing
        print("MCP bridge failed to start:", ex)
    return None  # run once


# Give the UI a moment to finish loading before starting the server.
bpy.app.timers.register(_start, first_interval=3.0)
