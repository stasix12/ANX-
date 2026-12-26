# Ergonomic grip for the Big Mamba one-piece wand (v80): a sculpted skin added over the old grip tube (colour-2 part).
# Only adds material on the outside. Untouched: the bore, the open spray-tube channel under the grip, the lug with the d17 hole,
# the head, and the lane on top behind the shutter track (the shutter slides in from there at r >= 20.3).
# Angles: theta about the bore axis (175, 190), 0 = +y = palm side, +-90 = sides, 180 = channel side. z = along the grip, head at low z.
# usage: ergo.py IN_2-colours.3mf OUT_grip.stl
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d,minimum_filter1d
IN,OUT=sys.argv[1:3]; CX,CY=175.0,190.0
o=trimesh.load(IN,process=False); G=LM([g for k,g in o.geometry.items() if 'GRIP' in k][0]); bb=np.array(G.bounding_box()); Z0,Z1=float(bb[2]),float(bb[5])
# ---- the old surface: nominal radius b(z) (texture-free, lug-free line at 128 deg) and where the skin must stop (channel lips / lug)
zm=np.arange(Z0+0.02,Z1-0.01,0.25); th=np.arange(-180,181,1.0); RM=np.full((len(zm),len(th)),np.nan)
for i,z in enumerate(zm):
    for p in [np.asarray(p) for p in G.slice(float(z)).to_polygons()]:
        q=np.vstack([p,p[:1]]); seg=np.linalg.norm(np.diff(q,axis=0),axis=1); n=np.maximum(1,np.ceil(seg/0.05)).astype(int)
        pts=np.vstack([q[k]+(q[k+1]-q[k])*np.linspace(0,1,n[k],endpoint=False)[:,None] for k in range(len(q)-1)])
        np.fmax.at(RM[i],np.round(np.degrees(np.arctan2(pts[:,0]-CX,pts[:,1]-CY))).astype(int)+180,np.hypot(pts[:,0]-CX,pts[:,1]-CY))
bz=np.fmin(RM[:,180+128],RM[:,180-128]); thL=np.full(len(zm),179.5)
for i in range(len(zm)):
    for a in range(126,181):
        if abs(RM[i,180+a]-bz[i])>0.25 or abs(RM[i,180-a]-bz[i])>0.25 or np.isnan(RM[i,180+a]): thL[i]=a-3.0; break
thL=np.minimum(thL,179.5); thLs=np.minimum(gaussian_filter1d(minimum_filter1d(thL,size=17),8.0),thL)      # never beyond the raw limit
B=lambda z: np.interp(z,zm,bz); TL=lambda z: np.interp(z,zm,thLs)
sm=lambda x: (lambda t: t*t*(3-2*t))(np.clip(x,0,1))
# ---- the design
RUN=19.5                                             # lane behind the shutter track: the shutter rides at r 20.3
P_top =PchipInterpolator([Z0,151.3,180.0,198.0,220.0,240.0,254.0,Z1-0.45,Z1],[18.7,RUN,RUN,20.2,21.8,23.7,24.5,24.5,24.1])
P_side=PchipInterpolator([Z0,152.2,157.0,170.0,198.0,214.0,232.0,246.0,255.0,Z1-0.45,Z1],[18.7,20.9,20.8,19.6,19.6,20.4,22.2,23.9,24.5,24.5,24.1])
RIDGE_Z,RIDGE_W,RIDGE_H=(Z0+21.0,Z0+42.0,Z0+62.5),14.0,3.0      # ridges between the four fingers
RINGS=[('oval',163.0,72.0,10.5,7.0),('oval',187.0,72.0,10.5,7.0),('rect',207.5,80.0,6.5,4.5),('rect',223.5,80.0,6.5,4.5)]; RING_W,RING_H,RECT_RC=0.9,0.5,3.0
def Rout(thd,z):
    a=np.abs(thd); rt,rs,b,tl=P_top(z),P_side(z),B(z),TL(z)
    up=rt+(rs-rt)*sm((a-40.0)/50.0)                                   # flat lane on top, full side value at 90 deg
    base=rs-0.3*sm((a-90.0)/20.0)                                      # lower flank a touch slimmer
    fade=1.0-sm((a-(tl-30.0))/30.0)                                    # runs out to the old surface before the channel lip / the lug
    low=b+np.maximum(base-b,0.0)*fade
    r=np.where(a<=90.0,up,low)
    rid=np.zeros_like(r)
    for zc in RIDGE_Z:
        d=np.abs(z-zc); rid=np.maximum(rid,np.where(d<RIDGE_W/2,RIDGE_H*np.cos(np.pi*d/RIDGE_W)**2,0.0))
    r=r+rid*sm((a-90.0)/18.0)*np.sqrt(np.clip(1.0-(np.clip(a-(tl-7.0),0,7.0)/7.0)**2,0,1))      # full height down to the channel lip, rounded off over the last 7 deg
    for kind,zc,tc,az,as_ in RINGS:                                    # raised rings on both sides
        s=(a-tc)*np.pi/180.0*P_side(zc); dz=z-zc
        if kind=='oval':
            k=np.sqrt((dz/az)**2+(s/as_)**2)+1e-9; d=(k-1.0)*k/np.sqrt(dz**2/az**4+s**2/as_**4+1e-12)
        else:
            qx=np.abs(dz)-(az-RECT_RC); qy=np.abs(s)-(as_-RECT_RC); d=np.hypot(np.maximum(qx,0),np.maximum(qy,0))+np.minimum(np.maximum(qx,qy),0)-RECT_RC
        r=r+np.where(np.abs(d)<RING_W,RING_H*np.cos(np.pi*d/(2*RING_W))**2,0.0)
    return np.maximum(r,b)
