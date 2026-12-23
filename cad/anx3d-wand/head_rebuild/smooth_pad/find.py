import sys; sys.path.insert(0,'lib')
from rnd import *
import collections
f=sys.argv[1]; t=trimesh.load(f); print(f,'faces',len(t.faces),'bounds',t.bounds.round(2).tolist())
n=t.face_normals; c=t.triangles_center; a=t.area_faces
# candidate axis: vertical; search cx,cy by least squares on faces with horizontal normals whose radial distance ~22.6 from a guess
for guess in ((175.0,190.016),(175.0,129.98)):
    r=np.hypot(c[:,0]-guess[0],c[:,1]-guess[1]); k=(np.abs(n[:,2])<0.02)&(np.abs(r-22.6)<0.05)
    if a[k].sum()<50: print('  guess',guess,'pad area %.1f -> no'%a[k].sum()); continue
    P=c[k][:,:2]; A=np.c_[2*P,np.ones(len(P))]; sol=np.linalg.lstsq(A,(P**2).sum(1),rcond=None)[0]; cx,cy=sol[:2]; R=np.sqrt(sol[2]+cx*cx+cy*cy)
    r=np.hypot(c[:,0]-cx,c[:,1]-cy); rad=np.c_[(c[:,0]-cx)/r,(c[:,1]-cy)/r]; nr=n[:,0]*rad[:,0]+n[:,1]*rad[:,1]
    print('  axis (%.3f, %.3f) R %.3f | pad faces area %.1f mm2'%(cx,cy,R,a[(np.abs(r-R)<0.02)&(nr>0.98)].sum()))
    th=np.degrees(np.arctan2(c[:,0]-cx,(c[:,1]-cy)*np.sign(guess[1]-160)))
    for rr,lab in ((R,'pad surface'),(R-0.4,'text floor (0.40 deep)'),(R-0.45,'line / arrow floor (0.45 deep)'),(R-0.6,'0.6 deep')):
        kk=(np.abs(r-rr)<0.012)&(nr>0.98)
        if a[kk].sum()>0.5: print('    %-32s r=%.2f: area %7.1f mm2, angle %.1f..%.1f deg, z %.1f..%.1f'%(lab,rr,a[kk].sum(),th[kk].min(),th[kk].max(),c[kk][:,2].min(),c[kk][:,2].max()))
    # histogram of radial faces by radius near the pad
    kk=(nr>0.98)&(r>20.5)&(r<23.2)&(np.abs(th)<50); h=collections.defaultdict(float)
    for x,y in zip(np.round(r[kk],2),a[kk]): h[x]+=y
    print('    radial faces by radius (area>3):',[(k_,round(v,1)) for k_,v in sorted(h.items()) if v>3])
