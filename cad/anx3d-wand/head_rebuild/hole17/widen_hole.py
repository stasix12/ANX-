# Widen the small (spray-tube) hole at the grip end from 16.2 to 17.0 mm and grow its wall in the same ratio.
# The lobe around the hole (hole + wall + open channel below it) is scaled 17/16.2 in every horizontal section,
# anchored at the hole's edge that faces the big bore: the web to the big bore and the bore itself do not change.
# The hole becomes a straight round D_NEW cylinder (the old one was 16.2 wide but only 16.3 -> 15.5 in the tilt direction):
# along the tilt direction the hole is stretched to D_NEW/cos(tilt) in every horizontal section, the wall behind it x D_NEW/16.2.
# usage: widen_hole.py IN.3mf GEOM_FILTER OUT.stl [D_NEW]
import sys; sys.path.insert(0,'lib')
from rnd import *
from shapely.geometry import Polygon,LineString
from shapely.ops import unary_union
IN,FILT,OUT=sys.argv[1:4]; DNEW=float(sys.argv[4]) if len(sys.argv)>4 else 17.0
o=trimesh.load(IN,process=False); g=[v for k,v in o.geometry.items() if FILT in k][0]; M=LM(g)
ZT=g.bounds[1,2]; XC=175.0
def sl(Mm,z): return [np.asarray(p) for p in Mm.slice(float(z)).to_polygons()]
ar=lambda p:0.5*np.sum(p[:,0]*np.roll(p[:,1],-1)-np.roll(p[:,0],-1)*p[:,1])
# small hole size at the end face
top=sl(M,ZT-0.3); holes=sorted([p for p in top if ar(p)<0],key=lambda p:ar(p)); big,small=holes[0],holes[1]
D0=np.ptp(small[:,0]); S=DNEW/D0; print('end face: big bore %.2f, small hole %.2f x %.2f -> scale %.5f'%(np.ptp(big[:,0]),D0,np.ptp(small[:,1]),S))
side=-1.0 if small[:,1].mean()<big[:,1].mean() else 1.0          # lobe is on the -y (or +y) side of the big bore
zs=np.arange(ZT-52,ZT-0.05,0.5); AY=[];CB=[];RO=[]
for z in zs:
    ps=sl(M,z); outer=[p for p in ps if ar(p)>0]; hol=[p for p in ps if ar(p)<0]
    bg=min(hol,key=ar); cb0=bg.mean(0); yb=bg[:,1].min() if side<0 else bg[:,1].max()        # bore edge facing the lobe
    sol=unary_union([Polygon(p) for p in outer]).difference(unary_union([Polygon(p) for p in hol]))
    seg=sol.intersection(LineString([(XC,cb0[1]-side*0),(XC,cb0[1]+side*80)]))
    segs=[seg] if seg.geom_type=='LineString' else list(seg.geoms)
    web=[s_ for s_ in segs if min(abs(np.array(s_.coords)[:,1]-yb))<0.3]
    ys=np.array(web[0].coords)[:,1]; AY.append(ys.min() if side<0 else ys.max())
    op=max(outer,key=lambda p:abs(ar(p))); far=op[(op[:,1]-cb0[1])*side<-2]
    A=np.c_[2*far[:,0],2*far[:,1],np.ones(len(far))]; sol_=np.linalg.lstsq(A,(far**2).sum(1),rcond=None)[0]; c=sol_[:2]; R=np.sqrt(sol_[2]+c@c)
    CB.append(c); RO.append(R)
AY=np.array(AY); CB=np.array(CB); RO=np.array(RO)
# old hole size along the tilt direction (y) vs depth, and the tilt of the anchored wall
hz=[];hy=[]
for z in np.arange(ZT-30,ZT-0.2,1.0):
    hol=sorted([p for p in sl(M,z) if ar(p)<0],key=ar)
    if len(hol)>1: hz.append(z); hy.append(np.ptp(hol[1][:,1]))
