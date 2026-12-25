"""Renders qd_adapter_preview.png: the adapter in the 5 mm panel (half section, connector proxy) + the two parts."""
import os
os.environ.setdefault('PANEL_T', '5')
import numpy as np, trimesh
from PIL import Image, ImageDraw
from manifold3d import Manifold, Mesh, CrossSection
import render_anx3d as R
from make_qd_adapter import make_body, make_ring, DISC_T, RING_T, HEX_AF
from make_box import cyl

def man(p):
    t = trimesh.load(p); return Manifold(Mesh(np.asarray(t.vertices, np.float32), np.asarray(t.faces, np.uint32)))
def vf(m):
    x = m.to_mesh(); return np.asarray(x.vert_properties)[:, :3].astype(float), np.asarray(x.tri_verts)
def look(eye, at, f, w, h):
    d = np.array(at, float) - eye; d /= np.linalg.norm(d)
    r = np.cross(d, [0, 0, 1]); r /= np.linalg.norm(r); u = np.cross(r, d)
    Rm = np.stack([r, -u, d]); K = np.array([[f, 0, w/2], [0, f, h/2], [0, 0, 1]])
    return lambda V, ss: ((lambda c: ((c @ K.T)[:, :2]/(c @ K.T)[:, 2:3]*ss, c[:, 2]))((V - eye) @ Rm.T))

BX, BY, TOP = 29.3, 51.75, 6.5
body = make_body().rotate([180, 0, 0]).translate([BX, BY, TOP + DISC_T])
ring = make_ring().translate([BX, BY, -RING_T])
hexp = CrossSection.circle(17.0/np.sqrt(3), 6).extrude(18).translate([0, 0, -8])           # connector proxy: 17 hex,
conn = (hexp + cyl(10.5, 10, 26) + cyl(8.0, -30, -8)).translate([BX, BY, 0])                # stainless nose, brass tail
crop = Manifold.cube([90, 90, 40]).translate([BX-45, BY-45, -20])
panel = man('anx3d_panel_5mm_2color_body.stl') ^ crop
keep = Manifold.cube([300, 300, 300]).translate([BX-150, BY, -150])
W, H = 900, 760
e1 = np.array([BX-110, BY-150, 90.0])
sec = R.render({'black': vf(panel ^ keep), 'blue': vf(body ^ keep), 'silver': vf(ring ^ keep), 'chrome': vf(conn ^ keep)},
               look(e1, [BX, BY, 2], 1500, W, H), e1, W, H)
b2, r2 = make_body(), make_ring().translate([70, 0, 0])
e2 = np.array([35, -150, 110.0])
parts = R.render({'blue': vf(b2), 'silver': vf(r2)}, look(e2, [35, 0, 6], 900, W, H), e2, W, H)
sh = Image.new('RGB', (2*W, H+40), 'white'); sh.paste(sec, (0, 40)); sh.paste(parts, (W, 40)); d = ImageDraw.Draw(sh)
d.text((20, 12), 'Section: adapter (blue) through the 44 mm hole, flange on the frame, ring behind; connector hex in the 17 mm socket', fill=(0, 0, 0))
d.text((W+20, 12), 'Parts: body (flange on the bed, 17 mm hex socket) | clamp ring', fill=(0, 0, 0))
sh.save('qd_adapter_preview.png')
