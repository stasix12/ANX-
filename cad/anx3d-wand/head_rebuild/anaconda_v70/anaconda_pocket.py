# Big Mamba v70: window pocket like the Anaconda (v62): seat raised so seat -> rim top = 5.10 (was 5.61),
# the old snap groove filled (straight wall) and 11 click bumps on the wall (12.3 long, 0.8 deep, 45 deg catch).
# usage: anaconda_pocket.py IN.3mf OUT_HEAD.stl TAG
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from matplotlib.path import Path
from shapely.geometry import LineString,Point
IN,OUT,TAG=sys.argv[1:4]
s=trimesh.load(IN,process=False); hk=[k for k in s.geometry if 'HEAD' in k][0]; g=s.geometry[hk]
H=LM(g)
c=g.triangles_center; n=g.face_normals; a=g.area_faces
import collections
d=collections.defaultdict(float)
for q,aa in zip(map(tuple,np.round(n/0.02)*0.02),a): d[q]+=aa
found=None
for q,v in sorted(d.items(),key=lambda x:-x[1])[:40]:
    q=np.array(q); q/=np.linalg.norm(q); k=n@q>np.cos(np.radians(1.0)); hh=c@q; h=collections.defaultdict(float)
    for x,y in zip(np.round(hh[k],1),a[k]): h[x]+=y
    big=[(x,y) for x,y in h.items() if y>400]
    for x,y in big:
        if any(abs(x2-x-5.6)<0.15 for x2,y2 in big): found=(q,x,k,hh)
assert found is not None
ng,hs,k,hh=found; kk=k&(np.abs(hh-hs)<0.3)
P=c[kk]; w=a[kk]; cen=(P*w[:,None]).sum(0)/w.sum(); Q=(P-cen)*np.sqrt(w)[:,None]; _,_,vt=np.linalg.svd(Q,full_matrices=False); ns=vt[2]; ns=ns if ns@ng>0 else -ns
e1=np.array([1.0,0,0]); e1-=(e1@ns)*ns; e1/=np.linalg.norm(e1); e2=np.cross(ns,e1)
o=cen.copy(); bx=g.bounds; o[0]=0.5*(bx[0,0]+bx[1,0])
R=np.vstack([e1,e2,ns]); T=np.eye(4); T[:3,:3]=R; T[:3,3]=-R@o; Ti=np.linalg.inv(T)
S=H.transform(T[:3,:])
CSf=lambda p: mf.CrossSection([p if 0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])>0 else p[::-1]])
def outline(z):
    ps=[np.asarray(p) for p in S.slice(z).to_polygons()]; hs_=[p for p in ps if Path(p).contains_point((0.0,0.0))]
    return sorted(hs_,key=lambda p:abs(0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])))[0]
OPEN=CSf(outline(-0.3)); W0=CSf(outline(0.3)); WL=CSf(outline(3.4)); WU=CSf(outline(5.1)); WG=CSf(outline(4.3))
RIM=5.61; print('%s: seat-plane fit at %.1f | opening %.0f, wall %.0f, groove %.0f mm2 | rim top %.2f'%(TAG,hs,OPEN.area(),W0.area(),WG.area(),RIM))
assert abs(WG.area()-WL.area())>150, 'groove not found'
RAISE=RIM-5.10                                   # Anaconda: seat -> rim top 5.10
add=[]
# 1) fill the old groove: straight wall (lower half like the wall under it, upper half like the lip above it)
WF=(WL^WU).offset(-0.02,mf.JoinType.Round)            # straight wall over the old groove band (overlaps the wall faces, no slivers)
add.append((WG.offset(0.05,mf.JoinType.Round)-WF).extrude(5.08-3.45).translate([0,0,3.45]))
# 2) raise the seat ledge
add.append((W0.offset(0.1,mf.JoinType.Round)-OPEN).extrude(RAISE+0.05).translate([0,0,-0.05]))
# 3) 11 click bumps (positions mapped from the Anaconda, same size and profile)
B=pickle.load(open('bm/bump_pts.pkl','rb'))
def ring_of(Wcs):
    p=max([np.asarray(q) for q in Wcs.to_polygons()],key=len); return LineString(np.vstack([p,p[:1]]))
