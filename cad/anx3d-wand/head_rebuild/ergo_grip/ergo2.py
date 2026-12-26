# Ergonomic grip v81 for the Big Mamba wand, ONE PART: a sculpted skin added over the old grip and over the collar where it meets the head,
# so the neck runs into the grip without a step. Only adds material on the outside.
# Untouched: bore, hose socket, the open spray-tube channel and its lips, the lug with the d17 hole, the shutter track with its stop-screw hole,
# and the lane on top behind the track (the shutter is put on there and rides at r 20.3).
# Angles: theta about the bore axis (175, 190), 0 = +y = palm side, +-90 = sides, 180 = channel side. z = along the grip, head at low z.
# usage: ergo2.py IN_ONE-PART.3mf OUT.pkl
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d,minimum_filter1d
IN,OUT=sys.argv[1:3]; CX,CY=175.0,190.0
U=LM(list(trimesh.load(IN,process=False).geometry.values())[0]); bb=np.array(U.bounding_box()); ZA,Z1=146.0,float(bb[5]); ZG=149.31; ZTOP=148.65        # on top the skin starts where the old chamfer behind the track has come down to the lane radius
# ---- the old surface: nominal radius b(z) (pattern-free, lug-free line at 128 deg) and where the skin must stop (channel lips / lug)
zm=np.arange(ZA+0.02,Z1-0.01,0.25); RM=np.full((len(zm),361),np.nan)
for i,z in enumerate(zm):
    for p in [np.asarray(p) for p in U.slice(float(z)).to_polygons()]:
        q=np.vstack([p,p[:1]]); seg=np.linalg.norm(np.diff(q,axis=0),axis=1); n=np.maximum(1,np.ceil(seg/0.05)).astype(int)
        pts=np.vstack([q[k]+(q[k+1]-q[k])*np.linspace(0,1,n[k],endpoint=False)[:,None] for k in range(len(q)-1)])
        np.fmax.at(RM[i],np.round(np.degrees(np.arctan2(pts[:,0]-CX,pts[:,1]-CY))).astype(int)+180,np.hypot(pts[:,0]-CX,pts[:,1]-CY))
bz=np.fmin(RM[:,180+128],RM[:,180-128]); thL=np.full(len(zm),179.5)
for i in range(len(zm)):
    for a in range(126,181):
        if abs(RM[i,180+a]-bz[i])>0.25 or abs(RM[i,180-a]-bz[i])>0.25 or np.isnan(RM[i,180+a]): thL[i]=a-3.0; break
thL=np.minimum(thL,179.5); thLs=np.minimum(gaussian_filter1d(minimum_filter1d(thL,size=17),8.0),thL)
KS=4.0; thLs=np.min(thLs[None,:]+KS*np.abs(zm[:,None]-zm[None,:]),axis=1)        # the limit may not swing faster than 4 deg per mm of height (keeps the skin edge printable)
B=lambda z: np.interp(z,zm,bz); TL=lambda z: np.interp(z,zm,thLs)
sm=lambda x: (lambda t: t*t*(3-2*t))(np.clip(x,0,1))
# ---- the design
RUN,RUN_END=19.2,178.0                                # lane behind the shutter track (track floor / shutter underside: r 20.3)
P_top =PchipInterpolator([ZA,RUN_END,192.0,206.0,220.0,232.0,246.0,259.0,Z1-0.5,Z1],[RUN,RUN,20.6,21.8,22.7,24.2,26.0,25.4,23.6,23.2])
P_side=PchipInterpolator([ZA,151.0,155.5,164.0,176.0,196.0,212.0,226.0,238.0,247.0,259.0,Z1-0.5,Z1],[21.0,21.8,22.2,20.9,19.5,19.5,20.2,21.6,24.6,26.0,25.4,23.6,23.2])
RIDGE_Z,RIDGE_W,RIDGE_H=(172.0,192.5,212.5),14.0,3.2          # ridges between the four fingers
RINGS=[('oval',166.0,72.0,10.5,7.0),('oval',189.5,72.0,10.5,7.0),('rect',209.0,80.0,6.5,4.5),('rect',224.0,80.0,6.5,4.5)]; RING_W,RING_H,RECT_RC=0.9,0.5,3.0
def Rout(thd,z):
    a=np.abs(thd); rt,rs,b,tl=P_top(z),P_side(z),B(z),TL(z)
    up=rt+(rs-rt)*sm((a-40.0)/50.0)                                   # flat lane on top, full side value at 90 deg
    base=rs-0.3*sm((a-90.0)/20.0)
    fade=1.0-sm((a-(tl-30.0))/30.0)                                    # runs out to the old surface before the channel lip / the lug
    low=b+np.maximum(base-b,0.0)*fade
    r=np.where(a<=90.0,up,low)
    rid=np.zeros_like(r)
    for zc in RIDGE_Z:
        d=np.abs(z-zc); rid=np.maximum(rid,np.where(d<RIDGE_W/2,RIDGE_H*np.cos(np.pi*d/RIDGE_W)**2,0.0))
    r=r+rid*sm((a-90.0)/18.0)*np.sqrt(np.clip(1.0-(np.clip(a-(tl-7.0),0,7.0)/7.0)**2,0,1))      # full height down to the channel lip, rounded off over the last 7 deg
    for kind,zc,tc,az,as_ in RINGS:
        s=(a-tc)*np.pi/180.0*P_side(zc); dz=z-zc
        if kind=='oval':
            k=np.sqrt((dz/az)**2+(s/as_)**2)+1e-9; d=(k-1.0)*k/np.sqrt(dz**2/az**4+s**2/as_**4+1e-12)
        else:
            qx=np.abs(dz)-(az-RECT_RC); qy=np.abs(s)-(as_-RECT_RC); d=np.hypot(np.maximum(qx,0),np.maximum(qy,0))+np.minimum(np.maximum(qx,qy),0)-RECT_RC
        r=r+np.where(np.abs(d)<RING_W,RING_H*np.cos(np.pi*d/(2*RING_W))**2,0.0)
    return np.maximum(r,b)
