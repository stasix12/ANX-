"""Split clamp ring for a 6 mm power cable, ABS, for the cable gland of make_gland_7mm.py (same body and cap).
It replaces the two wedge halves: one piece, tapered outside like the cap's inner cone, a 4.5 mm slit, and a thin
hinge notch opposite the slit so the ring closes without cracking. Screwing the cap down closes it onto the cable.
Free ring: bore 6.6 (the cable slides in), two grip ridges 6.2; closed by the cone up to 1.4 mm -> ridges 4.8.
Prints standing on its wide end, no supports.  Run:  python3 make_clamp_ring_6mm.py  ->  gland6_clamp_ring.stl"""
import numpy as np
from manifold3d import Manifold
import make_gland_7mm as g                     # cap cone dimensions
from make_box import cyl, export

CABLE_D = 6.0
BORE, RIDGE_D = CABLE_D + 0.6, CABLE_D + 0.2   # free ring: slides onto the cable
SQUEEZE = 1.4                                   # diameter the cap closes the ring by, with the cap tight
SLIT = 4.5                                      # > pi * SQUEEZE: the slit never closes fully, so the cable takes the load
HINGE = 1.5                                     # material left behind the notch opposite the slit
L = g.WEDGE_L
D0 = g.WEDGE_D0 + 2*g.CONE_GAP + SQUEEZE        # free outside: the cap cone + the squeeze
D1 = g.WEDGE_D1 + 2*g.CONE_GAP + SQUEEZE
SEG = 96

def make_ring():
    r = Manifold.cylinder(L, D0/2, D1/2, SEG) - cyl(BORE/2, -1, L+1)
    for zr in (L*0.3, L*0.7):                                                  # two grip ridges, 45 deg flanks
        h = (BORE - RIDGE_D)/2
        r += (Manifold.cylinder(h, BORE/2, RIDGE_D/2, SEG).translate([0, 0, zr-h]) +
              Manifold.cylinder(h, RIDGE_D/2, BORE/2, SEG).translate([0, 0, zr])) - cyl(RIDGE_D/2, zr-h-1, zr+h+1)
    r -= Manifold.cube([SLIT, 20, L+2]).translate([-SLIT/2, 0, -1])            # the slit (+y side)
    r_hinge = BORE/2 + HINGE                                                   # hinge notch opposite (-y), V-shaped from outside
    notch = Manifold.cube([2.0, 20, L+2]).translate([-1.0, -20 - r_hinge, -1])
    r -= notch
    r -= Manifold.cylinder(0.5, D0/2+1, D0/2-0.5, SEG).translate([0, 0, -0.01]) - cyl(D0/2-1.0, -1, 1)   # chamfer the outer bed edge only
    return r

if __name__ == '__main__':
    export(make_ring(), 'gland6_clamp_ring.stl')
