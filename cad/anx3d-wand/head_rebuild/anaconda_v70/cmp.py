import sys; sys.path.insert(0,'lib')
from rnd import *
import pickle,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from shapely.geometry import LineString,Point
A=pickle.load(open('up/ana_bumps.pkl','rb')); Oa=pickle.load(open('up/ana_outlines.pkl','rb'))
O=pickle.load(open('bm/outl_op.pkl','rb')); W=O[1.0]; ring=LineString(np.vstack([W,W[:1]])); per=ring.length
Wa=A['W']; ra=LineString(np.vstack([Wa,Wa[:1]]))
fig,ax=plt.subplots(1,1,figsize=(14,16))
ax.plot(*np.vstack([W,W[:1]]).T,'b-',label='Big Mamba v69 wall (seat frame)'); ax.plot(*np.vstack([O[-1.0],O[-1.0][:1]]).T,'b:',label='BM window opening')
ax.plot(*np.vstack([Wa,Wa[:1]]).T,'r-',label='Anaconda wall'); ax.plot(*np.vstack([Oa[-1.0],Oa[-1.0][:1]]).T,'r:')
xa0=0.5*(Wa[:,0].min()+Wa[:,0].max()); hwa=0.5*np.ptp(Wa[:,0]); hwb=0.5*np.ptp(W[:,0])
ya0,ya1=Wa[:,1].min(),Wa[:,1].max(); yb0,yb1=W[:,1].min(),W[:,1].max()
out=[]; pts=[]
for r in A['res']:
    sa=r[0]+r[1]/2; ca=np.array(ra.interpolate(sa%ra.length).coords[0])
    m=np.array([(ca[0]-xa0)/hwa*hwb, yb0+(ca[1]-ya0)*(yb1-yb0)/(ya1-ya0)])
    s=ring.project(Point(m)); cb=np.array(ring.interpolate(s).coords[0]); out.append(s); pts.append(cb)
    ax.plot(*ca,'ro'); ax.plot(*cb,'bs'); ax.text(cb[0]+1,cb[1],'%.0f'%s,color='b')
ax.set_aspect('equal'); ax.grid(alpha=.3); ax.legend(); plt.savefig('bm/cmp.png',dpi=50)
print('BM wall perimeter %.1f, bump centres (arc):'%per,np.round(sorted(out),1))
bc=0.5*(W.min(0)+W.max(0)); pickle.dump(dict(rel=[q-bc for q in pts]),open('bm/bump_pts.pkl','wb')); print('rel',np.round([q-bc for q in pts],2).tolist())
