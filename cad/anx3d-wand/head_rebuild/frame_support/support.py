# Break-away print support under the upper (wide / mouth-end) wall of the window frame, like in the user's Anaconda file:
# a thin wall, vertical when the wand is printed head-up, from the tip of the nozzle floor up to 0.2 mm under the lowest edge
# of the frame ledge, standing on small pegs with saw-tooth cut-outs between them so it snaps off. It closes the air slot: remove before use.
# usage: support.py TAG HEAD_SEAT_IN.stl HEAD_OUT_3MFcoords.stl
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
TAG,HIN,HOUT=sys.argv[1:4]; ZTOP=float(sys.argv[4]) if len(sys.argv)>4 else None     # ZTOP: height of the whole wand when it is turned over to print (grip down); omit if the file already stands as printed
D=pickle.load(open('bm/pocket_%s.pkl'%TAG,'rb')); T=D['T']; Ti=np.linalg.inv(T); H=LM(trimesh.load(HIN)); t=TM(H)
up=T[:3,:3]@np.array([0,0,1.0]); up=up if up[1]>0 else -up; d=up/np.linalg.norm(up); w=np.array([0,d[2],-d[1]]); e1=np.array([1.0,0,0])
op=max(D['OPEN'],key=len); yc=op[:,1].max(); xs_edge=op[op[:,1]>yc-0.05][:,0]
hit=lambda o,v: (lambda loc: None if len(loc)==0 else loc[np.argmin(np.linalg.norm(loc-np.array(o),axis=1))])(t.ray.intersects_location([o],[v],multiple_hits=True)[0])
hl=hit([0,yc+0.8,-4.0],[0,0,1.0])[2]; C=np.array([0,yc,hl])
sf=np.linalg.norm(hit(C-0.4*d,-d)-C)
print('%s: print-up in the seat frame %s | ledge edge y %.2f h %.2f, straight for x %.1f..%.1f | nozzle floor tip %.2f mm below it along print-up'%(TAG,d.round(3),yc,hl,xs_edge.min(),xs_edge.max(),sf))
TH,GAP,PITCH,PEGW,TOOTH,EMB,NECK,BEADW,BEADUP,CAPW,CAPH=0.6,0.2,3.1,0.8,2.0,0.35,0.6,0.84,0.85,0.84,0.5   # as on the Anaconda: 0.8 x 0.6 pegs with a straight neck, then teeth up to 2.0
XE=min(-xs_edge.min(),xs_edge.max())-0.05; XW=np.floor((XE-0.8)*2)/2
n=int(np.floor((2*XW-PEGW)/PITCH)); x0=-n*PITCH/2
# The landing is a bead on the frame's lower inner edge, as on the Anaconda (there: 0.84 wide, its flat face 0.09 below the edge,
# 0.85 up into the ledge). Its face goes on a 0.2 mm layer boundary of the print just below the edge.
zc=(Ti@np.r_[C,1.0])[2]; zc=ZTOP-zc if ZTOP is not None else zc
zface=np.floor((zc-0.05)/0.2+1e-9)*0.2; DROP=zc-zface
print('  in the print: frame edge at z=%.2f mm -> bead face at z=%.2f (%.2f below the edge), wall top at z=%.2f (0.2 mm layers)'%(zc,zface,DROP,zface-GAP))
TOP=DROP+GAP                                            # the wall top: GAP under the bead's flat face
pts=[(-XW,TOP),(XW,TOP)]                                   # top edge, then the saw-tooth bottom from +x to -x (s grows downward)
bot=[]
for k in range(n,-1,-1):
    xk=x0+k*PITCH
    bot+=[(xk+PEGW/2,sf-NECK),(xk+PEGW/2,sf+EMB),(xk-PEGW/2,sf+EMB),(xk-PEGW/2,sf-NECK)]
    if k>0: bot.append((xk-PITCH/2,sf-TOOTH))
