# Put the Anaconda's snake (raised head + sunken outline and tongue) on the Big Mamba floor under the window, 1:1,
# starting at the narrow (handle) end of the window like on the Anaconda. Heights are kept relative to the floor;
# the sunken parts are limited so that at least MINW of wall stays over the spray-tube track and the thin floor near the mouth.
# usage: transplant.py TAG HEAD_IN.stl(3MF coords) HEAD_OUT.stl
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
TAG,HIN,HOUT=sys.argv[1:4]; MINW=1.6
D=pickle.load(open('bm/pocket_%s.pkl'%TAG,'rb')); T=D['T']; Ti=np.linalg.inv(T); DS=pickle.load(open('sn/design.pkl','rb'))
H=LM(trimesh.load(HIN)).transform(T[:3,:]); t=TM(H)
op=max(D['OPEN'],key=len); yN,yW=op[:,1].min(),op[:,1].max(); DY=yN-DS['y_narrow']
# floor profile under the window (independent of x): two straight parts with a crease
ys=np.arange(yN+1.0,yW-9.0,0.25); loc,ri,_=t.ray.intersects_location(np.c_[np.full(len(ys),20.0),ys,np.full(len(ys),-3.0)],np.tile([0,0,-1.0],(len(ys),1)),multiple_hits=False)
hy=np.full(len(ys),np.nan); hy[ri]=loc[:,2]
kA=ys<yN+55; cA=np.polyfit(ys[kA],hy[kA],1); kB=(ys>yW-25)&(ys<yW-11); cB=np.polyfit(ys[kB],hy[kB],1); yc=(cB[1]-cA[1])/(cA[0]-cB[0])
hB=lambda y: np.where(y<yc,np.polyval(cA,y),np.polyval(cB,y))
print('%s: window y %.2f..%.2f | floor: %.5f*y%+.4f up to the crease at y=%.2f, then %.5f*y%+.4f | max dev from this %.4f'%(TAG,yN,yW,cA[0],cA[1],yc,cB[0],cB[1],np.nanmax(np.abs(hy-hB(ys)))))
A1,A0=DS['A1'],DS['A0']
def place(M):
    yca=yc-DY; big=mf.Manifold.cube([200,400,200]).translate([-100,yca,-100]); parts=[M-big,M^big]
    def f(P):
        P=np.asarray(P,float); Q=P.copy(); Q[:,1]=P[:,1]+DY; Q[:,2]=P[:,2]-(A1*P[:,1]+A0)+hB(Q[:,1]); return Q
    out=None
    for p in parts:
        if p.is_empty(): continue
        w=p.warp_batch(f); out=w if out is None else out+w
    return out
R=place(LM(trimesh.load('sn/R_ana.stl'))); S=place(LM(trimesh.load('sn/S_ana.stl')))
R=R+R.translate([0,0,-0.06]); S=S+S.translate([0,0,0.06])
# keep-out: everything within MINW of the air under the floor (track channel, outside of the nozzle)
Pm=np.array([[0,0,1],[1,0,0],[0,1,0]],float); y0,y1=yN-6,yW-6
poly=np.array([[y0,float(hB(y0))-0.05],[y0,-34.0],[y1,-34.0],[y1,float(hB(y1))-0.05],[yc,float(hB(yc))-0.05]])
below=mf.CrossSection([poly]).extrude(52.0).translate([0,0,-26.0]).transform(np.c_[Pm,np.zeros(3)])
air=below-H; K=air.translate([0,0,MINW])
for az in range(0,360,45):
    a=np.radians(az); K=K+air.translate([MINW*np.cos(a),MINW*np.sin(a),0])+air.translate([MINW*0.707*np.cos(a),MINW*0.707*np.sin(a),MINW*0.707])
Sl=S-K
N=(H+R)-Sl; N=max(N.decompose(),key=lambda q:q.volume())
tn=TM(N); print('  status',N.status(),'watertight',tn.is_watertight,'shells',len(tn.split(only_watertight=False)),'| added %.1f mm3 (design %.1f), cut %.1f mm3 (design %.1f, %.1f held back for wall thickness)'%((N-H).volume(),1152.7,(H-N).volume(),541.9,S.volume()-Sl.volume()))
# wall left under the deepest cuts
tt=TM(N); xs=np.arange(-19,19.01,0.25); yy=np.arange(yN-1,yN+80,0.25); X,Y=np.meshgrid(xs,yy); O=np.c_[X.ravel(),Y.ravel(),np.full(X.size,-3.0)]
loc,ri,_=tt.ray.intersects_location(O,np.tile([0,0,-1.0],(len(O),1)),multiple_hits=False); top=np.full(X.size,np.nan); top[ri]=loc[:,2]
rel=top-hB(Y.ravel()); th=np.full(X.size,np.nan); ok=np.isfinite(top)
loc,ri,_=tt.ray.intersects_location(np.c_[X.ravel(),Y.ravel(),top-0.01][ok],np.tile([0,0,-1.0],(ok.sum(),1)),multiple_hits=True)
idx=np.where(ok)[0]
for j in np.unique(ri):
    d=(top[idx[j]]-0.01)-loc[ri==j][:,2]; d=d[d>0.15]
    if len(d): th[idx[j]]=d.min()+0.01
t0=TM(H); loc0,ri0,_=t0.ray.intersects_location(np.c_[X.ravel(),Y.ravel(),hB(Y.ravel())-0.01],np.tile([0,0,-1.0],(X.size,1)),multiple_hits=False); th0=np.full(X.size,np.nan); th0[ri0]=hB(Y.ravel())[ri0]-loc0[:,2]
cut=rel<-0.05; band=np.abs(X.ravel())<8.0
print('  design on the floor: height %.2f .. %+.2f mm (in the middle band over the track: deepest %.2f)'%(np.nanmin(rel),np.nanmax(rel),np.nanmin(rel[band])))
print('  wall left under the sunken parts: thinnest %.2f mm (floor wall before: thinnest %.2f mm under the design)'%(np.nanmin(th[cut]),np.nanmin(th0[np.abs(rel)>0.05])))
np.save('sn/rel_%s.npy'%TAG,rel.reshape(X.shape)); pickle.dump(dict(xs=xs,yy=yy,yc=yc,DY=DY,cA=cA,cB=cB),open('sn/place_%s.pkl'%TAG,'wb'))
zone=mf.CrossSection.square([40,90]).translate([-20,yN-3]).extrude(15).translate([0,0,-22.0])
print('  change outside the design zone: %.4f mm3'%(((N-H)+(H-N))-zone).volume())
TM(N).export('sn/head_seat_%s.stl'%TAG); TM(N.transform(Ti[:3,:])).export(HOUT)
