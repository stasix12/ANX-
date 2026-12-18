# Can the frame be hooked in narrow end first? Tilt about the narrow end (wide end up by angle th) and shift along the window (d, + = toward the wide end);
# report the overlap with the head near the narrow end (3 bumps there) and elsewhere.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
FR=sys.argv[1]; D=pickle.load(open('bm/pocket_op.pkl','rb')); H=LM(trimesh.load('bm/head70_seat_op.stl')); F=LM(trimesh.load(FR))
b=np.array(F.bounding_box()); yn=b[1]; Z0=b[2]
near=mf.Manifold.cube([80,30,12]).translate([-40,yn-4,0]); Hn=H^near; Hr=H-near
print(FR,'| narrow end y %.2f, frame bottom %.2f'%(yn,Z0))
for th in (0,1,2,3,4,6,8):
    row=[]
    for d in (0.0,0.3,0.6,1.0,1.5,2.0):
        P=F.translate([0,-yn,-Z0]).rotate([th,0,0]).translate([0,yn+d,Z0])
        row.append('%.1f/%.1f'%((P^Hn).volume(),(P^Hr).volume()))
    print('  tilt %d deg: overlap narrow-end zone / rest, for shift 0, 0.3, 0.6, 1.0, 1.5, 2.0 mm: '%th+'  '.join(row))