HF=np.polyfit(hz,hy,1); slope=np.polyfit(zs[zs>ZT-30],AY[zs>ZT-30],1)[0]; TILT=np.arctan(abs(slope)); HNEW=DNEW/np.cos(TILT)
print('old hole along the tilt: %.2f at the end, %.2f at 30 mm | wall tilt %.2f deg -> new section %.2f x %.2f (round %.1f square to the axis)'%(np.polyval(HF,ZT),np.polyval(HF,ZT-30),np.degrees(TILT),DNEW,HNEW,DNEW))
print('anchor y (hole edge facing the bore): top %.2f, 20 mm down %.2f, 40 mm down %.2f | big tube outer R %.2f..%.2f'%(AY[-1],AY[-41],AY[-81],RO.min(),RO.max()))
Z0=ZT-52.0
T=M^mf.Manifold.cube([400,400,60]).translate([0,0,Z0]); B=M-mf.Manifold.cube([400,400,60]).translate([0,0,Z0])
T=T.refine_to_length(0.8); print('top chunk tris',T.num_tri())
def f(P):
    P=np.asarray(P,float); x,y,z=P[:,0],P[:,1],P[:,2]
    ay=np.interp(z,zs,AY); cbx=np.interp(z,zs,CB[:,0]); cby=np.interp(z,zs,CB[:,1]); R=np.interp(z,zs,RO)
    d=np.hypot(x-cbx,y-cby)-R
    w=np.clip(d/1.5,0,1)*np.clip((z-(ZT-50.0))/3.0,0,1)*(np.abs(x-XC)<=13.5)*(((y-cby)*side)>14.0)
    h=np.polyval(HF,z); q=(y-ay)*side                    # distance from the anchored edge toward the far side of the lobe
    q2=np.where(q<=0,q,np.where(q<=h,q*HNEW/h,HNEW+S*(q-h)))
    Q=P.copy(); Q[:,0]=x+(S-1)*w*(x-XC); Q[:,1]=y+w*side*(q2-q); return Q
T2=T.warp_batch(f)
N=T2+B; N=max(N.decompose(),key=lambda q:q.volume())
t=TM(N); print('status',N.status(),'watertight',t.is_watertight,'vol %.0f -> %.0f'%(M.volume(),N.volume()),'bounds',t.bounds.round(3).tolist())
t.export(OUT)
# report
for zz in (ZT-0.3,ZT-10,ZT-20,ZT-30):
    for nm,Mm in (('old',M),('new',N)):
        ps=sl(Mm,zz); hol=sorted([p for p in ps if ar(p)<0],key=ar)
        if len(hol)>1:
            b,s_=hol[0],hol[1]; op=max([p for p in ps if ar(p)>0],key=lambda p:abs(ar(p)))
            lob=op[(np.abs(op[:,0]-XC)<14)&((op[:,1]-b.mean(0)[1])*side>18)]
            wall_side=(np.ptp(lob[:,0])-np.ptp(s_[:,0]))/2
            far_h=s_[:,1].min() if side<0 else s_[:,1].max(); far_o=lob[:,1].min() if side<0 else lob[:,1].max(); near_h=s_[:,1].max() if side<0 else s_[:,1].min(); near_b=b[:,1].min() if side<0 else b[:,1].max()
            print('  %d mm from the end, %s: small hole %.2f x %.2f | lobe width %.2f | wall: sides %.2f, far end %.2f | web to big bore %.2f | big bore %.2f'%(round(ZT-zz),nm,np.ptp(s_[:,0]),np.ptp(s_[:,1]),np.ptp(lob[:,0]),wall_side,abs(far_h-far_o),abs(near_b-near_h),np.ptp(b[:,0])))

# round check: cuts square to the hole axis
d=np.array([0.0,slope,1.0]); d/=np.linalg.norm(d)                     # direction along the anchored wall going up
zc=ZT-15.0; ps=sl(N,zc); sm=sorted([p for p in ps if ar(p)<0],key=ar)[1]; p0=np.array([sm[:,0].mean(),0.5*(sm[:,1].min()+sm[:,1].max()),zc])
e3=d; e1=np.array([1.0,0,0]); e2=np.cross(e3,e1); T=np.eye(4); T[:3,:3]=np.vstack([e1,e2,e3]); T[:3,3]=-T[:3,:3]@p0
for nm,Mm in (('old',M),('new',N)):
    Mp=Mm.transform(T[:3,:]); out=[]
    for dz in (10,5,0,-5,-10,-15):
        best=None
        for p in sl(Mp,dz):
            c=p.mean(0)
            if ar(p)<0 and np.hypot(*c)<4: best=p
        if best is not None: r=np.linalg.norm(best-best.mean(0),axis=1); out.append('%+d: %.2f..%.2f'%(dz,2*r.min(),2*r.max()))
    print('  square to the axis (mm along it from 15 mm deep), %s: diameter min..max  '%nm+' | '.join(out))
