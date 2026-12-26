import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
R='/home/user/ANX-/cad/anx3d-wand/'; NEWP,OUTP=sys.argv[1:3]
old=list(trimesh.load(R+'ANX3D_BigMamba_v79_ONE-PART.3mf',process=False).geometry.values())[0]; m=pickle.load(open(NEWP,'rb')); new=trimesh.Trimesh(m['V'],m['F'],process=False)
def view(az,el):   # screen x = along the grip (head left, hose end right), palm side up; az turns the wand about its own axis, el tilts it toward the viewer
    a=np.radians(az); Rz=np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]])
    Bv=np.array([[0,0,1.0],[0,1.0,0],[-1.0,0,0]]); e=np.radians(el); Rx=np.array([[1,0,0],[0,np.cos(e),-np.sin(e)],[0,np.sin(e),np.cos(e)]]); return Rx@Bv@Rz
def crop(t,z0): return TM(LM(t)^mf.Manifold.cube([300,300,300]).translate([0,0,z0]))
COL=(0.90,0.90,0.88); oc,nc=crop(old,95.0),crop(new,95.0)
fig,ax=plt.subplots(2,4,figsize=(72,28),facecolor='white')
P=(('BEFORE (v79): whole wand, side',old,view(0,0)),('NEW: whole wand, side - one part',new,view(0,0)),('BEFORE: grip, side',oc,view(0,0)),('NEW: grip, side',nc,view(0,0)),
   ('NEW: from above (palm side)',nc,view(0,90)),('NEW: 3/4 from above',nc,view(-25,35)),('NEW: from below (finger side, tube channel)',nc,view(0,-90)),('NEW: 3/4 from below',nc,view(-20,-40)))
for a,(ttl,t,Rm) in zip(ax.flat,P):
    a.imshow(render(t,Rm,W=1300,col=COL)); a.axis('off'); a.set_title(ttl,fontsize=34)
plt.tight_layout(); plt.savefig(OUTP,dpi=30,facecolor='white'); print('ok')
