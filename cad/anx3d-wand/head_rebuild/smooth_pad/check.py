import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
TAG,F0,F1=sys.argv[1:4]
D=pickle.load(open('eng/eng_%s.pkl'%TAG,'rb')); cx,cy,R,sg,zr=D['cx'],D['cy'],D['R'],D['sg'],D['zr']
def unroll(P):
    P=np.asarray(P,float); dx=sg*(P[:,0]-cx); dy=sg*(P[:,1]-cy); return np.c_[P[:,2],R*np.arctan2(dx,dy),np.hypot(dx,dy)]
box=mf.Manifold.cube([40,12,zr[1]-zr[0]+6]).translate([cx-20,(cy+13) if sg>0 else (cy-25),zr[0]-3])
CS=lambda Mm,w: mf.CrossSection([np.asarray(p) for p in Mm.slice(float(w)).to_polygons()])
U0=(LM(trimesh.load(F0))^box).refine_to_length(0.3).warp_batch(unroll); U1=(LM(trimesh.load(F1))^box).refine_to_length(0.3).warp_batch(unroll)
for dd in (0.45,0.30,0.15,0.06,0.02): print('  pad solid area %.2f below R: before %.1f -> after %.1f'%(dd,CS(U0,R-dd).area(),CS(U1,R-dd).area()))
Bb=CS(U0,R-0.06); Ba=CS(U1,R-0.06)
gaps=(Ba.offset(0.6,mf.JoinType.Round).offset(-0.6,mf.JoinType.Round))-Ba; gaps=gaps.offset(-0.01,mf.JoinType.Round); pcs=[q for q in gaps.decompose() if q.area()>0.005]
print('narrow gaps left in the pad surface: %d pieces, %.3f mm2'%(len(pcs),sum(q.area() for q in pcs)))
for q in sorted(pcs,key=lambda q:-q.area())[:6]: b=np.array(q.bounds()); print('   area %.3f at z %.1f..%.1f s %.1f..%.1f'%(q.area(),b[0],b[2],b[1],b[3]))
print('above the pad surface (R+0.01): before %.3f after %.3f mm2'%(CS(U0,R+0.01).area(),CS(U1,R+0.01).area()))
sh0=CS(U0,R-0.3)-CS(U0,R-0.06).offset(0.05,mf.JoinType.Round); sh1=CS(U1,R-0.3)-CS(U1,R-0.06).offset(0.05,mf.JoinType.Round); print('pad shoulder band (rounded edge, 0.06-0.30 below R): before %.1f after %.1f mm2'%(sh0.area(),sh1.area()))
pickle.dump(dict(Bb=[np.asarray(p) for p in Bb.to_polygons()],Ba=[np.asarray(p) for p in Ba.to_polygons()]),open('eng/chk_%s.pkl'%TAG,'wb'))
