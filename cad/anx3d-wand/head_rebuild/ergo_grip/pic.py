import sys; sys.path.insert(0,'lib')
from rnd import *
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
R='/home/user/ANX-/cad/anx3d-wand/'; GF=sys.argv[1]; OUTP=sys.argv[2]
s=trimesh.load(R+'ANX3D_BigMamba_v79_one-piece_2-colours.3mf',process=False)
H=[g for k,g in s.geometry.items() if 'HEAD' in k][0]; G0=[g for k,g in s.geometry.items() if 'GRIP' in k][0]; G1=trimesh.load(GF)
# keep only the part of the head near the grip for a closer look
Hc=TM(LM(H)^mf.Manifold.cube([200,200,60]).translate([75,90,100]))
def scene(G):
    m=trimesh.util.concatenate([Hc,G]); fc=np.vstack([np.tile([0.93,0.62,0.80],(len(Hc.faces),1)),np.tile([0.86,0.86,0.88],(len(G.faces),1))]); return m,fc
def view(az,el):   # screen x = along the grip (head left, hose end right), palm side up; az turns the wand about its own axis, el tilts it toward the viewer
    a=np.radians(az); Rz=np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]])
    Bv=np.array([[0,0,1.0],[0,1.0,0],[-1.0,0,0]]); e=np.radians(el); Rx=np.array([[1,0,0],[0,np.cos(e),-np.sin(e)],[0,np.sin(e),np.cos(e)]])
    return Rx@Bv@Rz
fig,ax=plt.subplots(2,3,figsize=(54,24),facecolor='white')
m0,f0=scene(G0); m1,f1=scene(G1)
for a,(ttl,m,f,Rm) in zip(ax.flat,(('before (v79): side',m0,f0,view(0,0)),('new grip: side',m1,f1,view(0,0)),('new grip: from above (palm side)',m1,f1,view(0,90)),
                                   ('new grip: 3/4 from above',m1,f1,view(-25,35)),('new grip: from below (finger side, tube channel)',m1,f1,view(0,-90)),('new grip: 3/4 from below',m1,f1,view(-20,-40)))):
    a.imshow(render(m,Rm,W=1300,fc=f)); a.axis('off'); a.set_title(ttl,fontsize=30)
plt.tight_layout(); plt.savefig(OUTP,dpi=36,facecolor='white'); print('ok')
