# Checks of v82 (knuckle + grip + bell, shutter removed) against v79.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from shapely.geometry import Polygon,Point
OLD3MF,NEWP=sys.argv[1:3]; CX,CY=175.0,190.0
U=LM(list(trimesh.load(OLD3MF,process=False).geometry.values())[0]); m=pickle.load(open(NEWP,'rb')); N=LM(trimesh.Trimesh(m['V'],m['F'],process=False)); ZF,Z1=m['ZF'],m['Z1']
A=N-U; low=mf.Manifold.cube([400,400,ZF-0.05])
print('status %s | bodies %d | old %.0f -> new %.0f mm3 | removed from the old wand: %.4f mm3 | forward of z %.2f (head, window, nozzle): added %.5f, removed %.5f mm3'%(N.status(),len(N.decompose()),U.volume(),N.volume(),(U-N).volume(),ZF-0.05,abs((A^low).volume()),abs(((U-N)^low).volume())))
RBz=[60.0,145.4,146.0,146.5,147.0,147.5,148.0,148.5,149.0,149.3,149.6,150.0,232.0]; RBr=[18.0,18.0,17.56,17.06,16.6,16.25,15.98,15.77,15.63,15.57,15.53,15.5,15.5]
prof=np.array([[0.0,96.0]]+[[r-0.03,z] for r,z in zip(RBr,RBz) if z>=96.0 or True][1:]+[[0.0,232.0]]); prof[1,1]=96.0
bore=mf.Manifold.revolve(mf.CrossSection([prof[::-1] if 0.5*np.sum(prof[:,0]*np.roll(prof[:,1],-1)-np.roll(prof[:,0],-1)*prof[:,1])<0 else prof]),128).translate([CX,CY,0])
print('new material inside the bore (z 96-232, up to 0.03 mm from its wall): %.5f mm3 (bore probe volume %.0f mm3)'%((A^bore).volume(),bore.volume()))
ar=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1]); CS=lambda ps: mf.CrossSection([np.asarray(p) for p in ps])
deep=0.0
for z in np.arange(ZF+0.1,98.4,0.4):
    out0=max([np.asarray(p) for p in U.slice(float(z)).to_polygons() if ar(np.asarray(p))>0],key=ar); deep=max(deep,(A.slice(float(z))^CS([out0]).offset(-1.6,mf.JoinType.Round)).area())
print('front of the knuckle (z %.0f-98.4): new material deeper than 1.6 mm under the old outer surface, worst cut: %.4f mm2'%(ZF,deep))
dh=0.0; dch=0.0; dstrip=0.0; nz=0
for z in np.arange(150.6,Z1-0.2,0.5):
    p0=[np.asarray(p) for p in U.slice(float(z)).to_polygons()]; p1=[np.asarray(p) for p in N.slice(float(z)).to_polygons()]
    h0=sorted([abs(ar(p)) for p in p0 if ar(p)<0]); h1=sorted([abs(ar(p)) for p in p1 if ar(p)<0]); dh=max(dh,abs(sum(h0)-sum(h1)) if len(h0)==len(h1) else 1e9); nz+=1
for z in np.arange(146.1,218.0,0.5):
    out0=max([np.asarray(p) for p in U.slice(float(z)).to_polygons() if ar(np.asarray(p))>0],key=ar); fill0=CS([out0]); hc=np.asarray(Polygon(out0).convex_hull.exterior.coords)[:-1]; notch=CS([hc if ar(hc)>0 else hc[::-1]])-fill0; a=A.slice(float(z))
    lw=out0[out0[:,1]<CY-12]; L=lw[lw[:,0]<CX]; Rr=lw[lw[:,0]>CX]
    if len(L) and len(Rr):
        xl=L[np.argmin(L[:,1]),0]; xr=Rr[np.argmin(Rr[:,1]),0]
        if xr-xl>4: dch=max(dch,((a^notch)^mf.CrossSection.square([xr-xl-0.2,60]).translate([xl+0.1,CY-60])).area()); dstrip=max(dstrip,(a^mf.CrossSection.square([xr-xl-0.2,40]).translate([xl+0.1,CY-60])).area())
print('%d cuts z 150.6-%.0f: bore / hose socket / d17 hole area change, worst cut: %.4f mm2 | new material in the tube channel: %.4f mm2, straight below it: %.4f mm2'%(nz,Z1,dh,dch,dstrip))
def solid_run(M,z,th=0.0):          # along a ray from the axis at angle th: list of (r_in, r_out) solid stretches
    d=np.array([np.sin(np.radians(th)),np.cos(np.radians(th))]); rs=np.arange(10.0,40.0,0.05); pts=np.c_[CX+rs*d[0],CY+rs*d[1]]
    polys=[np.asarray(p) for p in M.slice(float(z)).to_polygons()]; outer=[Polygon(p) for p in polys if ar(p)>0]; holes=[Polygon(p) for p in polys if ar(p)<0]
    ins=np.array([any(o.contains(Point(q)) for o in outer) and not any(h.contains(Point(q)) for h in holes) for q in pts]); runs=[]; k=0
    while k<len(rs):
        if ins[k]:
            j=k
            while j+1<len(rs) and ins[j+1]: j+=1
            runs.append((round(rs[k],2),round(rs[j],2))); k=j+1
        else: k+=1
    return runs
print('the four air slots and the stop-screw hole, on a ray straight up from the axis (solid from r .. to r):')
for z,nm in ((103.4,'slot 1'),(107.4,'slot 2'),(111.4,'slot 3'),(115.4,'slot 4'),(146.4,'stop-screw hole')):
    print('   z %.1f %-16s before %s -> now %s'%(z,nm,solid_run(U,z),solid_run(N,z)))
for z,nm in ((97.0,'head corner'),(120.0,'knuckle'),(134.0,'knuckle peak'),(152.0,'knuckle drop'),(165.0,'index finger'),(190.0,'waist'),(213.0,'ring finger'),(228.0,'pinky'),(246.0,'bell'),(272.0,'hose end')):
    p0=max([np.asarray(p) for p in U.slice(z).to_polygons()],key=ar); p1=max([np.asarray(p) for p in N.slice(z).to_polygons()],key=ar); k=np.abs(p1[:,1]-CY)<8; k0=np.abs(p0[:,1]-CY)<8
    print('   z %.0f %-13s width %.1f -> %.1f mm | top above the axis %.1f -> %.1f mm'%(z,nm,np.ptp(p0[k0,0]),np.ptp(p1[k,0]),p0[:,1].max()-CY,p1[:,1].max()-CY))
def minwall(G):
    mn=9
    for z in np.arange(153.0,228.0,0.5):
        out=max([np.asarray(p) for p in G.slice(float(z)).to_polygons()],key=ar); a_=np.degrees(np.arctan2(out[:,0]-CX,out[:,1]-CY)); r=np.hypot(out[:,0]-CX,out[:,1]-CY); k=np.abs(a_)<115; mn=min(mn,r[k].min()-15.5)
    return mn
print('thinnest wall over the bore in the hand zone: %.2f mm -> %.2f mm'%(minwall(U),minwall(N)))
