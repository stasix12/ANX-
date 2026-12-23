import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
ar=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])
# ---------- Anaconda support (seat frame of the Anaconda) ----------
M=LM(trimesh.load('up2/anaconda2.stl')); TT=np.load('up/T_aseat.npy')@np.load('up/T_face.npy')
parts=sorted(M.decompose(),key=lambda p:-p.volume())
main=parts[0].transform(TT[:3,:]); ring=parts[4].transform(TT[:3,:]); wall=parts[7].transform(TT[:3,:]); strip=parts[8].transform(TT[:3,:])
pegs=[p.transform(TT[:3,:]) for p in parts[9:] if (lambda b: b[1]>30 and b[4]<40 and b[5]<-4)(np.array(p.transform(TT[:3,:]).bounding_box())) and p.volume()<2]
body=main+ring+strip
tw=TM(wall); tb=TM(body)
# wall plane: PCA of wall vertices -> thickness
v=tw.vertices; c=v.mean(0); u,s,vt=np.linalg.svd(v-c,full_matrices=False); nrm=vt[2]; th=np.ptp((v-c)@nrm)
print('ANACONDA support wall: %.1f mm wide, thickness %.2f mm, plane normal (seat frame) %s'%(np.ptp(v[:,0]),th,nrm.round(3)))
pv=sum(p.volume() for p in pegs); pb=np.array(pegs[0].bounding_box())
pm=TM(pegs[0]).vertices; print('  pegs: %d, each %.2f mm3, size x %.2f, along the wall thickness %.2f, tall %.2f'%(len(pegs),pegs[0].volume(),np.ptp(pm[:,0]),np.ptp((pm-pm.mean(0))@nrm),np.ptp(pm[:,2])))
P=pegs[0]
for q in pegs[1:]: P=P+q
print('  pegs inside the floor (fused): %.2f mm3 | pegs overlapping the wall: %.2f mm3 | wall touching the floor directly: %.3f mm3'%((P^main).volume(),(P^wall).volume(),(wall^main).volume()))
# neck cross-section of the pegs: slice pegs by a plane parallel to the floor a little above it
A1,A0=0.06252,-8.6196
def floor_slice(Mm,dh):   # slice at height dh above the Anaconda floor plane
    T=np.eye(4); T[2,1]=-A1; T[2,3]=-A0; return Mm.transform(T[:3,:]).slice(dh)
for dh in (0.1,0.5,1.0,1.3,1.6,2.0):
    cs=floor_slice(wall+P,dh); print('  cross-section holding the wall at %.1f mm above the floor: %.2f mm2 in %d pieces'%(dh,cs.area(),len(cs.decompose())))
# top: distance wall <-> body near the top
vt_top=tw.vertices[tw.vertices[:,2]>tw.vertices[:,2].max()-0.6]
dmin=trimesh.proximity.closest_point(tb,vt_top)[1].min(); print('  top of the wall to the frame (strip/ledge): closest %.2f mm | wall overlapping the frame body: %.3f mm3'%(dmin,(wall^body).volume()))
dside=trimesh.proximity.closest_point(tb,tw.vertices[np.abs(tw.vertices[:,0])>np.abs(tw.vertices[:,0]).max()-0.3])[1].min(); print('  wall ends to the side walls: %.2f mm'%dside)
# ---------- Big Mamba v74 support ----------
H=LM(trimesh.load('sn/head_seat_op.stl')); W=LM(trimesh.load('sup/wall_op.stl')); S=pickle.load(open('sup/sup_op.pkl','rb')); th_=TM(H); twb=TM(W)
v=twb.vertices; c=v.mean(0); u,s,vt=np.linalg.svd(v-c,full_matrices=False); nb=vt[2]
print('BIG MAMBA support wall: %.1f mm wide, thickness %.2f mm'%(np.ptp(v[:,0]),np.ptp((v-c)@nb)))
print('  fused to the nozzle floor: %.2f mm3 (peg roots only)'%(W^H).volume())
d=S['d']; C=S['C']; e1=np.array([1.0,0,0]); w=S['w']
Mw=np.c_[np.vstack([e1,w,-d]),-np.vstack([e1,w,-d])@C]          # coords: x, across the wall, distance below the ledge edge
for sdist in (S['sf']-0.1,S['sf']-0.5,S['sf']-1.0,S['sf']-1.3,S['sf']-1.6,S['sf']-2.0):
    cs=W.transform(Mw).slice(float(sdist)); print('  cross-section holding the wall at %.2f mm above the floor tip: %.2f mm2 in %d pieces'%(S['sf']-sdist,cs.area(),len(cs.decompose())))
top=twb.vertices[(twb.vertices-C)@(-d)<0.5]; print('  top of the wall to the frame ledge: closest %.2f mm (centre of the wall top: 0.20) | wall overlapping the ledge: %.3f mm3'%(trimesh.proximity.closest_point(th_,top)[1].min(),(W^(H^mf.Manifold.cube([200,20,8]).translate([-100,C[1]-1,C[2]-0.5]))).volume()))
ends=twb.vertices[np.abs(twb.vertices[:,0])>np.abs(twb.vertices[:,0]).max()-0.3]; ends=ends[(ends-C)@(-d)<S['sf']-1.5]
print('  wall ends to the side walls: %.2f mm'%trimesh.proximity.closest_point(th_,ends)[1].min())
