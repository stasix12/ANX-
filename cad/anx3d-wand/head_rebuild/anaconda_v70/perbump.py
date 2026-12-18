import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
FR=sys.argv[1]
D=pickle.load(open('bm/pocket_op.pkl','rb')); H=LM(trimesh.load('bm/head70_seat_op.stl')); F=LM(trimesh.load(FR))
bxy=np.array(D['bump_xy']); names=['wide end L','wide end R','straight R (near wide)','straight R','slanted R','slanted R (near narrow)','narrow end','slanted L (near narrow)','slanted L','straight L','straight L (near wide)']
print('frame',FR)
for i,(p,nm) in enumerate(zip(bxy,names)):
    box=mf.Manifold.cube([18,18,8]).translate([p[0]-9,p[1]-9,0]); Hb=H^box; Fb=F^box
    ov=[(dz,(Fb.translate([0,0,dz])^Hb).volume()) for dz in (-0.10,-0.05,0.0,0.05,0.10,0.15,0.20,0.30)]
    # free lift = largest dz with overlap < 0.03 mm3 ; preload = overlap at 0
    free=max([dz for dz,v in ov if v<0.03] or [-0.2])
    print('  %-26s at (%+5.1f,%+5.1f): seated overlap %.2f mm3 | overlap when lifted 0.05/0.10/0.20: %.2f / %.2f / %.2f | lifts freely up to %+.2f mm'%(nm,p[0],p[1],dict(ov)[0.0],dict(ov)[0.05],dict(ov)[0.10],dict(ov)[0.20],free))
