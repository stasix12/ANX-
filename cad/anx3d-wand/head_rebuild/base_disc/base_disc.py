# Anti-fall base disc for printing the one-piece wand standing on its grip end (like the user's Anaconda v62 file):
# disc d124 x 1.6 mm on the bed, fused to the grip only in the first 0.5 mm (0.5 mm overlap under the rim);
# above that a 1.0 mm gap all round the grip, so it cuts / snaps off along the groove. Touches the bed and the grip's bottom edge only.
# usage: base_disc.py IN.3mf OUT.3mf
import sys; sys.path.insert(0,'lib')
from rnd import *
IN,OUT=sys.argv[1:3]
o=trimesh.load(IN,process=False); gk=[k for k in o.geometry if 'GRIP' in k][0]; hk=[k for k in o.geometry if 'HEAD' in k][0]
g=o.geometry[gk]; h=o.geometry[hk]; ZT=g.bounds[1,2]
com=(g.volume*g.center_mass+h.volume*h.center_mass)/(g.volume+h.volume)
ar=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])
G=LM(g); foot=max([np.asarray(p) for p in G.slice(float(ZT-0.05)).to_polygons()],key=lambda p:abs(ar(p))); fc=0.5*(foot.min(0)+foot.max(0))
cy=0.5*(fc[1]+com[1]); CX,CY=175.0,160.0                      # disc centre: between the footprint centre and the centre of mass
F=np.array([[1,0,0,CX-fc[0]],[0,-1,0,CY+cy],[0,0,-1,ZT]],float)    # flip: grip end down on z=0
Gf=G.transform(F); Hf=LM(h).transform(F)
def outl(z): return mf.CrossSection([max([np.asarray(p) for p in Gf.slice(float(z)).to_polygons()],key=lambda p:abs(ar(p)))])
R,T0,T1,OV,GAP=62.0,0.5,1.6,0.5,1.0
circ=mf.CrossSection.circle(R,256).translate([CX,CY])
D0=(circ-outl(0.05).offset(-OV,mf.JoinType.Round)).extrude(T0)
D1=(circ-outl(1.2).offset(GAP,mf.JoinType.Round)).extrude(T1-T0).translate([0,0,T0])
disc=D0+D1
# keep the two holes open through the disc
holes=mf.CrossSection([np.asarray(p)[::-1] for p in Gf.slice(0.25).to_polygons() if ar(np.asarray(p))<0]); disc=disc-holes.extrude(T1)
N=Gf+disc; N=max(N.decompose(),key=lambda q:q.volume())
tg=TM(N); th=TM(Hf); assert tg.is_watertight and th.is_watertight
cf=F[:3,:3]@com+F[:3,3]
print('flipped: grip z %.2f..%.2f, head z %.2f..%.2f, total height %.1f'%(tg.bounds[0,2],np.array(Gf.bounding_box())[5],th.bounds[0,2],th.bounds[1,2],th.bounds[1,2]))
print('footprint %.1f x %.1f mm (%.0f mm2 solid) -> with disc d%.0f: bed contact %.0f mm2'%(np.ptp(foot[:,0]),np.ptp(foot[:,1]),mf.CrossSection([np.asarray(p) for p in Gf.slice(0.1).to_polygons()]).area(),2*R,mf.CrossSection([np.asarray(p) for p in N.slice(0.1).to_polygons()]).area()))
print('centre of mass over the bed at (%.1f, %.1f), %.0f mm high; disc centre (%.1f, %.1f); distance to disc edge %.0f mm'%(cf[0],cf[1],cf[2],CX,CY,R-np.hypot(cf[0]-CX,cf[1]-CY)))
print('disc volume %.0f mm3 (%.1f g ABS) | attached ring: overlap %.2f mm3 | head/grip overlap %.4f'%(disc.volume(),disc.volume()*1.05e-3,(disc^Gf).volume(),(Hf^N).volume()))
allb=np.vstack([tg.bounds,th.bounds]); print('plate bounds x %.1f..%.1f y %.1f..%.1f'%(allb[:,0].min(),allb[:,0].max(),allb[:,1].min(),allb[:,1].max()))
sc=trimesh.Scene(); sc.add_geometry(th,node_name=hk,geom_name=hk); nm=gk+'+base-disc'; sc.add_geometry(tg,node_name=nm,geom_name=nm); sc.export(OUT)
tg.export('disc/grip_disc.stl'); th.export('disc/head_flip.stl'); TM(disc).export('disc/disc_only.stl')
