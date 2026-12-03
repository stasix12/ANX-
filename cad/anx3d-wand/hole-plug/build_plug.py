# Plug for the two WESTPAK screw holes (one-piece v69 heads, wide + narrow): hole d4.5 x 4.0 + seat d8.0 x 3.0, flat outer face.
# Plug axis z: z=0 = outer face (flush with the handle, printed on the bed), cap d7.8 x 3.0, shank 3.9 long with 6 crush ribs.
# Three grip levels (rib diameter), 1-3 dots on the shank end. Output: one H2D plate with 2 plugs per level.
import sys,numpy as np,trimesh,manifold3d as mf
OUT=sys.argv[1]; HEADS=sys.argv[2:]
CAP_R,CAP_H,CORE_R,SH_L,NR,RW=3.9,3.0,2.05,3.9,6,0.8
LEVELS=[(4.45,'1dot_light'),(4.60,'2dots_medium'),(4.75,'3dots_tight')]
def plug(rib_d,k):
    cap=mf.Manifold.cylinder(CAP_H,CAP_R,CAP_R,128)
    cap=cap-(mf.Manifold.cylinder(0.3,CAP_R+1,CAP_R+1,128)-mf.Manifold.cylinder(0.3,CAP_R-0.3,CAP_R,128))   # 0.3 chamfer at the bed edge (no elephant foot)
    core=mf.Manifold.cylinder(SH_L,CORE_R,CORE_R,96).translate([0,0,CAP_H])
    core=core-(mf.Manifold.cylinder(0.3,CORE_R+1,CORE_R+1,96)-mf.Manifold.cylinder(0.3,CORE_R,CORE_R-0.3,96)).translate([0,0,CAP_H+SH_L-0.3])
    rr=rib_d/2; L=SH_L-0.15
    sec=mf.CrossSection.square([rr-CORE_R+0.3,RW]).translate([CORE_R-0.3,-RW/2])
    rib=sec.extrude(L).translate([0,0,CAP_H])
    lead=mf.Manifold.cylinder(1.0,rr,CORE_R,96).translate([0,0,CAP_H+L-1.0])+mf.Manifold.cylinder(CAP_H+L-1.0,rr,rr,96)   # ribs ramp down over the last 1 mm
    rib=rib^lead
    ribs=None
    for i in range(NR):
        r=rib.rotate([0,0,360.0*i/NR+15]); ribs=r if ribs is None else ribs+r
    P=cap+core+ribs
    for j in range(k):
        a=np.deg2rad(90+120*j) if k>1 else np.pi/2
        P=P-mf.Manifold.sphere(0.38,24).translate([1.0*np.cos(a)*(k>1),1.0*np.sin(a)*(k>1),CAP_H+SH_L+0.05])
    return P
PL=[plug(d,i+1) for i,(d,_) in enumerate(LEVELS)]
for i,(d,n) in enumerate(LEVELS): print('level %d rib d%.2f vol %.1f mm3 genus %d'%(i+1,d,PL[i].volume(),PL[i].genus()), np.round(PL[i].bounding_box(),2))
# fit check in the printed heads: hole axis = x, outer face x=190
for hf in HEADS:
    s=trimesh.load(hf,process=False); g=[v for k_,v in s.geometry.items() if 'HEAD' in k_][0]
    H=mf.Manifold(mf.Mesh(vert_properties=np.asarray(g.vertices,np.float32),tri_verts=np.asarray(g.faces,np.uint32)))
    print('==',hf.split('/')[-1],'head status',H.status())
    cen=[]
    for v in (185.0,):
        sec=g.section(plane_origin=[v,0,0],plane_normal=[1,0,0])
        for e in sec.discrete:
            p=np.asarray(e); c=p.mean(0); r=np.linalg.norm(p-c,axis=1)
            if abs(r.mean()-2.25)<0.1 and r.std()<0.08: cen.append((c[1],c[2]))
    for (yc,zc) in cen:
        M=np.array([[0,0,-1,190.0],[1,0,0,yc],[0,1,0,zc]],float)
        res=[]
        for i,P in enumerate(PL):
            Q=P.transform(M); I=(Q^H); b=np.array(Q.bounding_box())
            capI=(P^mf.Manifold.cylinder(CAP_H,10,10,8)).transform(M)^H
            res.append('L%d grip %.2f mm3 (cap %.2f) x[%.2f..%.2f]'%(i+1,I.volume(),capI.volume(),b[0],b[3]))
        print('  hole y=%.2f z=%.2f: '%(yc,zc)+' | '.join(res))
sc=trimesh.Scene(); CX,CY=175.0,160.0
for i,(d,n) in enumerate(LEVELS):
    for j in range(2):
        q=PL[i].translate([CX+(i-1)*14.0,CY+(j-0.5)*14.0,0]).to_mesh()
        t=trimesh.Trimesh(np.asarray(q.vert_properties)[:,:3].astype(float),np.asarray(q.tri_verts),process=False); assert t.is_watertight
        nm='ANX3D_WESTPAK_hole_plug_L%d_%s_%s'%(i+1,n,'ab'[j]); sc.add_geometry(t,node_name=nm,geom_name=nm)
sc.export(OUT); print('plate ->',OUT)
for i,P in enumerate(PL):
    q=P.to_mesh(); trimesh.Trimesh(np.asarray(q.vert_properties)[:,:3].astype(float),np.asarray(q.tri_verts),process=False).export('pin/plug_L%d.stl'%(i+1))
