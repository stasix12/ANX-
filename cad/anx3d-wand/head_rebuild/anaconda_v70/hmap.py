import sys; sys.path.insert(0,'lib')
from rnd import *
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
t=trimesh.load('up/anaconda.stl')
c=t.triangles_center; n=t.face_normals; a=t.area_faces
g=np.array([0.72,0,0.69]); g/=np.linalg.norm(g)
k=(n@g>np.cos(np.radians(8)))&(c[:,2]>220)
e3=(n[k]*a[k,None]).sum(0); e3/=np.linalg.norm(e3); print('face normal',e3.round(4),'area',a[k].sum().round())
e1=np.array([0,1.0,0]); e1-=(e1@e3)*e3; e1/=np.linalg.norm(e1); e2=np.cross(e3,e1)
P=c[k]; ctr=(P*a[k,None]).sum(0)/a[k].sum(); print('centre',ctr.round(2))
R=np.vstack([e1,e2,e3]); T=np.eye(4); T[:3,:3]=R; T[:3,3]=-R@ctr; np.save('up/T_face.npy',T)
M=LM(t).transform(T[:3,:]); b=np.array(M.bounding_box()); print('bbox in face frame',b.round(1))
# height map of the top surface
xs=np.arange(-75,75,0.25); ys=np.arange(-90,90,0.25)
X,Y=np.meshgrid(xs,ys); O=np.c_[X.ravel(),Y.ravel(),np.full(X.size,60.0)]
tf=TM(M); tf.export('up/ana_face.stl')
loc,ri,_=tf.ray.intersects_location(O,np.tile([0,0,-1.0],(len(O),1)),multiple_hits=False)
Hm=np.full(X.size,np.nan); Hm[ri]=loc[:,2]; Hm=Hm.reshape(X.shape); np.save('up/hmap.npy',Hm)
fig,ax=plt.subplots(1,1,figsize=(14,16)); im=ax.imshow(np.clip(Hm,-12,6),extent=[xs[0],xs[-1],ys[-1],ys[0]],cmap='viridis'); plt.colorbar(im); ax.set_aspect('equal'); ax.grid(alpha=.3)
plt.savefig('up/hmap.png',dpi=50)
