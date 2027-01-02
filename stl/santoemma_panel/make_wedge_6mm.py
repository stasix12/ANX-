"""Two-piece split wedge for a 6 mm power cable, for the cable gland of make_gland_7mm.py (same body and cap).
Same outside cone as the 7-9 mm wedge halves; smaller bore and four grip ridges. Around a 6 mm cable each half stands
0.65 mm out; screwing the cap down pushes both halves onto the cable - 0.6 mm bite per side with the cap tight.
The halves never touch each other, so the load stays on the cable. Prints on the flat split face, no supports.
Run:  python3 make_wedge_6mm.py  ->  gland6_wedge_half.stl (print 2), gland6_wedge_plate.3mf / .stl"""
from manifold3d import Manifold
import make_gland_7mm as g
from make_box import cyl, export

CABLE_D = 6.0
RIDGE_D = CABLE_D - 1.3           # closed ridges 4.7 -> halves stand (6 - 4.7)/2 = 0.65 out on the cable
BORE = RIDGE_D + 0.6              # closed bore 5.3
RIDGES = (0.18, 0.39, 0.61, 0.82) # four grip ridges along the 12 mm wedge
SEG = 128

def make_wedge():                 # closed wedge, wide end at z = 0
    L = g.WEDGE_L
    w = Manifold.cylinder(L, g.WEDGE_D0/2, g.WEDGE_D1/2, SEG) - cyl(BORE/2, -1, L+1)
    h = (BORE - RIDGE_D)/2
    for f in RIDGES:
        zr = L*f
        w += (Manifold.cylinder(h, BORE/2, RIDGE_D/2, SEG).translate([0, 0, zr-h]) +
              Manifold.cylinder(h, RIDGE_D/2, BORE/2, SEG).translate([0, 0, zr])) - cyl(RIDGE_D/2, zr-h-1, zr+h+1)
    w -= Manifold.cylinder(0.6, g.WEDGE_D0/2+1, g.WEDGE_D0/2-0.4, SEG).translate([0, 0, -0.01]) - cyl(g.WEDGE_D0/2-1.0, -1, 1)
    return w

def make_half():                  # one half (y > 0), split face on the bed
    half = (make_wedge() ^ Manifold.cube([40, 20, 40]).translate([-20, 0, -5])).rotate([90, 0, 0])
    return half.translate([0, 0, -half.bounding_box()[2]])

if __name__ == '__main__':
    import trimesh
    export(make_half(), 'gland6_wedge_half.stl')
    m = trimesh.load('gland6_wedge_half.stl'); sc = trimesh.Scene(); parts = []
    for i, y in enumerate((-9.0, 9.0)):
        k = m.copy(); c = k.bounds.mean(0); k.apply_translation([-c[0], y-c[1], -k.bounds[0][2]])
        sc.add_geometry(k, node_name=f'gland6_wedge_half_{i+1}', geom_name=f'gland6_wedge_half_{i+1}'); parts.append(k)
    sc.export('gland6_wedge_plate.3mf'); trimesh.util.concatenate(parts).export('gland6_wedge_plate.stl')