bot=[(XW,sf-TOOTH)]+bot+[(-XW,sf-TOOTH)]
poly=np.array(pts+bot); area=0.5*np.sum(poly[:,0]*np.roll(poly[:,1],-1)-np.roll(poly[:,0],-1)*poly[:,1])
cs=mf.CrossSection([poly if area>0 else poly[::-1]])
R0=0.0                                                 # centred on the frame edge
slab=cs.extrude(TH).translate([0,0,R0-TH/2])           # coords (x, s, r)
A=np.c_[e1,-d,w,C]; 
if np.linalg.det(A[:,:3])<0: slab=slab.mirror([0,0,1]); 
cap=mf.Manifold.cube([2*XW,CAPH,CAPW]).translate([-XW,TOP,R0-CAPW/2])            # the top 0.5 mm of the wall is 0.8 wide, like the landing above it
bead=mf.Manifold.cube([2*XE,BEADUP+DROP,BEADW]).translate([-XE,-BEADUP,-BEADW/2])   # (x, s, r): from BEADUP above the edge to DROP below it
if np.linalg.det(A[:,:3])<0: cap=cap.mirror([0,0,1]); bead=bead.mirror([0,0,1])
wall=(slab+cap).transform(A); bead=bead.transform(A)
H0=H; H=H+bead; H=max(H.decompose(),key=lambda q:q.volume()); t=TM(H)
bo=np.array((bead-H0).bounding_box()); print('  bead on the frame: %.1f mm3 added (%.1f of it inside the ledge = fused) | sticks into the window opening %.2f mm, below the ledge underside %.2f mm'%((H.volume()-H0.volume()),(bead^H0).volume(),C[1]-bo[1],C[2]-bo[2]))
ov=(wall^H).volume(); N=H+wall; parts=N.decompose(); N=max(parts,key=lambda q:q.volume())
tn=TM(N); print('  wall %.1f mm wide, %.1f tall, %.1f thick, %d pegs | wall vol %.1f mm3, of it inside the head (peg roots) %.2f | bodies %d, watertight %s, shells %d'%(2*XW,sf-TOP,TH,n+1,wall.volume(),ov,len(parts),tn.is_watertight,len(tn.split(only_watertight=False))))
# gap under the ledge and what touches what
tw=TM(wall); dn=(t.face_normals@d<-0.999)&(np.abs(t.triangles_center[:,0])<XE)&(np.abs((t.triangles_center-C)@d+DROP)<0.03); upf=(tw.face_normals@d>0.999)&((tw.triangles_center-C)@d>-1.0)
print('  frame face straight above the wall (facing down in print): %.1f mm2 = %.2f mm wide over %.1f mm | wall top (facing up): %.2f mm wide over %.1f mm | gap between them %.2f mm'%(t.area_faces[dn].sum(),t.area_faces[dn].sum()/(2*XE),2*XE,tw.area_faces[upf].sum()/(2*XW),2*XW,np.median((t.triangles_center[dn]-C)@d)-np.median((tw.triangles_center[upf]-C)@d)))
r_f=(t.triangles_center[dn]-C)@w; r_w=(tw.triangles_center[upf]-C)@w; print('  across the wall: frame face spans %.2f..%.2f, wall top spans %.2f..%.2f (0 = the old edge)'%(t.vertices[np.unique(t.faces[dn])].dot(w).min()-C@w,t.vertices[np.unique(t.faces[dn])].dot(w).max()-C@w,tw.vertices[np.unique(tw.faces[upf])].dot(w).min()-C@w,tw.vertices[np.unique(tw.faces[upf])].dot(w).max()-C@w))
TM(N).export('sup/head_seat_%s.stl'%TAG); TM(wall).export('sup/wall_%s.stl'%TAG); TM(bead).export('sup/bead_%s.stl'%TAG); TM(N.transform(Ti[:3,:])).export(HOUT); pickle.dump(dict(C=C,d=d,w=w,sf=sf,XW=XW,XE=XE,DROP=DROP,TOP=TOP),open('sup/sup_%s.pkl'%TAG,'wb'))
