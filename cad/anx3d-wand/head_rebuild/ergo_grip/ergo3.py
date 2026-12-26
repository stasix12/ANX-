# Big Mamba v83 (v82 with a more arched knuckle), ONE PART: grip and neck sculpted after the user's reference photo (big knuckle behind the head, low straight grip with a waist,
# stepped bell at the hose end, finger waves, side pads). The suction-regulation shutter is removed: its track, rails, stop block, detent notches,
# the four air slots and the stop-screw hole are buried / filled by the knuckle. Only adds material.
# Untouched: head forward of the knuckle (window pocket, nozzle), bore, hose socket, the open spray-tube channel and its lips, the lug with the d17 hole.
# Angles: theta about the bore axis (175, 190), 0 = +y = palm / top side, +-90 = sides, 180 = channel side. z = along the wand, head at low z.
# usage: ergo3.py IN_ONE-PART.3mf OUT.pkl
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from scipy.interpolate import PchipInterpolator,RegularGridInterpolator
from scipy.ndimage import gaussian_filter1d,minimum_filter1d,minimum_filter
IN,OUT=sys.argv[1:3]; CX,CY=175.0,190.0
U=LM(list(trimesh.load(IN,process=False).geometry.values())[0]); bb=np.array(U.bounding_box()); ZF,Z1=86.0,float(bb[5]); ZG=149.31; ZN=146.0
# ---- the old surface
zm=np.arange(ZF,Z1-0.01,0.25); RM=np.full((len(zm),361),np.nan)
for i,z in enumerate(zm):
    for p in [np.asarray(p) for p in U.slice(float(min(z+0.02,Z1-0.02))).to_polygons()]:
        q=np.vstack([p,p[:1]]); seg=np.linalg.norm(np.diff(q,axis=0),axis=1); n=np.maximum(1,np.ceil(seg/0.05)).astype(int)
        pts=np.vstack([q[k]+(q[k+1]-q[k])*np.linspace(0,1,n[k],endpoint=False)[:,None] for k in range(len(q)-1)])
        np.fmax.at(RM[i],np.round(np.degrees(np.arctan2(pts[:,0]-CX,pts[:,1]-CY))).astype(int)+180,np.hypot(pts[:,0]-CX,pts[:,1]-CY))
iN=int(np.searchsorted(zm,ZN+0.3))
bz=np.where(zm<ZN+0.3,21.0,np.fmin(RM[:,180+128],RM[:,180-128]))                    # nominal old radius: neck cylinder r 21, then collar chamfer, grip 18.5, hose socket 21
thL=np.full(len(zm),179.5)
for i in range(len(zm)):
    if zm[i]<ZN: thL[i]=92.0 if zm[i]<103.0 else 133.0; continue                     # neck: top and sides only (below 120 deg sits the spray-tube housing; the head flares in front of z 103)
    for a in range(126,181):
        if abs(RM[i,180+a]-bz[i])>0.25 or abs(RM[i,180-a]-bz[i])>0.25 or np.isnan(RM[i,180+a]): thL[i]=a-3.0; break