def Rin(thd,z):                                                        # inside the old wall: fills the engraved pattern (bottoms at r 17.2), stays clear of bore and channel
    a=np.abs(thd); b=B(z); shallow=np.maximum(np.maximum(sm((a-121.0)/6.0),sm((z-229.5)/1.5)),1.0-sm((z-150.5)/1.5))
    return np.minimum(16.6+(b-0.3-16.6)*shallow,b-0.3)
# ---- mesh: one curved slab, v in [-1,1] -> theta; regular grid up to 125 deg (rings, ridges), only the outer strip follows the channel lip
zg=np.unique(np.r_[np.arange(ZA,Z1,0.3),Z1]); vg=np.linspace(-1,1,2*258+1); VV,ZZ=np.meshgrid(vg,zg); assert thLs.min()>127.0
V0,TF=0.8,125.0; TH=np.sign(VV)*np.where(np.abs(VV)<=V0,np.abs(VV)/V0*TF,TF+(np.abs(VV)-V0)/(1-V0)*(TL(ZZ)-TF))
RO=Rout(TH,ZZ); RI=Rin(TH,ZZ); nz,nv=ZZ.shape; rad=np.radians(TH)
PO=np.stack([CX+RO*np.sin(rad),CY+RO*np.cos(rad),ZZ],-1).reshape(-1,3); PI=np.stack([CX+RI*np.sin(rad),CY+RI*np.cos(rad),ZZ],-1).reshape(-1,3)
V=np.vstack([PO,PI]); N=nz*nv; idx=lambda i,j: i*nv+j; F=[]
ii,jj=np.meshgrid(np.arange(nz-1),np.arange(nv-1),indexing='ij'); a_,b_,c_,d_=idx(ii,jj).ravel(),idx(ii,jj+1).ravel(),idx(ii+1,jj+1).ravel(),idx(ii+1,jj).ravel()
F+= [np.c_[a_,b_,c_],np.c_[a_,c_,d_]]; F+= [np.c_[a_+N,c_+N,b_+N],np.c_[a_+N,d_+N,c_+N]]
j=np.arange(nv-1)
for i,flip in ((0,True),(nz-1,False)):
    p,q=idx(i,j),idx(i,j+1); t1,t2=np.c_[p,p+N,q+N],np.c_[p,q+N,q]; F+=[t1[:,::-1],t2[:,::-1]] if not flip else [t1,t2]
i=np.arange(nz-1)
for jx,flip in ((0,False),(nv-1,True)):
    p,q=idx(i,jx),idx(i+1,jx); t1,t2=np.c_[p,p+N,q+N],np.c_[p,q+N,q]; F+=[t1[:,::-1],t2[:,::-1]] if not flip else [t1,t2]
F=np.vstack(F); tm=trimesh.Trimesh(V,F,process=False)
if tm.volume<0: tm.invert()
S=mf.Manifold(mf.Mesh(vert_properties=np.asarray(tm.vertices,np.float32),tri_verts=np.asarray(tm.faces,np.uint32)))
KEEP=mf.Manifold.cube([32.0,40.0,ZTOP-ZA+1.0]).translate([CX-16.0,CY,ZA-1.0])       # nothing on top before z 148: track end and stop-screw hole stay as they are
S=S-KEEP
print('skin mesh: status %s, volume %.0f mm3'%(S.status(),S.volume()))
NEW=U+S; parts=NEW.decompose(); NEW=max(parts,key=lambda q:q.volume()); t=TM(NEW)
print('wand: old %.0f mm3 -> new %.0f mm3 (added %.0f mm3; %.0f -> %.0f g ABS) | bodies %d | removed from the old wand %.4f mm3 | faces %d | status %s'%(U.volume(),NEW.volume(),NEW.volume()-U.volume(),U.volume()*1.05e-3,NEW.volume()*1.05e-3,len(parts),(U-NEW).volume(),len(t.faces),NEW.status()))
pickle.dump(dict(V=np.asarray(t.vertices),F=np.asarray(t.faces),ZA=ZA,Z1=Z1,ZG=ZG,RUN=RUN,RUN_END=RUN_END,zm=zm,bz=bz,thLs=thLs),open(OUT,'wb'))
zq=np.array([147,150,155.5,165,176,190,205,220,232,246,259,272.0]); print('radius by height:  z      '+' '.join('%6.1f'%z for z in zq))
for a in (0,40,90,118,138): print('   at %3d deg            '%a+' '.join('%6.2f'%v for v in Rout(np.full(len(zq),float(a)),zq)))
print('   old nominal            '+' '.join('%6.2f'%v for v in B(zq))); print('   skin stops at (deg)    '+' '.join('%6.1f'%v for v in TL(zq)))
