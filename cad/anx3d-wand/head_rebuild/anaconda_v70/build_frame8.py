# Click frame v7 for the Big Mamba v70 pocket (Anaconda system): sits on the 2 mm window, top flush with the rim,
# a notch for each of the 11 wall bumps; the bump's 45 deg underside presses on the frame's 45 deg edge -> clamps the window.
# P = preload (how much the bump presses the frame down), K dots on top at the wide end.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
from shapely.geometry import LineString
TAG,OUT,P,K,PW=sys.argv[1],sys.argv[2],float(sys.argv[3]),int(sys.argv[4]),float(sys.argv[5]); HEADS=sys.argv[6:]   # PW = preload at the two wide-end bumps
D=pickle.load(open('bm/pocket_%s.pkl'%TAG,'rb'))
CSl=lambda ps: mf.CrossSection([np.asarray(p) for p in ps])
CSf=lambda p: mf.CrossSection([p if 0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])>0 else p[::-1]])
WL,WU=CSl(D['WL']),CSl(D['WU']); W_fr=WL^WU; RAISE=D['RAISE']
import os
G=0.05; Z0=RAISE+2.0; Z1=5.58; BWI=float(os.environ.get('BWI','2.55'))   # BWI = border width + G (2.55 = the 2.5 mm border of frames v7-v11)
#                # frame on the 2 mm window, top 0.03 under the rim (5.61)
hb=np.array(D['prof_h'])+RAISE                          # bump profile heights (wall contact 3.13, apex 3.93-4.13, top 5.18)
outer=W_fr.offset(-G,mf.JoinType.Round); INNER=W_fr.offset(-BWI,mf.JoinType.Round)
frame=(outer-INNER).extrude(Z1-Z0).translate([0,0,Z0])
for i in range(1,7):     # 0.6 inner top chamfer
    frame=frame-INNER.offset(0.1*i,mf.JoinType.Round).extrude(0.1*(7-i)+0.01).translate([0,0,Z1-0.1*(7-i)])
for i in range(3):       # 0.3 outer top chamfer
    frame=frame-(outer.offset(0.3,mf.JoinType.Round)-outer.offset(-0.1*(i+1),mf.JoinType.Round)).extrude(0.101).translate([0,0,Z1-0.3+0.1*i])
for i in range(4):       # 0.4 lead-in chamfer at the bottom outer edge (slides over the bumps)
    frame=frame-(outer.offset(0.3,mf.JoinType.Round)-outer.offset(-0.1*(4-i),mf.JoinType.Round)).extrude(0.101).translate([0,0,Z0-0.001+0.1*i])
def ring_of(Wcs):
    p=max([np.asarray(q) for q in Wcs.to_polygons()],key=len); return LineString(np.vstack([p,p[:1]]))
def strip(ring,s0,L,half=3.0):
    per=ring.length; pts=[];nrm=[]
    for s in np.linspace(s0-L/2,s0+L/2,int(L/0.25)+2):
        p=np.array(ring.interpolate(s%per).coords[0]); q=np.array(ring.interpolate((s+0.2)%per).coords[0])-np.array(ring.interpolate((s-0.2)%per).coords[0]); q/=np.linalg.norm(q)
        pts.append(p); nrm.append(np.array([q[1],-q[0]]))
    pts=np.array(pts); nrm=np.array(nrm); return CSf(np.vstack([pts+half*nrm,(pts-half*nrm)[::-1]]))
rL=ring_of(WL); NOTCH=0.92
# v8: the catch edge follows the same wall the bump was built on (WL below 4.30, WU above), so every bump presses alike;
# the wide-end wall leans 0.14 mm and with the v7 edge its two bumps only touched.
cut=None
import os; FREE=set(int(v) for v in os.environ.get('FREE','').split(',') if v)
for bi,(s0,bxy) in enumerate(zip(D['bump_s'],D['bump_xy'])):
    st=strip(rL,s0,D['BL']+0.8); Pb=PW if bxy[1]>np.array(D['bump_xy'])[:,1].max()-1.0 else P
    if bi in FREE: Pb=-0.62                      # no catch at this bump: the frame edge is cut back from the bottom
    for z in np.arange(Z0,Z1+0.05,0.05):
        ii=min(NOTCH,max(0.0,z+0.025-(hb[0]+Pb)))
        if ii<=0.005: continue
        Wr=WL if z<4.30 else WU
        sl=((outer.offset(0.5,mf.JoinType.Round)-Wr.offset(-ii,mf.JoinType.Round))^st).extrude(0.051).translate([0,0,z])
        cut=sl if cut is None else cut+sl
frame=frame-cut
ob=np.array(outer.bounds())
frame=frame-mf.Manifold.cube([8,1.5,12]).translate([-4,ob[3]-1.0,0])          # pry notch, wide end centre
cl=max([np.asarray(q) for q in outer.offset(-BWI/2+G/2,mf.JoinType.Round).to_polygons()],key=len)
top=cl[cl[:,1]>ob[3]-6]; top=top[top[:,0]>5.5]; top=top[np.argsort(top[:,0])]
d=np.r_[0,np.cumsum(np.linalg.norm(np.diff(top,axis=0),axis=1))]
for k in range(K):
    s=1.0+2.4*k; pt=np.array([np.interp(s,d,top[:,0]),np.interp(s,d,top[:,1])])
    frame=frame-mf.Manifold.sphere(0.6,24).translate([pt[0],pt[1],Z1+0.25])
frame=max(frame.decompose(),key=lambda q:q.volume())
TM(frame).export(OUT)
print('P %.2f (wide end %.2f) dots %d | frame vol %.0f mm3, %.2f..%.2f above the old seat'%(P,PW,K,frame.volume(),Z0,Z1))
for hf in HEADS:
    tg,f=hf.split(':'); Dh=pickle.load(open('bm/pocket_%s.pkl'%tg,'rb'))
    # shift between this head's seat frame and the frame's (pockets are congruent, offset only)
    b1=np.array(CSl(D['W0']).bounds()); b2=np.array(CSl(Dh['W0']).bounds()); sh=0.5*(b2[:2]+b2[2:])-0.5*(b1[:2]+b1[2:])
    Hs=LM(trimesh.load(f))
    F=frame.translate([sh[0],sh[1],0])
    print('   head %s: seated overlap %.2f mm3 (the catch) | pushing in (frame higher by): %s'%(tg,(F^Hs).volume(),' '.join('%.1f:%.1f'%(dz,(F.translate([0,0,dz])^Hs).volume()) for dz in (0.3,0.6,0.9,1.2,1.5,1.8))))