def Rin(thd,z):                                                        # inside the old wall: fills the engraved pattern (bottoms at r 17.2), stays clear of bore (15.5) and channel
    a=np.abs(thd); b=B(z); deep=16.6+(b-0.3-16.6)*np.maximum(sm((a-121.0)/6.0),sm((z-229.5)/1.5))
    return np.minimum(deep,b-0.3)
# ---- mesh: one curved slab, v in [-1,1] -> theta
zg=np.unique(np.r_[np.arange(Z0,Z1,0.3),Z1]); vg=np.linspace(-1,1,2*258+1); VV,ZZ=np.meshgrid(vg,zg); assert thLs.min()>127.0
V0,TF=0.8,125.0; TH=np.sign(VV)*np.where(np.abs(VV)<=V0,np.abs(VV)/V0*TF,TF+(np.abs(VV)-V0)/(1-V0)*(TL(ZZ)-TF))   # regular grid up to 125 deg (rings, ridges), only the outer strip follows the channel lip
RO=Rout(TH,ZZ); RI=Rin(TH,ZZ); nz,nv=ZZ.shape; rad=np.radians(TH)
PO=np.stack([CX+RO*np.sin(rad),CY+RO*np.cos(rad),ZZ],-1).reshape(-1,3); PI=np.stack([CX+RI*np.sin(rad),CY+RI*np.cos(rad),ZZ],-1).reshape(-1,3)
V=np.vstack([PO,PI]); N=nz*nv; idx=lambda i,j: i*nv+j; F=[]
ii,jj=np.meshgrid(np.arange(nz-1),np.arange(nv-1),indexing='ij'); a_,b_,c_,d_=idx(ii,jj).ravel(),idx(ii,jj+1).ravel(),idx(ii+1,jj+1).ravel(),idx(ii+1,jj).ravel()
F+= [np.c_[a_,b_,c_],np.c_[a_,c_,d_]]                                  # outer
F+= [np.c_[a_+N,c_+N,b_+N],np.c_[a_+N,d_+N,c_+N]]                      # inner (reversed)
j=np.arange(nv-1)
for i,flip in ((0,True),(nz-1,False)):                                 # z caps
    p,q=idx(i,j),idx(i,j+1); t1,t2=np.c_[p,p+N,q+N],np.c_[p,q+N,q]; F+=[t1[:,::-1],t2[:,::-1]] if not flip else [t1,t2]
i=np.arange(nz-1)
for jx,flip in ((0,False),(nv-1,True)):                                # side faces
    p,q=idx(i,jx),idx(i+1,jx); t1,t2=np.c_[p,p+N,q+N],np.c_[p,q+N,q]; F+=[t1[:,::-1],t2[:,::-1]] if not flip else [t1,t2]
F=np.vstack(F); tm=trimesh.Trimesh(V,F,process=False)
if tm.volume<0: tm.invert()
S=mf.Manifold(mf.Mesh(vert_properties=np.asarray(tm.vertices,np.float32),tri_verts=np.asarray(tm.faces,np.uint32)))
print('skin mesh: status %s, volume %.0f mm3, watertight %s'%(S.status(),S.volume(),tm.is_watertight))
NEW=G+S; parts=NEW.decompose(); NEW=max(parts,key=lambda q:q.volume())
print('grip: old %.0f mm3 -> new %.0f mm3 (added %.0f mm3 = %.1f g ABS) | bodies %d | removed from the old grip %.4f mm3 | genus %d -> %d'%(G.volume(),NEW.volume(),NEW.volume()-G.volume(),(NEW.volume()-G.volume())*1.05e-3,len(parts),(G-NEW).volume(),G.genus(),NEW.genus()))
H=LM([g for k,g in o.geometry.items() if 'HEAD' in k][0]); t=TM(NEW); print('new grip: %d faces, status %s | overlap with the head %.4f mm3 (old grip: %.4f)'%(len(t.faces),NEW.status(),(NEW^H).volume(),(G^H).volume()))
pickle.dump(dict(V=np.asarray(t.vertices),F=np.asarray(t.faces)),open(OUT.replace('.stl','.pkl'),'wb')); t.export(OUT); pickle.dump(dict(zm=zm,bz=bz,thLs=thLs,thL=thL,Z0=Z0,Z1=Z1,RUN=RUN),open('grip/ergo.pkl','wb'))
zq=np.array([150,152,160,172,186,200,212,225,235,245,256,270.0]); print('radius by height:  z      '+' '.join('%6.0f'%z for z in zq))
for a in (0,40,90,118,135): print('   at %3d deg            '%a+' '.join('%6.2f'%v for v in Rout(np.full(len(zq),float(a)),zq)))
print('   old nominal            '+' '.join('%6.2f'%v for v in B(zq))); print('   skin stops at (deg)    '+' '.join('%6.1f'%v for v in TL(zq)))
