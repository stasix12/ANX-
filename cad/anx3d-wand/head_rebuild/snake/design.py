# Cut the snake design out of the Anaconda (its seat frame): R = raised part above the pocket floor, S = sunken part (outline moat + tongue) below it.
import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle
U=LM(trimesh.load('up/ana_seat.stl')); O=pickle.load(open('up/ana_outlines.pkl','rb')); op=O[-0.3]
A1,A0=0.06252,-8.6196; hA=lambda y: A1*y+A0
P=np.array([[0,0,1],[1,0,0],[0,1,0]],float)        # (u=y, v=h, w=x) -> (x,y,h)
def band(y0,y1,d0,d1,x0=-20.0,x1=20.0):
    poly=np.array([[y0,hA(y0)+d0],[y1,hA(y1)+d0],[y1,hA(y1)+d1],[y0,hA(y0)+d1]]); cs=mf.CrossSection([poly if d1>d0 else poly[::-1]])
    return cs.extrude(x1-x0).translate([0,0,x0]).transform(np.c_[P,np.zeros(3)])
Y0,Y1=-48.5,31.5
R=U^band(Y0,Y1,0.02,3.0); S=band(Y0,Y1,-2.6,-0.02)-U
for nm,M in (('raised',R),('sunken',S)):
    for q in sorted(M.decompose(),key=lambda q:-q.volume())[:6]:
        b=np.array(q.bounding_box()); print(nm,'piece vol %.2f x %.1f..%.1f y %.1f..%.1f h %.2f..%.2f'%(q.volume(),b[0],b[3],b[1],b[4],b[2],b[5]))
R=max(R.decompose(),key=lambda q:q.volume())
S_parts=[q for q in S.decompose() if q.volume()>0.5]; S=S_parts[0]
for q in S_parts[1:]: S=S+q
print('opening narrow edge y %.3f, wide edge y %.3f'%(op[:,1].min(),op[:,1].max()))
TM(R).export('sn/R_ana.stl'); TM(S).export('sn/S_ana.stl'); pickle.dump(dict(A1=A1,A0=A0,y_narrow=op[:,1].min(),y_wide=op[:,1].max()),open('sn/design.pkl','wb'))
