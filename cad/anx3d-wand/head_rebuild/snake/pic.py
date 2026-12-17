import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
D=pickle.load(open('bm/pocket_op.pkl','rb')); PL=pickle.load(open('sn/place_op.pkl','rb'))
N=LM(trimesh.load('sn/head_seat_op.stl')); A=LM(trimesh.load('up/ana_seat.stl'))
cropB=mf.Manifold.cube([112,128,34]).translate([-56,-68,-24]); cropA=mf.Manifold.cube([112,128,34]).translate([-56,-62,-20])
tb=TM((N^cropB)); ta=TM((A^cropA).simplify(0.01))
PINK=[1.0,0.62,0.8]; GREY=[0.75,0.75,0.78]
fig=plt.figure(figsize=(44,20),facecolor='white'); gs=fig.add_gridspec(1,4,width_ratios=[1,1,1,0.9])
a=fig.add_subplot(gs[0]); a.imshow(render(ta,rot(0,0),W=1200,fc=np.tile(GREY,(len(ta.faces),1)))); a.axis('off'); a.set_title('Anaconda (your file): snake under the window',fontsize=28)
a=fig.add_subplot(gs[1]); a.imshow(render(tb,rot(0,0),W=1200,fc=np.tile(PINK,(len(tb.faces),1)))); a.axis('off'); a.set_title('Big Mamba v73: same snake, same size,\nstarting at the handle end of the window',fontsize=28)
a=fig.add_subplot(gs[2]); a.imshow(render(tb,rot(25,-50),W=1200,fc=np.tile(PINK,(len(tb.faces),1)))); a.axis('off'); a.set_title('Big Mamba v73 from an angle',fontsize=28)
a=fig.add_subplot(gs[3]); rel=np.load('sn/rel_op.npy'); xs,yy=PL['xs'],PL['yy']
im=a.imshow(np.clip(rel,-2.2,2.3),extent=[xs[0],xs[-1],yy[-1],yy[0]],cmap='RdBu_r',vmin=-2.3,vmax=2.3); cb=plt.colorbar(im,ax=a,fraction=0.05); cb.set_label('mm above (+) / below (-) the floor',fontsize=18)
a.set_title('height map on the Big Mamba floor',fontsize=24); a.set_xlabel('mm',fontsize=16)
plt.tight_layout(); plt.savefig('sn/BigMamba_v73_snake.png',dpi=34,facecolor='white'); print('ok')
