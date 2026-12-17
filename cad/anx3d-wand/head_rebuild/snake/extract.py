# Extract the snake relief from the Anaconda pocket floor (seat frame of the Anaconda).
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.path import Path
U=LM(trimesh.load('up/ana_seat.stl')); u=TM(U); O=pickle.load(open('up/ana_outlines.pkl','rb'))
op=O[-0.3]; pth=Path(op)
c=u.triangles_center; n=u.face_normals; a=u.area_faces
k=pth.contains_points(c[:,:2])&(n[:,2]>0.995)&(c[:,2]<-5)&(c[:,2]>-12)
P=c[k]; w=a[k].copy(); print('floor candidate faces',k.sum(),'area %.0f'%w.sum())
coef=None
for it in range(8):
    A=np.c_[P[:,0],P[:,1],np.ones(len(P))]*np.sqrt(w)[:,None]; coef=np.linalg.lstsq(A,P[:,2]*np.sqrt(w),rcond=None)[0]
    r=P[:,2]-(P[:,0]*coef[0]+P[:,1]*coef[1]+coef[2]); keep=np.abs(r)<max(0.02,2.0*np.sqrt((r**2*w).sum()/w.sum())) if it<7 else np.ones(len(P),bool)
    if it<7: P,w=P[keep],w[keep]
print('floor plane: h = %.5f*x + %.5f*y + %.4f ; fit area %.0f mm2, resid max %.4f'%(coef[0],coef[1],coef[2],w.sum(),np.abs(r).max()))
nf=np.array([-coef[0],-coef[1],1.0]); nf/=np.linalg.norm(nf); print('floor normal',nf.round(5),'tilt to seat %.2f deg; depth under seat at centre %.2f'%(np.degrees(np.arccos(nf[2])),coef[2]))
# floor frame: origin at (0,0,c), e3 = nf, e1 = x projected, e2 = e3 x e1
o=np.array([0,0,coef[2]]); e1=np.array([1.0,0,0]); e1-=(e1@nf)*nf; e1/=np.linalg.norm(e1); e2=np.cross(nf,e1)
T=np.eye(4); T[:3,:3]=np.vstack([e1,e2,nf]); T[:3,3]=-T[:3,:3]@o; np.save('sn/T_ana_floor.npy',T)
F=U.transform(T[:3,:])                              # Anaconda in its floor frame: floor = z 0
# region: the window opening (seat xy -> floor xy), a little inside, up to the mouth-end
opf=np.c_[op,np.zeros(len(op))]@T[:3,:3].T+T[:3,3]; opf=opf[:,:2]; inner=opf
ICS=mf.CrossSection([opf if 0.5*np.sum(opf[:,0]*np.roll(opf[:,1],-1)-np.roll(opf[:,0],-1)*opf[:,1])>0 else opf[::-1]])
reg=ICS.offset(1.0,mf.JoinType.Round)^mf.CrossSection.square([120,90]).translate([-60,-60])
rel=(F^reg.extrude(6.0).translate([0,0,0.03]))
parts=sorted(rel.decompose(),key=lambda q:-q.volume())
for q in parts[:14]:
    b=np.array(q.bounding_box()); print('  piece vol %.2f bbox x %.1f..%.1f y %.1f..%.1f z %.2f..%.2f'%(q.volume(),b[0],b[3],b[1],b[4],b[2],b[5]))
pickle.dump(dict(coef=coef,inner=inner),open('sn/ana_floor.pkl','wb'))
TM(rel).export('sn/rel_all.stl')
# height map of the relief
t=TM(F); xs=np.arange(-42,42,0.2); ys=np.arange(-52,42,0.2); X,Y=np.meshgrid(xs,ys); Oo=np.c_[X.ravel(),Y.ravel(),np.full(X.size,20.0)]
loc,ri,_=t.ray.intersects_location(Oo,np.tile([0,0,-1.0],(len(Oo),1)),multiple_hits=False); Hm=np.full(X.size,np.nan); Hm[ri]=loc[:,2]; Hm=Hm.reshape(X.shape)
fig,ax=plt.subplots(1,1,figsize=(16,18)); im=ax.imshow(np.clip(Hm,-0.5,2.5),extent=[xs[0],xs[-1],ys[-1],ys[0]],cmap='viridis'); plt.colorbar(im)
ax.plot(*np.vstack([op,op[:1]]).T,'r-'); ax.plot(*np.vstack([inner,inner[:1]]).T,'w--'); ax.set_title('Anaconda: height above the pocket floor (floor frame); red = window opening'); ax.grid(alpha=.3)
plt.savefig('sn/ana_relief.png',dpi=45)
