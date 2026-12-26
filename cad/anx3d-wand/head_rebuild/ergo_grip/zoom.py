import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
m=pickle.load(open('grip/GRIP80.pkl','rb')); G=trimesh.Trimesh(m['V'],m['F'],process=False)
def view(az,el):
    a=np.radians(az); Rz=np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]])
    Bv=np.array([[0,0,1.0],[0,1.0,0],[-1.0,0,0]]); e=np.radians(el); Rx=np.array([[1,0,0],[0,np.cos(e),-np.sin(e)],[0,np.sin(e),np.cos(e)]]); return Rx@Bv@Rz
fig,ax=plt.subplots(2,2,figsize=(44,30),facecolor='white')
for a,(ttl,Rm) in zip(ax.flat,(('side',view(0,0)),('3/4 from below',view(-25,-45)),('from below',view(0,-90)),('3/4 from above, from the hose end',view(-35,30)))):
    a.imshow(render(G,Rm,W=1500)); a.axis('off'); a.set_title(ttl,fontsize=30)
plt.tight_layout(); plt.savefig('grip/zoom.png',dpi=40,facecolor='white'); print('ok')
