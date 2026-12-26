"""Water quick-connector adapter for the 16.5 mm water hole of the frame (מסגרת.3mf): same idea as make_qd_adapter.py,
sized for the small hole. The hole: 16.5 mm through 3.5 mm of wall, then a 26 mm recess 3.5 mm deep on the inside.
Head (outside the wall): round, 17 mm hex socket the connector sits in, so it cannot turn. Tube: 16 mm thread through the
hole, 10.5 mm bore for the connector's tail / the water. Ring: 22 AF nut from inside, it sits in the 26 mm recess.
Thread profile from ../shurflo_box/make_gland.py.  Parts: qd16_body, qd16_nut (PETG/ASA, no supports).
Run:  python3 make_qd_adapter_16.py"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'shurflo_box'))
import numpy as np
from manifold3d import Manifold, CrossSection
from make_gland import thread, hexagon, CLEAR, ECC, SEG
from make_box import cyl, export

HEX_AF = 17.0 + 0.3               # connector hex 17 mm across flats (caliper jaws on two flats) + 0.15 per side
SOCKET_D = 10.0                   # hex socket depth in the head
HEAD_D = 27.0                     # round head outside the wall
HEAD_T = SOCKET_D + 2.0           # socket + 2 mm floor against the wall face
R_T = 8.0 - ECC                   # thread max OD 16.0 in the 16.5 hole
BORE = 10.5                       # through the tube
THREAD_L = 13.0                   # 3.5 mm wall to the recess floor + 7 mm nut + spare
NUT_AF, NUT_T = 22.0, 7.0         # 25.4 across corners: fits the 26 mm recess, 3.5 mm stands out for a wrench

def hex_prism(af, z0, z1, extra=0.0):
    return CrossSection.circle((af + 2*extra)/np.sqrt(3), 6).extrude(z1-z0).translate([0, 0, z0])

def make_body():                  # modelled head down: head z = 0..HEAD_T (prints on the socket face), tube up
    b = Manifold.cylinder(1.0, HEAD_D/2-1.0, HEAD_D/2, SEG) + cyl(HEAD_D/2, 0.99, HEAD_T-0.79) + \
        Manifold.cylinder(0.8, HEAD_D/2, HEAD_D/2-0.8, SEG).translate([0, 0, HEAD_T-0.8])
    for k in range(6):                                                                      # finger flats on the head
        b -= cyl(3.0, 1.5, HEAD_T-1.5, HEAD_D/2+2.0, 0).rotate([0, 0, 30+60*k])
    b += thread(R_T, THREAD_L).translate([0, 0, HEAD_T-0.01])
    b -= Manifold.cylinder(1.0, R_T+ECC+1, R_T+ECC-0.6, SEG).translate([0, 0, HEAD_T+THREAD_L-0.99])   # thread lead-in
    b -= hex_prism(HEX_AF, -1, SOCKET_D)                                                    # 17 mm hex socket
    b -= Manifold.cylinder(0.8, HEX_AF/np.sqrt(3)+0.8, HEX_AF/np.sqrt(3), 6).translate([0, 0, -0.01])
    b -= cyl(BORE/2, -1, HEAD_T+THREAD_L+1)
    return b

def make_nut():
    n = hexagon(NUT_AF, NUT_T)
    n -= thread(R_T, NUT_T+2, extra=CLEAR).translate([0, 0, -1])
    for z0, up in ((-0.01, True), (NUT_T-0.99, False)):
        a, b = (R_T+ECC+CLEAR+1.0, R_T+ECC+CLEAR) if up else (R_T+ECC+CLEAR, R_T+ECC+CLEAR+1.0)
        n -= Manifold.cylinder(1.0, a, b, SEG).translate([0, 0, z0])
    return n

if __name__ == '__main__':
    export(make_body(), 'qd16_body.stl')
    export(make_nut(), 'qd16_nut.stl')
