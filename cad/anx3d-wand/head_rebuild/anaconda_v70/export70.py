import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
R='/home/user/ANX-/cad/anx3d-wand/'; OUTD='bm/out/'; import os; os.makedirs(OUTD,exist_ok=True)
D=pickle.load(open('bm/pocket_op.pkl','rb')); CSl=lambda ps: mf.CrossSection([np.asarray(p) for p in ps])
W_fr=CSl(D['WL'])^CSl(D['WU']); RAISE=D['RAISE']
# --- perspex / window: 0.15 mm clear of the bump tips (0.80) -> 0.95 in from the wall
ACR=max([np.asarray(p) for p in W_fr.offset(-0.95,mf.JoinType.Round).to_polygons()],key=len)
acs=mf.CrossSection([ACR]); A=acs.extrude(2.0).translate([0,0,RAISE])
for tg in ('op','sc'):
    Dh=pickle.load(open('bm/pocket_%s.pkl'%tg,'rb')); b1=np.array(CSl(D['W0']).bounds()); b2=np.array(CSl(Dh['W0']).bounds()); sh=0.5*(b2[:2]+b2[2:])-0.5*(b1[:2]+b1[2:])
    Hs=LM(trimesh.load('bm/head70_seat_%s.stl'%tg)); Ai=A.translate([sh[0],sh[1],0])
    print('window vs head %s: seated %.3f mm3 | lowering in from above: %s | rests on ledge %.0f mm2'%(tg,(Ai^Hs).volume(),' '.join('%.0f'%(Ai.translate([0,0,dz])^Hs).volume() for dz in (1,2,3,4,5,6)),(acs-CSl(Dh['OPEN'])).area()))
    for k in (1,2,3):
        F=LM(trimesh.load('bm/frame7_%d.stl'%k)).translate([sh[0],sh[1],0]); print('   frame %d vs window overlap %.3f'%(k,(F^Ai).volume()))
W=np.ptp(ACR[:,0]); Hh=np.ptp(ACR[:,1]); print('perspex %.1f x %.1f mm'%(W,Hh))
poly=np.c_[ACR[:,0],-ACR[:,1]]; poly=poly-[0.5*(poly[:,0].min()+poly[:,0].max()),0.5*(poly[:,1].min()+poly[:,1].max())]
base='ANX3D_window_wide-113mm_v70_perspex-2mm'
L=['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES','0','POLYLINE','8','CUT','66','1','70','1']
for x,y in poly: L+=['0','VERTEX','8','CUT','10','%.4f'%x,'20','%.4f'%y]
L+=['0','SEQEND','0','ENDSEC','0','EOF']; open(OUTD+base+'.dxf','w').write('\n'.join(L)+'\n')
m=5; dd='M '+' L '.join('%.3f,%.3f'%(x-poly[:,0].min()+m,poly[:,1].max()-y+m) for x,y in poly)+' Z'
open(OUTD+base+'.svg','w').write('<svg xmlns="http://www.w3.org/2000/svg" width="%.2fmm" height="%.2fmm" viewBox="0 0 %.2f %.2f"><path d="%s" fill="none" stroke="red" stroke-width="0.1"/></svg>\n'%(W+2*m,Hh+2*m,W+2*m,Hh+2*m,dd))
with PdfPages(OUTD+base+'_TEMPLATE_A4_1to1.pdf') as pdf:
    fig=plt.figure(figsize=(210/25.4,297/25.4)); ax=fig.add_axes([0,0,1,1]); ax.set_xlim(0,210); ax.set_ylim(0,297); ax.axis('off')
    cx,cy=105,165; q=np.vstack([poly,poly[:1]])+[cx,cy]
    ax.plot(q[:,0],q[:,1],'k-',lw=0.6); ax.plot([cx-3,cx+3],[cy,cy],'k-',lw=0.3); ax.plot([cx,cx],[cy-3,cy+3],'k-',lw=0.3)
    ax.text(cx,cy+Hh/2+6,'ANX3D Big Mamba v70 window - perspex 2 mm  (%.1f x %.1f mm)'%(W,Hh),ha='center',fontsize=11)
    ax.text(cx,cy+Hh/2+2,'narrow end = toward the handle',ha='center',fontsize=8)
    ax.plot([30,130],[40,40],'k-',lw=1.2)
    for i in range(0,101,10): ax.plot([30+i,30+i],[40,43 if i%50 else 45],'k-',lw=0.6)
    ax.text(80,47,'100 mm check: print at 100% / "Actual size" and measure this line',ha='center',fontsize=8)
    ax.text(105,25,'Cut on the line. Edges: sand smooth. Keep the protective film on while cutting.',ha='center',fontsize=8)
    pdf.savefig(fig); plt.close(fig)
pickle.dump(ACR,open('bm/acr70.pkl','wb'))