thL=np.minimum(thL,179.5); thLs=np.minimum(gaussian_filter1d(minimum_filter1d(thL,size=17),8.0),thL)
KS=4.0; thLs=np.min(thLs[None,:]+KS*np.abs(zm[:,None]-zm[None,:]),axis=1)             # the limit may not swing faster than 4 deg per mm of height
B=lambda z: np.interp(z,zm,bz); TL=lambda z: np.interp(z,zm,thLs)
sm=lambda x: (lambda t: t*t*(3-2*t))(np.clip(x,0,1))
RMf=np.where(np.isnan(RM),99.0,RM); OLDMIN=RegularGridInterpolator((zm,np.arange(-180,181.0)),minimum_filter(RMf,size=(9,7),mode='nearest'),bounds_error=False,fill_value=None)
RB=lambda z: np.interp(z,[0,145.4,146.0,146.5,147.0,147.5,148.0,148.5,149.0,149.3,149.6,150.0,400],[18.0,18.0,17.56,17.06,16.6,16.25,15.98,15.77,15.63,15.57,15.53,15.5,15.5])   # bore radius (measured)
# ---- the design (radii in mm)
PL_K,PL_Z=1.15,72.35                                   # the head's slanted back face: r*cos(theta) = 1.15*(z - 72.35); the knuckle is cut by the same plane
P_top =PchipInterpolator([ZF,92.0,96.0,102.0,110.0,120.0,130.0,137.0,142.0,147.0,152.0,157.0,162.0,168.0,190.0,215.0,228.0,238.0,244.0,264.0,Z1-3.0,Z1-1.0,Z1],
                         [22.0,22.6,24.2,26.0,27.8,29.4,30.3,30.6,30.0,27.8,24.0,21.0,19.7,19.2,19.0,19.6,20.3,23.5,24.6,24.6,23.6,22.2,21.4])     # v83: one arch from the head's back face up to the peak and down to the grip
P_side=PchipInterpolator([ZF,90.0,100.0,112.0,125.0,134.0,142.0,149.0,155.0,161.0,168.0,176.0,200.0,218.0,229.0,239.0,246.0,264.0,Z1-3.0,Z1-1.0,Z1],
                         [21.3,21.5,24.5,26.6,27.8,28.0,27.0,24.6,21.8,20.1,19.5,19.4,19.4,19.9,20.6,23.6,24.4,24.4,23.5,22.1,21.3])
RIDGE_Z,RIDGE_W,RIDGE_H=(173.0,193.0,213.0),14.0,3.5          # waves between the four fingers
RINGS=[('oval',164.5,75.0,10.0,7.0),('oval',187.5,75.0,10.5,7.0),('rect',209.0,82.0,6.5,4.5),('rect',224.0,82.0,6.5,4.5)]; RING_W,RING_H,RECT_RC=0.9,0.5,3.0
def Rout(thd,z):
    a=np.abs(thd); rt,rs,b,tl=P_top(z),P_side(z),B(z),TL(z)
    front=sm((z-88.0)/10.0)                                           # the knuckle grows out of the neck from z 88
    up=rt+(rs-rt)*sm((a-25.0)/65.0); up=b+(up-b)*front
    plane=PL_K*(z-PL_Z)/np.maximum(np.cos(np.radians(np.minimum(a,89.0))),1e-3)
    k=5.0; h=np.clip(0.5+0.5*(plane-up)/k,0,1); upc=plane*(1-h)+up*h-k*h*(1-h)    # smooth minimum: front of the knuckle = the head's back face, rounded corner
    up=np.where(z<120.0,upc,up)
    base=(rs-0.3*sm((a-90.0)/20.0)); base=b+(base-b)*front
    fade=1.0-sm((a-(tl-30.0))/30.0)
    low=b+np.maximum(base-b,0.0)*fade
    r=np.where(a<=90.0,b+np.maximum(up-b,-5.0)*np.where(tl<95.0,fade,1.0),low)
    rid=np.zeros_like(r)
    for zc in RIDGE_Z:
        d=np.abs(z-zc); rid=np.maximum(rid,np.where(d<RIDGE_W/2,RIDGE_H*np.cos(np.pi*d/RIDGE_W)**2,0.0))
    r=r+rid*sm((a-90.0)/18.0)*np.sqrt(np.clip(1.0-(np.clip(a-(tl-7.0),0,7.0)/7.0)**2,0,1))
    for kind,zc,tc,az,as_ in RINGS:
        s=(a-tc)*np.pi/180.0*P_side(zc); dz=z-zc
        if kind=='oval':
            kk=np.sqrt((dz/az)**2+(s/as_)**2)+1e-9; d=(kk-1.0)*kk/np.sqrt(dz**2/az**4+s**2/as_**4+1e-12)
        else:
            qx=np.abs(dz)-(az-RECT_RC); qy=np.abs(s)-(as_-RECT_RC); d=np.hypot(np.maximum(qx,0),np.maximum(qy,0))+np.minimum(np.maximum(qx,qy),0)-RECT_RC
        r=r+np.where(np.abs(d)<RING_W,RING_H*np.cos(np.pi*d/(2*RING_W))**2,0.0)
    return r
