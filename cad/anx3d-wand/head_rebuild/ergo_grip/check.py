# Checks of the ergonomic grip against the old grip: nothing removed, bore / socket / d17 hole / tube channel untouched, shutter lane free.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from shapely.geometry import Polygon
OLD3MF,NEWSTL=sys.argv[1:3]; CX,CY=175.0,190.0
o=trimesh.load(OLD3MF,process=False); G0=LM([g for k,g in o.geometry.items() if 'GRIP' in k][0]); H=LM([g for k,g in o.geometry.items() if 'HEAD' in k][0]); _m=pickle.load(open(NEWSTL.replace('.stl','.pkl'),'rb')); G1=LM(trimesh.Trimesh(_m['V'],_m['F'],process=False))
E=pickle.load(open('grip/ergo.pkl','rb')); Z0,Z1=E['Z0'],E['Z1']
print('status %s | bodies %d | old %.0f -> new %.0f mm3 | removed from the old grip: %.4f mm3 | new grip / head overlap %.4f mm3'%(G1.status(),len(G1.decompose()),G0.volume(),G1.volume(),(G0-G1).volume(),(G1^H).volume()))
A=G1-G0; ar=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])
CS=lambda ps: mf.CrossSection([np.asarray(p) for p in ps])
dh=0.0; dch=0.0; dstrip=0.0; nz=0; wmin=[]
for z in np.arange(Z0+0.35,Z1-0.2,0.5):
    p0=[np.asarray(p) for p in G0.slice(float(z)).to_polygons()]; p1=[np.asarray(p) for p in G1.slice(float(z)).to_polygons()]
    h0=sorted([abs(ar(p)) for p in p0 if ar(p)<0]); h1=sorted([abs(ar(p)) for p in p1 if ar(p)<0])
    dh=max(dh,abs(sum(h0)-sum(h1)) if len(h0)==len(h1) else 1e9)
    out0=max([p for p in p0 if ar(p)>0],key=ar); fill0=CS([out0]); hull=CS([np.asarray(Polygon(out0).convex_hull.exterior.coords)[:-1][::-1] if ar(np.asarray(Polygon(out0).convex_hull.exterior.coords)[:-1])<0 else np.asarray(Polygon(out0).convex_hull.exterior.coords)[:-1]])
    notch=hull-fill0; a=A.slice(float(z))

    # the strip straight below the channel: between the two lip tips, from the channel roof down
    low=out0[out0[:,1]<CY-12]; L=low[low[:,0]<CX]; Rr=low[low[:,0]>CX]
    if len(L) and len(Rr) and z<218:
        xl=L[np.argmin(L[:,1]),0]; xr=Rr[np.argmin(Rr[:,1]),0]
        if xr-xl>4: dch=max(dch,((a^notch)^mf.CrossSection.square([xr-xl-0.2,60]).translate([xl+0.1,CY-60])).area())
        if xr-xl>4: dstrip=max(dstrip,(a^mf.CrossSection.square([xr-xl-0.2,40]).translate([xl+0.1,CY-60])).area()); wmin.append((z,xr-xl))
    nz+=1
print('%d cuts along the grip (every 0.5 mm): bore / socket / d17 hole area change, worst cut: %.4f mm2'%(nz,dh))
print('new material inside the tube channel (the hollow between the lips), worst cut: %.4f mm2 | straight below the channel between the lip tips: %.4f mm2'%(dch,dstrip))
wmin=np.array(wmin); print('channel opening between the lip tips (unchanged): %.1f mm at z=%.0f ... %.1f mm at z=%.0f'%(wmin[0,1],wmin[0,0],wmin[-1,1],wmin[-1,0]))
# shutter lane: the shutter rides at r 20.3 between the rails (half-width 12.65 mm = 36 deg) and is put on behind the track end (z 144.5)
t=TM(G1); mx={}
for zr in ((Z0,180.0),(180.0,190.0),(190.0,200.0)):
    m=0
    for z in np.arange(zr[0]+0.1,zr[1],0.5):
        for p in [np.asarray(p) for p in G1.slice(float(z)).to_polygons()]:
            a_=np.degrees(np.arctan2(p[:,0]-CX,p[:,1]-CY)); r=np.hypot(p[:,0]-CX,p[:,1]-CY); k=np.abs(a_)<=40
            if k.any(): m=max(m,r[k].max())
    mx[zr]=m
print('top lane (40 deg each side of the top): highest point z %.1f-180: r %.2f (shutter underside 20.30 -> %.2f mm clear over %.1f mm of length) | z 180-190: %.2f | z 190-200: %.2f'%(Z0,mx[(Z0,180.0)],20.30-mx[(Z0,180.0)],180.0-144.5,mx[(180.0,190.0)],mx[(190.0,200.0)]))
# sizes
for z,nm in ((152.5,'front flare'),(165.0,'index finger'),(180.0,'waist'),(200.0,'ring finger'),(225.0,'pinky'),(245.0,'rear flare'),(270.0,'hose end')):
    p0=max([np.asarray(p) for p in G0.slice(z).to_polygons()],key=ar); p1=max([np.asarray(p) for p in G1.slice(z).to_polygons()],key=ar)
    k=np.abs(p1[:,1]-CY)<8; k0=np.abs(p0[:,1]-CY)<8
    print('   z %.0f %-13s width %.1f -> %.1f mm | top of the grip above the axis %.1f -> %.1f mm'%(z,nm,np.ptp(p0[k0,0]),np.ptp(p1[k,0]),p0[:,1].max()-CY,p1[:,1].max()-CY))
# thinnest wall around the bore in the hand zone (old: bottoms of the engraved pattern)
def minwall(G):
    m=9
    for z in np.arange(153.0,228.0,0.5):
        ps=[np.asarray(p) for p in G.slice(float(z)).to_polygons()]; out=max(ps,key=ar); a_=np.degrees(np.arctan2(out[:,0]-CX,out[:,1]-CY)); r=np.hypot(out[:,0]-CX,out[:,1]-CY); k=np.abs(a_)<115
        m=min(m,r[k].min()-15.5)
    return m
print('thinnest wall over the bore in the hand zone: %.2f mm -> %.2f mm'%(minwall(G0),minwall(G1)))
