import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from matplotlib.path import Path
f,tag=sys.argv[1],sys.argv[2]
s=trimesh.load(f,process=False)
for k,v in s.geometry.items(): print('geom',k,len(v.faces),v.bounds.round(2).tolist())
hk=[k for k in s.geometry if 'HEAD' in k][0]; g=s.geometry[hk]
# apply scene transforms
T0=s.graph.get(s.graph.nodes_geometry[[s.graph[n][1] for n in s.graph.nodes_geometry].index(hk)])[0]
print('node transform\n',np.round(T0,4))
g=g.copy(); g.apply_transform(T0)
H=LM(g); print('head status',H.status(),'vol %.0f'%H.volume())
sq=1/np.sqrt(2); ng=np.array([0,sq*(1-0.0705),-sq*(1+0.0705)]); ng/=np.linalg.norm(ng)
c=g.triangles_center; n=g.face_normals; a=g.area_faces
k=n@ng>np.cos(np.radians(1.0))
hh=c@ng; import collections; d=collections.defaultdict(float)
for x,y in zip(np.round(hh[k],1),a[k]): d[x]+=y
print('heights along normal (area>40):',[(kk,round(v)) for kk,v in sorted(d.items()) if v>40])
kk=k&(np.abs(hh-65.6)<0.3)
P=c[kk]; w=a[kk]; cen=(P*w[:,None]).sum(0)/w.sum(); Q=(P-cen)*np.sqrt(w)[:,None]; _,_,vt=np.linalg.svd(Q,full_matrices=False); ns=vt[2]; ns=ns if ns@ng>0 else -ns
res=(P-cen)@ns; print('seat faces %.0f mm2, normal'%w.sum(),ns.round(5),'resid max %.3f'%np.abs(res).max())
e1=np.array([1.0,0,0]); e1-=(e1@ns)*ns; e1/=np.linalg.norm(e1); e2=np.cross(ns,e1)
o=cen.copy(); bx=g.bounds; o[0]=0.5*(bx[0,0]+bx[1,0])
R=np.vstack([e1,e2,ns]); T=np.eye(4); T[:3,:3]=R; T[:3,3]=-R@o
S=H.transform(T[:3,:])
def outline(z,pt=(0.0,0.0)):
    ps=[np.asarray(p) for p in S.slice(z).to_polygons()]; hs=[p for p in ps if Path(p).contains_point(pt)]
    hs=sorted(hs,key=lambda p:abs(0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1]))); return hs[0] if hs else None
O={}
for z in (-2.0,-1.0,-0.3,0.3,1.0,2.0,3.0,3.4,3.7,4.3,4.9,5.1,5.3,5.5,5.58,5.65):
    h=outline(z); O[z]=h
    if h is not None: print('h %+.2f: x %.2f..%.2f y %.2f..%.2f area %.0f'%(z,h[:,0].min(),h[:,0].max(),h[:,1].min(),h[:,1].max(),abs(0.5*np.sum(h[:,0]*np.roll(h[:,1],-1)-np.roll(h[:,0],-1)*h[:,1]))))
    else: print('h %+.2f: none'%z)
np.save('bm/T_seat_%s.npy'%tag,T); pickle.dump(O,open('bm/outl_%s.pkl'%tag,'wb')); TM(S).export('bm/head_seat_%s.stl'%tag)
