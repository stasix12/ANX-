# Break-away print support under the upper (wide / mouth-end) wall of the window frame, like in the user's Anaconda file:
# a thin wall, vertical when the wand is printed head-up, from the tip of the nozzle floor up to 0.2 mm under the lowest edge
# of the frame ledge, standing on small pegs with saw-tooth cut-outs between them so it snaps off. It closes the air slot: remove before use.
# usage: support.py TAG HEAD_SEAT_IN.stl HEAD_OUT_3MFcoords.stl
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
TAG,HIN,HOUT=sys.argv[1:4]
D=pickle.load(open('bm/pocket_%s.pkl'%TAG,'rb')); T=D['T']; Ti=np.linalg.inv(T); H=LM(trimesh.load(HIN)); t=TM(H)
up=T[:3,:3]@np.array([0,0,1.0]); up=up if up[1]>0 else -up; d=up/np.linalg.norm(up); w=np.array([0,d[2],-d[1]]); e1=np.array([1.0,0,0])
op=max(D['OPEN'],key=len); yc=op[:,1].max(); xs_edge=op[op[:,1]>yc-0.05][:,0]
hit=lambda o,v: (lambda loc: None if len(loc)==0 else loc[np.argmin(np.linalg.norm(loc-np.array(o),axis=1))])(t.ray.intersects_location([o],[v],multiple_hits=True)[0])
hl=hit([0,yc+0.8,-4.0],[0,0,1.0])[2]; C=np.array([0,yc,hl])
sf=np.linalg.norm(hit(C-0.4*d,-d)-C)
print('%s: print-up in the seat frame %s | ledge edge y %.2f h %.2f, straight for x %.1f..%.1f | nozzle floor tip %.2f mm below it along print-up'%(TAG,d.round(3),yc,hl,xs_edge.min(),xs_edge.max(),sf))
TH,GAP,PITCH,PEGW,TOOTH,EMB,NECK=0.6,0.2,3.1,0.8,2.0,0.35,0.6   # as on the Anaconda: 0.8 x 0.6 pegs with a straight neck, then teeth up to 2.0
XW=np.floor((min(-xs_edge.min(),xs_edge.max())-1.0)*2)/2
n=int(np.floor((2*XW-PEGW)/PITCH)); x0=-n*PITCH/2
pts=[(-XW,GAP),(XW,GAP)]                                   # top edge, then the saw-tooth bottom from +x to -x (s grows downward)
bot=[]
for k in range(n,-1,-1):
    xk=x0+k*PITCH
    bot+=[(xk+PEGW/2,sf-NECK),(xk+PEGW/2,sf+EMB),(xk-PEGW/2,sf+EMB),(xk-PEGW/2,sf-NECK)]
    if k>0: bot.append((xk-PITCH/2,sf-TOOTH))
bot=[(XW,sf-TOOTH)]+bot+[(-XW,sf-TOOTH)]
poly=np.array(pts+bot); area=0.5*np.sum(poly[:,0]*np.roll(poly[:,1],-1)-np.roll(poly[:,0],-1)*poly[:,1])
cs=mf.CrossSection([poly if area>0 else poly[::-1]])
slab=cs.extrude(TH).translate([0,0,-TH/2])              # coords (x, s, r)
A=np.c_[e1,-d,w,C]; 
if np.linalg.det(A[:,:3])<0: slab=slab.mirror([0,0,1]); 
wall=slab.transform(A)
ov=(wall^H).volume(); N=H+wall; parts=N.decompose(); N=max(parts,key=lambda q:q.volume())
tn=TM(N); print('  wall %.1f mm wide, %.1f tall, %.1f thick, %d pegs | wall vol %.1f mm3, of it inside the head (peg roots) %.2f | bodies %d, watertight %s, shells %d'%(2*XW,sf-GAP,TH,n+1,wall.volume(),ov,len(parts),tn.is_watertight,len(tn.split(only_watertight=False))))
# gap under the ledge and what touches what
top=wall^mf.Manifold.cube([200,200,200]).translate([-100,-100,C[2]-1.2]); print('  wall top to ledge: closest approach %.2f mm (should be the %.1f gap)'%(float(np.min(trimesh.proximity.closest_point(t,TM(top).vertices)[1])),GAP))
TM(N).export('sup/head_seat_%s.stl'%TAG); TM(wall).export('sup/wall_%s.stl'%TAG); TM(N.transform(Ti[:3,:])).export(HOUT); pickle.dump(dict(C=C,d=d,w=w,sf=sf,XW=XW),open('sup/sup_%s.pkl'%TAG,'wb'))