def Rin(thd,z):                                                        # always inside old material
    a=np.abs(thd); b=B(z)
    grip=np.minimum(16.6+(b-0.3-16.6)*np.maximum(np.maximum(sm((a-121.0)/6.0),sm((z-229.5)/1.5)),1.0-sm((z-150.5)/1.5)),b-0.3)     # fills the old engraved pattern
    front=OLDMIN(np.stack([np.clip(z,zm[0],zm[-1]),np.clip(thd,-180,180)],-1))-1.0
    neck=np.where(z<ZN+0.5,front,b-0.3)                                # 1 mm under the old outer surface: inside the wall wherever the head is wider than the neck
    deep=RB(z)+0.1                                                      # under the old shutter track: right down to the bore, so slots and screw hole are filled
    wA=(1.0-sm((a-55.0)/5.0))*sm((z-98.5)/1.0)*(1.0-sm((z-148.4)/0.6))
    head=neck+(deep-neck)*wA
    return np.where(z<ZG,head,grip)
def slab(zlo,zhi,TF):
    zg=np.unique(np.r_[np.arange(zlo,zhi,0.3),zhi]); vg=np.linspace(-1,1,2*258+1); VV,ZZ=np.meshgrid(vg,zg); V0=0.8
    TH=np.sign(VV)*np.where(np.abs(VV)<=V0,np.abs(VV)/V0*TF,TF+(np.abs(VV)-V0)/(1-V0)*(TL(ZZ)-TF))
    RI=Rin(TH,ZZ); RO=np.maximum(np.maximum(Rout(TH,ZZ),B(ZZ)),RI+0.1); nz,nv=ZZ.shape; rad=np.radians(TH)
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
    tm=trimesh.Trimesh(V,np.vstack(F),process=False)
    if tm.volume<0: tm.invert()
    M=mf.Manifold(mf.Mesh(vert_properties=np.asarray(tm.vertices,np.float32),tri_verts=np.asarray(tm.faces,np.uint32))); print('   slab z %.1f-%.1f: status %s, volume %.0f mm3, thinnest %.2f mm'%(zlo,zhi,M.status(),M.volume(),(RO-RI).min())); return M
assert thLs[zm<ZG+0.4].min()>86.0 and thLs[zm>=ZG].min()>127.0
S=slab(ZF,ZG+0.3,85.0)+slab(ZG,Z1,125.0)
NEW=U+S; parts=NEW.decompose(); NEW=max(parts,key=lambda q:q.volume()); t=TM(NEW)
print('wand: old %.0f mm3 -> new %.0f mm3 (added %.0f mm3; solid weight %.0f -> %.0f g ABS) | bodies %d | removed from the old wand %.4f mm3 | faces %d | status %s'%(U.volume(),NEW.volume(),NEW.volume()-U.volume(),U.volume()*1.05e-3,NEW.volume()*1.05e-3,len(parts),(U-NEW).volume(),len(t.faces),NEW.status()))
pickle.dump(dict(V=np.asarray(t.vertices),F=np.asarray(t.faces),ZF=ZF,Z1=Z1,ZG=ZG,zm=zm,bz=bz,thLs=thLs),open(OUT,'wb'))
zq=np.array([92,97,105,120,134,145.5,152,160,175,190,213,228,238,246,264,272.0]); print('radius by height:  z      '+' '.join('%6.1f'%z for z in zq))
for a in (0,45,90,115,138): print('   at %3d deg            '%a+' '.join('%6.2f'%v for v in np.maximum(Rout(np.full(len(zq),float(a)),zq),B(zq))))
print('   old nominal            '+' '.join('%6.2f'%v for v in B(zq))); print('   skin stops at (deg)    '+' '.join('%6.1f'%v for v in TL(zq)))
