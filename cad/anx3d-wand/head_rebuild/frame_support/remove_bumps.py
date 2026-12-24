# Remove the two click bumps on the wide-end (upper) wall of the window pocket: printed head-up their catch faces are flat
# ceilings in mid-air, and frame v11 does not use them. The wall there becomes plain. Seat-frame in, seat-frame out.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from shapely.geometry import LineString
TAG,FIN,FOUT=sys.argv[1:4]
D=pickle.load(open('bm/pocket_%s.pkl'%TAG,'rb')); H=LM(trimesh.load(FIN)); CSl=lambda ps: mf.CrossSection([np.asarray(p) for p in ps])
WL,WU=CSl(D['WL']),CSl(D['WU']); WF=(WL^WU).offset(-0.02,mf.JoinType.Round)
CSf=lambda p: mf.CrossSection([p if 0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])>0 else p[::-1]])
pl=max([np.asarray(q) for q in WL.to_polygons()],key=len); ring=LineString(np.vstack([pl,pl[:1]]))
def strip(s0,L,half=3.0):
    per=ring.length; pts=[];nrm=[]
    for s in np.linspace(s0-L/2,s0+L/2,int(L/0.25)+2):
        p=np.array(ring.interpolate(s%per).coords[0]); q=np.array(ring.interpolate((s+0.2)%per).coords[0])-np.array(ring.interpolate((s-0.2)%per).coords[0]); q/=np.linalg.norm(q)
        pts.append(p); nrm.append(np.array([q[1],-q[0]]))
    pts=np.array(pts); nrm=np.array(nrm); return CSf(np.vstack([pts+half*nrm,(pts-half*nrm)[::-1]]))
bxy=np.array(D['bump_xy']); ymax=bxy[:,1].max(); cut=None; n=0
for s0,p in zip(D['bump_s'],bxy):
    if p[1]>ymax-1.0:
        c=(strip(s0,D['BL']+0.6)^WF).extrude(2.3).translate([0,0,3.0]); cut=c if cut is None else cut+c; n+=1
N=H-cut
# the wide-end wall leans, and the straight wall above h=3.45 (old groove band) sat 0.14 mm further in: a small step facing down in print.
# Blend it: one flat plane from the seat corner up to that band (a wedge, 0 at the seat to 0.14 mm thick).
w0=np.array(W0.bounds()) if False else None
W0=CSl(D['W0']); y0=np.array(W0.bounds())[3]; wfp=max([np.asarray(q) for q in WF.to_polygons()],key=len); yF=wfp[:,1].max(); xs=wfp[wfp[:,1]>yF-0.02][:,0]; XS=min(-xs.min(),xs.max())-0.3
RA=D['RAISE']; poly=np.array([[y0,RA-0.02],[y0+0.4,RA-0.02],[y0+0.4,3.47],[yF,3.47]])
Pm=np.array([[0,0,1],[1,0,0],[0,1,0]],float); wedge=mf.CrossSection([poly if 0.5*np.sum(poly[:,0]*np.roll(poly[:,1],-1)-np.roll(poly[:,0],-1)*poly[:,1])>0 else poly[::-1]]).extrude(2*XS).translate([0,0,-XS]).transform(np.c_[Pm,np.zeros(3)])
v0=N.volume(); N=N+wedge; print('   wide-end wall blended: +%.1f mm3 (wall at the seat y=%.2f, at the top band y=%.2f, over x +-%.1f)'%(N.volume()-v0,y0,yF,XS))
N=max(N.decompose(),key=lambda q:q.volume())
print('%s: %d bumps on the wide end removed, %.1f mm3 | status %s'%(TAG,n,H.volume()-N.volume(),N.status()))
box=mf.CrossSection.square([100,3]).translate([-50,ymax-2.0])
for h in (3.6,4.0,4.6): print('   h %.1f above the old seat: solid inside the wall line along the wide end: before %.2f mm2 -> after %.2f mm2'%(h,((mf.CrossSection([np.asarray(q) for q in H.slice(h).to_polygons()])^WF)^box).area(),((mf.CrossSection([np.asarray(q) for q in N.slice(h).to_polygons()])^WF)^box).area()))
TM(N).export(FOUT)
