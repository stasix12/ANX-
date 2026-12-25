"""Panel adapter for the water quick-connector (17 mm hex), through the 44 mm hole of the Santoemma ANX3D panel.
Body: front flange (rests on the blue square frame around the hole) + 43.4 mm thread through the hole, with a 17 mm
hex socket the full length, so the connector cannot turn. Ring: threads on from behind and clamps the body to the panel.
Grips a panel 5 - 9 mm thick at the hole (5 mm panel: 6.5 mm with the frame; 10 mm panel: 8 mm).
Thread profile from ../shurflo_box/make_gland.py.  Parts: qd_adapter_body, qd_adapter_ring (PETG/ASA, no supports).
Run:  python3 make_qd_adapter.py"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'shurflo_box'))
import numpy as np
from manifold3d import Manifold, CrossSection
from make_gland import thread, CLEAR, ECC, SEG
from make_box import cyl, export

HEX_AF = 17.0 + 0.3               # connector hex 17 mm across flats + 0.15 per side
HOLE = 44.0                       # panel hole
R_T = (HOLE - 0.6)/2 - ECC        # thread: max OD 43.4 -> 0.3 radial clearance in the hole
THREAD_L = 16.0                   # through the panel (max 9 mm) + ring (7 mm usable)
DISC_D, DISC_T = 52.0, 4.0        # front flange: sits on the flat of the blue frame (r 23.5 .. 25) and covers the hole
RING_D, RING_T = 56.0, 8.0        # clamp ring behind the panel

def hex_hole(af, z0, z1):
    return CrossSection.circle(af/np.sqrt(3), 6).extrude(z1-z0).translate([0, 0, z0])

def make_body():                  # front flange on the bed (z = 0..DISC_T), thread up
    b = Manifold.cylinder(1.0, DISC_D/2-1.0, DISC_D/2, SEG) + cyl(DISC_D/2, 0.99, DISC_T-0.99) + \
        Manifold.cylinder(1.0, DISC_D/2, DISC_D/2-1.0, SEG).translate([0, 0, DISC_T-1.0])        # chamfered rim
    b += thread(R_T, THREAD_L).translate([0, 0, DISC_T-0.01])
    b -= Manifold.cylinder(1.2, R_T+ECC+1, R_T+ECC-0.6, SEG).translate([0, 0, DISC_T+THREAD_L-1.19])   # thread lead-in
    b -= cyl(DISC_D/2+1, 1.6, 2.2) - cyl(DISC_D/2-0.6, 1.0, 3.0)                            # thin ring groove
    b -= hex_hole(HEX_AF, -1, DISC_T+THREAD_L+1)                                           # 17 mm hex socket
    b -= Manifold.cylinder(0.8, HEX_AF/np.sqrt(3)+0.8, HEX_AF/np.sqrt(3), 6).translate([0, 0, -0.01])  # chamfered socket mouth
    return b

def make_ring():                  # clamp ring: internal thread, 8 finger scallops, chamfers
    r = Manifold.cylinder(0.8, RING_D/2-0.8, RING_D/2, SEG) + cyl(RING_D/2, 0.79, RING_T-0.79) + \
        Manifold.cylinder(0.8, RING_D/2, RING_D/2-0.8, SEG).translate([0, 0, RING_T-0.8])
    for k in range(8):
        r -= cyl(4.0, -1, RING_T+1, RING_D/2+2.2, 0).rotate([0, 0, 22.5+45*k])
    r -= thread(R_T, RING_T+2, extra=CLEAR).translate([0, 0, -1])
    for z0, s in ((-0.01, 1), (RING_T-0.99, -1)):                                          # lead-in chamfers both sides
        r -= Manifold.cylinder(1.0, R_T+ECC+CLEAR+(1.0 if s > 0 else 0), R_T+ECC+CLEAR+(0 if s > 0 else 1.0), SEG).translate([0, 0, z0])
    return r

if __name__ == '__main__':
    export(make_body(), 'qd_adapter_body.stl')
    export(make_ring(), 'qd_adapter_ring.stl')
