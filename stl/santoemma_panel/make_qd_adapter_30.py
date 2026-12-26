"""The make_qd_adapter.py adapter, sized for the 30.1 mm water hole of the front panel (פאנל_קדמי_מים_צד_ימין.3mf):
same body (front flange, thread through the hole, 17 mm hex socket the full length) and clamp ring.
The panel at the hole: 5 mm plate, flat on the front to ~35 mm diameter, flat back.
Run:  python3 make_qd_adapter_30.py   ->  qd30_adapter_body.stl, qd30_adapter_ring.stl"""
import make_qd_adapter as a
from make_box import export

a.HOLE = 30.1                     # measured in the panel file
a.R_T = (a.HOLE - 0.6)/2 - a.ECC  # thread max OD 29.5 -> 0.3 radial clearance in the hole
a.THREAD_L = 15.0                 # 5 mm plate + 8 mm ring + 2 mm spare
a.DISC_D = 34.0                   # front flange: inside the flat seat around the hole
a.RING_D = 42.0                   # clamp ring on the flat back: 2.5 mm from the box wall behind the panel

if __name__ == '__main__':
    export(a.make_body(), 'qd30_adapter_body.stl')
    export(a.make_ring(), 'qd30_adapter_ring.stl')