def strip(ring,s0,L,half=3.0):
    per=ring.length; pts=[];nrm=[]
    for s in np.linspace(s0-L/2,s0+L/2,int(L/0.25)+2):
        p=np.array(ring.interpolate(s%per).coords[0]); q=np.array(ring.interpolate((s+0.2)%per).coords[0])-np.array(ring.interpolate((s-0.2)%per).coords[0]); q/=np.linalg.norm(q)
        pts.append(p); nrm.append(np.array([q[1],-q[0]]))
    pts=np.array(pts); nrm=np.array(nrm); poly=np.vstack([pts+half*nrm,(pts-half*nrm)[::-1]]); return CSf(poly)
BL,BP=12.3,0.80; prof_h=np.array([2.62,3.42,3.62,4.67])+RAISE; prof_q=[0,BP,BP,0]
rL=ring_of(WL); w0b=np.array(W0.bounds()); bc=0.5*(w0b[:2]+w0b[2:]); SS=[rL.project(Point(bc+r)) for r in B['rel']]
bumps=None
for s0 in SS:
    st=strip(rL,s0,BL)
    for z in np.arange(prof_h[0],prof_h[-1],0.05):
        q=np.interp(z+0.025,prof_h,prof_q)
        if q<0.01: continue
        Wr=WL if z<4.30 else WU
        sl=((Wr.offset(0.3,mf.JoinType.Round)-Wr.offset(-q,mf.JoinType.Round))^st).extrude(0.05).translate([0,0,z])
        bumps=sl if bumps is None else bumps+sl
add.append(bumps)
A=add[0]
for x in add[1:]: A=A+x
N=S+A; N=max(N.decompose(),key=lambda q:q.volume())
print('  added %.1f mm3 (groove fill %.1f, seat +%.2f mm %.1f, bumps %.1f)'%(N.volume()-S.volume(),(add[0]-S).volume(),RAISE,(add[1]-S).volume(),(bumps-S).volume()))
# checks: outside of the head unchanged (compare slices of the solid minus the pocket), new pocket numbers
def solid_area(M,z): return mf.CrossSection([np.asarray(p) for p in M.slice(z).to_polygons()]).area()
for z in (0.2,1.0,3.7,4.3,4.9):
    print('  h %.1f: solid area %.1f -> %.1f | pocket outline %.0f -> %.0f'%(z,solid_area(S,z),solid_area(N,z),CSf(outline(z)).area() if z>0 else 0,
          (lambda MM: CSf(sorted([np.asarray(p) for p in MM.slice(z).to_polygons() if Path(np.asarray(p)).contains_point((0.0,0.0))],key=lambda p:abs(0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])))[0]).area())(N)))
outside=(N-S)-(W0.offset(1.0,mf.JoinType.Round)).extrude(10).translate([0,0,-2]); print('  material added outside the pocket zone: %.3f mm3'%outside.volume())
Nw=N.transform(Ti[:3,:]); TM(Nw).export(OUT)
pickle.dump(dict(T=T,WL=[np.asarray(p) for p in WL.to_polygons()],WU=[np.asarray(p) for p in WU.to_polygons()],W0=[np.asarray(p) for p in W0.to_polygons()],
                 OPEN=[np.asarray(p) for p in OPEN.to_polygons()],RAISE=RAISE,bump_s=SS,bump_xy=[np.array(rL.interpolate(s0).coords[0]) for s0 in SS],BL=BL,BP=BP,prof_h=(prof_h-RAISE).tolist()),open('bm/pocket_%s.pkl'%TAG,'wb'))
TM(N).export('bm/head70_seat_%s.stl'%TAG)
