import sys; sys.path.insert(0,'lib')
from rnd import *
from matplotlib.path import Path
U=LM(trimesh.load('up/ana_union_face.stl'))
u=TM(U); c=u.triangles_center; n=u.face_normals; a=u.area_faces
gs=4.7-0.0236*c[:,1]
k=(n[:,2]>np.cos(np.radians(4)))&(np.abs(c[:,2]-gs)<0.25)&(np.abs(c[:,0])<50)
P=c[k]; w=a[k]; print('seat faces area %.0f'%w.sum())
cen=(P*w[:,None]).sum(0)/w.sum(); Q=(P-cen)*np.sqrt(w)[:,None]; _,_,vt=np.linalg.svd(Q,full_matrices=False); ns=vt[2]; ns=ns if ns[2]>0 else -ns
res=(P-cen)@ns; print('normal',ns.round(5),'resid max %.3f rms %.3f'%(np.abs(res).max(),np.sqrt((res**2*w).sum()/w.sum())))
e1=np.array([1.0,0,0]); e1-=(e1@ns)*ns; e1/=np.linalg.norm(e1); e2=np.cross(ns,e1)
o=cen.copy(); o[0]=0
R=np.vstack([e1,e2,ns]); T=np.eye(4); T[:3,:3]=R; T[:3,3]=-R@o; np.save('up/T_aseat.npy',T)
S=U.transform(T[:3,:]); TM(S).export('up/ana_seat.stl')
def outline(z,pt=(0.0,0.0)):
    ps=[np.asarray(p) for p in S.slice(z).to_polygons()]; hs=[p for p in ps if Path(p).contains_point(pt)]
    hs=sorted(hs,key=lambda p:abs(0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1]))); return hs[0] if hs else None
import pickle; out={}
for z in (-1.0,-0.3,0.3,1.0,2.0,2.5,2.8,3.0,3.3,3.5,3.8,4.2,4.6,4.9,5.05,5.2,5.4):
    h=outline(z); out[z]=h
    if h is not None: print('h %+.2f: x %.2f..%.2f y %.2f..%.2f area %.0f n %d'%(z,h[:,0].min(),h[:,0].max(),h[:,1].min(),h[:,1].max(),abs(0.5*np.sum(h[:,0]*np.roll(h[:,1],-1)-np.roll(h[:,0],-1)*h[:,1])),len(h)))
pickle.dump(out,open('up/ana_outlines.pkl','wb'))
# rim top height above the seat along the wall: ray from above at points 1 mm outside the wall outline at h=1
W=outline(1.0); 
from shapely.geometry import Polygon
