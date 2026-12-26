import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
m=pickle.load(open(sys.argv[1],'rb')); G=TM(LM(trimesh.Trimesh(m['V'],m['F'],process=False))^mf.Manifold.cube([300,300,300]).translate([0,0,62.0]))
def view(az,el):
    a=np.radians(az); Rz=np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]])
    Bv=np.array([[0,0,1.0],[0,1.0,0],[-1.0,0,0]]); e=np.radians(el); Rx=np.array([[1,0,0],[0,np.cos(e),-np.sin(e)],[0,np.sin(e),np.cos(e)]]); return Rx@Bv@Rz
fig,ax=plt.subplots(2,2,figsize=(46,30),facecolor='white')
for a,(ttl,Rm) in zip(ax.flat,(('side',view(0,0)),('like the reference photo: from the side, a little from above',view(8,28)),('from above',view(0,90)),('3/4 from below',view(-25,-45)))):
    a.imshow(render(G,Rm,W=1600,col=(0.9,0.9,0.88))); a.axis('off'); a.set_title(ttl,fontsize=30)
plt.tight_layout(); plt.savefig(sys.argv[2],dpi=40,facecolor='white'); print('ok')
