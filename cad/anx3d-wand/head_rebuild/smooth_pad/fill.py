# Remove the engraving on the shutter-track pad (text "ANX SoftTouch", frame lines, arrows): fill every recess flush with the pad surface.
# The pad is a cylinder patch (R ~22.6 about a vertical axis). Work in unrolled coordinates (z, s = R*angle, r).
# usage: fill.py HEAD_IN.stl HEAD_OUT.stl TAG
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
FIN,FOUT,TAG=sys.argv[1:4]
t=trimesh.load(FIN); H=LM(t); n=t.face_normals; c=t.triangles_center; a=t.area_faces
best=None
for g in ((175.0,190.016),(175.0,129.98)):
    r=np.hypot(c[:,0]-g[0],c[:,1]-g[1]); k=(np.abs(n[:,2])<0.02)&(np.abs(r-22.6)<0.05)
    if a[k].sum()>200:
        P=c[k][:,:2]; A=np.c_[2*P,np.ones(len(P))]; sol=np.linalg.lstsq(A,(P**2).sum(1),rcond=None)[0]; cx,cy=sol[:2]; R=np.sqrt(sol[2]+cx*cx+cy*cy); sg=1.0 if g[1]>160 else -1.0; zr=(c[k][:,2].min(),c[k][:,2].max())
print('%s: pad axis (%.3f, %.3f), R %.3f, side %+d, z %.1f..%.1f'%(TAG,cx,cy,R,sg,zr[0],zr[1]))
box=mf.Manifold.cube([40,12,zr[1]-zr[0]+6]).translate([cx-20,(cy+13) if sg>0 else (cy-25),zr[0]-3])
loc=(H^box).refine_to_length(0.3)
def unroll(P):
    P=np.asarray(P,float); dx=sg*(P[:,0]-cx); dy=sg*(P[:,1]-cy); return np.c_[P[:,2],R*np.arctan2(dx,dy),np.hypot(dx,dy)]
def roll(P):
    P=np.asarray(P,float); th=P[:,1]/R; return np.c_[cx+sg*P[:,2]*np.sin(th),cy+sg*P[:,2]*np.cos(th),P[:,0]]
U=loc.warp_batch(unroll)
CS=lambda Mm,w: mf.CrossSection([np.asarray(p) for p in Mm.slice(float(w)).to_polygons()])
B=CS(U,R-0.06); A_=CS(U,R-0.56)
# recess floors = flat faces parallel to the pad (radial normal) 0.38-0.47 mm under its surface (text 0.40, lines / arrows 0.45).
# The pad's own rounded shoulder passes through the same depth but its faces are tilted, so it is left alone.
tl=TM(loc); cl=tl.triangles_center; nl=tl.face_normals; rl=np.hypot(cl[:,0]-cx,cl[:,1]-cy); nrl=(nl[:,0]*(cl[:,0]-cx)+nl[:,1]*(cl[:,1]-cy))/rl
sel=(nrl>0.995)&(rl>R-0.47)&(rl<R-0.38)
tris=unroll(tl.vertices)[:,:2][tl.faces[sel]]
ar2=lambda q:0.5*np.sum(q[:,0]*np.roll(q[:,1],-1)-np.roll(q[:,0],-1)*q[:,1])
E=mf.CrossSection([(q if ar2(q)>0 else q[::-1]) for q in tris if abs(ar2(q))>1e-7]).offset(0.01,mf.JoinType.Round)
comps=[q for q in E.decompose() if q.area()>0.03]
print('  pad just under its surface %.1f mm2 | recess floors found: %d pieces, %.1f mm2 in all'%(B.area(),len(comps),sum(q.area() for q in comps)))
E=comps[0]
for q in comps[1:]: E=E+q
PADFULL=(B+E).offset(0.6,mf.JoinType.Round).offset(-0.6,mf.JoinType.Round)    # pad surface + floors + the slanted walls between them
FP=((PADFULL-B).offset(0.1,mf.JoinType.Round)^PADFULL)^A_                    # everything not at surface level, only over solid
fill=FP.extrude(0.75).translate([0,0,R-0.75]).refine_to_length(0.3).warp_batch(roll)
N=H+fill; N=max(N.decompose(),key=lambda q:q.volume()); tn=TM(N)
sh=tn.split(only_watertight=False)
if len(sh)>1:                      # hairline pockets sealed in by the fill: drop them (solid)
    big=max(sh,key=lambda q:len(q.faces)); print('  sealed-in hairline pockets removed: %d (%.3f mm3 in all)'%(len(sh)-1,-sum(q.volume for q in sh if q is not big))); N=LM(big); tn=TM(N)
print('  filled %.1f mm3 | status %s watertight %s shells %d | removed %.4f mm3'%(N.volume()-H.volume(),N.status(),tn.is_watertight,len(tn.split(only_watertight=False)),(H-N).volume()))
# after: recess floors left in the pad zone?
n2=tn.face_normals; c2=tn.triangles_center; a2=tn.area_faces; r2=np.hypot(c2[:,0]-cx,c2[:,1]-cy); nr=(n2[:,0]*(c2[:,0]-cx)+n2[:,1]*(c2[:,1]-cy))/r2
th2=np.degrees(np.arctan2(sg*(c2[:,0]-cx),sg*(c2[:,1]-cy))); zone=(np.abs(th2)<44)&(c2[:,2]>zr[0]-1)&(c2[:,2]<zr[1]+1)
r0=np.hypot(c[:,0]-cx,c[:,1]-cy); nr0=(n[:,0]*(c[:,0]-cx)+n[:,1]*(c[:,1]-cy))/r0; th0=np.degrees(np.arctan2(sg*(c[:,0]-cx),sg*(c[:,1]-cy))); zone0=(np.abs(th0)<44)&(c[:,2]>zr[0]-1)&(c[:,2]<zr[1]+1)
for lab,lo,hi in (('recess floors (0.3-0.6 deep)',R-0.62,R-0.3),('pad surface',R-0.03,R+0.03)):
    print('  %-30s before %.1f mm2 -> after %.1f mm2'%(lab,a[zone0&(nr0>0.95)&(r0>lo)&(r0<hi)].sum(),a2[zone&(nr>0.95)&(r2>lo)&(r2<hi)].sum()))
outside=((N-H)-box).volume(); print('  material added outside the pad box: %.4f mm3'%outside)
tn.export(FOUT); pickle.dump(dict(cx=cx,cy=cy,R=R,sg=sg,zr=zr,E=[np.asarray(p) for p in E.to_polygons()],B=[np.asarray(p) for p in B.to_polygons()]),open('eng/eng_%s.pkl'%TAG,'wb'))
