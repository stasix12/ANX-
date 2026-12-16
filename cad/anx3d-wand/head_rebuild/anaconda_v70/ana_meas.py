import sys; sys.path.insert(0,'lib')
from rnd import *
t=trimesh.load('up/anaconda.stl'); T=np.load('up/T_face.npy')
M=LM(t).transform(T[:3,:]); parts=sorted(M.decompose(),key=lambda p:-p.volume())
B0,B2=parts[0],parts[2]; BUMPS=parts[19:30]
U=B0+B2
for b in BUMPS: U=U+b
TM(U).export('up/ana_union_face.stl')
# seat plane: upward faces of the union at the ledge (ring between pocket and rim)
u=TM(U); c=u.triangles_center; n=u.face_normals; a=u.area_faces
k=(n[:,2]>np.cos(np.radians(3)))&(np.abs(c[:,0])<52)&(c[:,1]>-60)&(c[:,1]<50)
import collections
h=np.round(c[k,2]*10)/10; d=collections.defaultdict(float)
for hh,aa in zip(h,a[k]): d[hh]+=aa
print('upward face heights (area):',sorted([(kk,round(v)) for kk,v in d.items() if v>20]))
