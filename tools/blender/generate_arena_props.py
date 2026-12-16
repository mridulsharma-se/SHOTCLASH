#!/usr/bin/env python3
"""Generate and inspect the original SHOTCLASH arena-prop GLB pack.
Run from repo root: blender --background --python tools/blender/generate_arena_props.py -- --output client/public/assets/environment --preview-dir /tmp/shotclash-props
All exports are decorative only: no collision, placement, map, spawn or gameplay geometry is created.
"""
from __future__ import annotations
import argparse, addon_utils, hashlib, json, math, random, sys
from array import array
from datetime import datetime, timezone
from pathlib import Path
import bpy
from mathutils import Vector

MATS={
 'graphite':((43,51,55),.78,.48),'steel':((112,124,128),.88,.34),'orange':((169,83,43),.42,.68),'concrete':((112,112,105),.02,.94),
 'olive':((83,94,65),.28,.82),'navy':((40,61,78),.32,.72),'red':((116,51,46),.28,.78),'wood':((143,105,63),0,.88),
 'rust':((112,65,43),.68,.82),'rubber':((29,34,34),.02,.96),'hazard':((181,147,59),.12,.72),'label':((194,184,157),0,.90),
 'galvanized':((133,143,143),.84,.48),'cyan':((43,105,119),.45,.28),'green':((75,116,75),.22,.48),'dark':((23,28,30),.45,.68),
}
NAMES=list(MATS); INDEX={n:i for i,n in enumerate(NAMES)}; ATLAS=128; TILE=32

def args():
 a=sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
 p=argparse.ArgumentParser(); p.add_argument('--output',default='client/public/assets/environment'); p.add_argument('--preview-dir',default=None); return p.parse_args(a)

def clear():
 bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)

def atlases():
 base=bpy.data.images.new('SC shared worn base-colour atlas',width=ATLAS,height=ATLAS,alpha=False); base.colorspace_settings.name='sRGB'
 mr=bpy.data.images.new('SC shared metallic-roughness atlas',width=ATLAS,height=ATLAS,alpha=False); mr.colorspace_settings.name='Non-Color'
 bp=array('f'); mp=array('f'); rng=random.Random(4217)
 for y in range(ATLAS):
  for x in range(ATLAS):
   tile=(y//TILE)*4+x//TILE; name=NAMES[tile]; color,metal,rough=MATS[name]; lx=x%TILE; ly=y%TILE
   grain=math.sin(lx/4+tile)*.012+math.sin(ly/7)*.012+(rng.random()-.5)*.018
   shade=1-.08*ly/TILE; scuff=-.08 if rng.random()<.006 else 0
   bp.extend([max(0,min(1,(c/255+grain+scuff)*shade)) for c in color]); bp.append(1)
   mp.extend([1,rough+(rng.random()-.5)*.025,metal+(rng.random()-.5)*.02,1])
 base.pixels.foreach_set(bp); base.pack(); mr.pixels.foreach_set(mp); mr.pack(); return base,mr

def materials(base,mr):
 out={}
 for name,(color,metal,rough) in MATS.items():
  m=bpy.data.materials.new('SC / '+name.replace('_',' ').title()); m.diffuse_color=(*[v/255 for v in color],1); m.use_nodes=True
  n=m.node_tree.nodes; l=m.node_tree.links; n.clear(); o=n.new('ShaderNodeOutputMaterial'); bs=n.new('ShaderNodeBsdfPrincipled')
  t=n.new('ShaderNodeTexImage'); t.image=base; t.interpolation='Linear'; r=n.new('ShaderNodeTexImage'); r.image=mr; r.interpolation='Linear'; sep=n.new('ShaderNodeSeparateColor'); sep.mode='RGB'
  l.new(t.outputs['Color'],bs.inputs['Base Color']); l.new(r.outputs['Color'],sep.inputs['Color']); l.new(sep.outputs['Green'],bs.inputs['Roughness']); l.new(sep.outputs['Blue'],bs.inputs['Metallic']); l.new(bs.outputs['BSDF'],o.inputs['Surface']); out[name]=m
 return out

class Build:
 def __init__(self,mats): self.mats=mats; self.parts=[]
 def box(self,c,s,mat,b=.012,r=(0,0,0)):
  bpy.ops.mesh.primitive_cube_add(size=1,location=c); o=bpy.context.object; o.dimensions=s; o.rotation_euler=r
  bpy.ops.object.transform_apply(location=False,rotation=True,scale=True); o.data.materials.append(self.mats[mat])
  if b>0:
   mod=o.modifiers.new('Machined bevels','BEVEL'); mod.width=min(b,min(s)*.22); mod.segments=2; mod.profile=.5
   bpy.context.view_layer.objects.active=o; bpy.ops.object.modifier_apply(modifier=mod.name)
   wn=o.modifiers.new('Weighted corner normals','WEIGHTED_NORMAL'); bpy.ops.object.modifier_apply(modifier=wn.name)
  self.parts.append(o); return o
 def cyl(self,c,rad,depth,mat,axis='Z',n=16):
  rot=(0,0,0) if axis=='Z' else ((0,math.pi/2,0) if axis=='X' else (math.pi/2,0,0))
  bpy.ops.mesh.primitive_cylinder_add(vertices=n,radius=rad,depth=depth,location=c,rotation=rot); o=bpy.context.object; o.data.materials.append(self.mats[mat])
  mod=o.modifiers.new('Turned edge radii','BEVEL'); mod.width=min(.004,rad*.12); mod.segments=2; bpy.context.view_layer.objects.active=o; bpy.ops.object.modifier_apply(modifier=mod.name)
  for p in o.data.polygons: p.use_smooth=len(p.vertices)==4
  self.parts.append(o); return o
 def tor(self,c,R,r,mat,axis='Z',seg=20):
  rot=(0,0,0) if axis=='Z' else ((0,math.pi/2,0) if axis=='X' else (math.pi/2,0,0))
  bpy.ops.mesh.primitive_torus_add(major_segments=seg,minor_segments=6,major_radius=R,minor_radius=r,location=c,rotation=rot); o=bpy.context.object; o.data.materials.append(self.mats[mat])
  for p in o.data.polygons:p.use_smooth=True
  self.parts.append(o); return o
 def rod(self,a,b,r,mat,n=10):
  a,b=Vector(a),Vector(b); d=b-a; mid=(a+b)/2
  bpy.ops.mesh.primitive_cylinder_add(vertices=n,radius=r,depth=d.length,location=mid); o=bpy.context.object; o.rotation_euler=d.to_track_quat('Z','Y').to_euler(); o.data.materials.append(self.mats[mat]); self.parts.append(o); return o
 def label(self,c,s):
  x,y,z=c; sx,sy,sz=s; self.box(c,s,'label',.002)
  self.box((x-sx*.30,y-sy*.1,z+sz*.55),(sx*.2,sy*.045,sz*.18),'dark',.001)
  for i in range(10): self.box((x-sx*.30+i*sx*.052,y+sy*.20,z+sz*.58),(sx*(.012 if i%3 else .02),sy*.2,sz*.2),'dark',.0005)
 def barrel(self,mat='orange'):
  self.cyl((0,0,.45),.285,.90,mat,'Z',20)
  for z in (.12,.42,.76):self.tor((0,0,z),.286,.018,'galvanized')
  self.cyl((0,0,.91),.266,.035,'steel','Z',20); self.tor((0,0,.92),.25,.012,'dark')
  self.cyl((.12,-.06,.94),.045,.028,'galvanized'); self.tor((.12,-.06,.956),.032,.006,'dark')
  self.cyl((-.12,.08,.94),.026,.028,'galvanized'); self.label((0,-.289,.50),(.30,.012,.22))
  for i in range(8):
   a=2*math.pi*i/8; self.box((.282*math.cos(a),.282*math.sin(a),.58),(.018,.018,.18),'rust',.003,(0,0,a))
 def pallet(self,wood=False):
  mat='wood' if wood else 'galvanized'
  for i in range(7):
   y=-.42+i*.14; self.box((0,y,.15),(1.18,.105,.065),mat,.012); self.box((0,y,.19),(1.1,.012,.012),'steel',.003)
  for x in (-.43,0,.43): self.box((x,0,.075),(.16,.92,.12),'wood' if wood else 'graphite',.018); self.box((x,0,.025),(.18,.95,.035),'rubber' if wood else 'steel',.008)
 def metal_pallet(self): self.pallet(False)
 def freight_pallet(self): self.pallet(True)
 def metal_drum(self):
  self.barrel('olive'); self.tor((0,0,.34),.289,.014,'hazard'); self.box((0,-.292,.25),(.22,.012,.055),'red',.004)
 def cabinet(self):
  self.box((0,0,.68),(.92,.48,1.28),'graphite',.045); self.box((0,-.252,.68),(.8,.025,1.13),'steel'); self.box((0,-.273,.68),(.74,.012,1.07),'graphite')
  self.box((-.18,-.284,.88),(.34,.018,.22),'dark'); self.box((-.18,-.297,.88),(.29,.008,.15),'cyan')
  for i in range(7):self.box((.18,-.293,.98-i*.045),(.28,.012,.014),'galvanized',.004)
  for z in (.48,.52,.56):self.cyl((-.18,-.302,z),.018,.014,'green' if z==.52 else 'orange','Y',10)
  for z in (.18,1.18):self.cyl((-.43,-.275,z),.045,.035,'galvanized','Y',12);self.box((-.43,-.302,z),(.11,.018,.025),'dark')
  for z in (.18,1.12):self.box((.4,-.275,z),(.045,.05,.12),'steel')
  self.label((.19,-.292,.34),(.27,.012,.13))
  for x in (-.34,.34):
   for y in (-.14,.14):self.box((x,y,.045),(.13,.14,.09),'dark')
  for x in (-.25,.25):self.cyl((x,.245,.18),.035,.12,'galvanized','Y',12)
 def vent(self):
  self.box((0,0,.53),(1.42,.88,.92),'graphite',.06); self.box((0,-.455,.53),(1.25,.035,.78),'steel')
  self.tor((0,-.49,.55),.31,.035,'galvanized','Y',28); self.cyl((0,-.485,.55),.275,.035,'dark','Y',28)
  for i in range(5):
   a=2*math.pi*i/5; self.rod((.04*math.cos(a),-.535,.55+.04*math.sin(a)),(.27*math.cos(a+.6),-.535,.55+.27*math.sin(a+.6)),.025,'steel')
  self.cyl((0,-.55,.55),.065,.08,'orange','Y',16)
  for i in range(12):
   a=2*math.pi*i/12; self.rod((.30*math.cos(a),-.55,.55+.30*math.sin(a)),(0,-.55,.55),.006,'galvanized',6)
  for i in range(8):self.box((.718,-.18,.2+i*.085),(.018,.48,.025),'steel',.004)
  for x in (-.56,.56):
   for y in (-.31,.31):self.box((x,y,.055),(.16,.15,.11),'dark')
  self.label((-.38,-.482,.18),(.30,.012,.12))
 def spool(self):
  for x in (-.29,.29):
   self.cyl((x,0,.48),.43,.075,'wood','X',24);self.tor((x+(-.04 if x<0 else .04),0,.48),.39,.025,'steel','X',24)
   for i in range(8):
    a=2*math.pi*i/8;self.cyl((x,.34*math.cos(a),.48+.34*math.sin(a)),.022,.09,'galvanized','X',10)
  self.cyl((0,0,.48),.15,.53,'wood','X',20)
  for i in range(7):self.tor((-.22+i*.073,0,.48),.205,.014,'rubber','X',24)
  self.cyl((-.34,0,.48),.07,.018,'galvanized','X');self.cyl((.34,0,.48),.07,.018,'galvanized','X')
 def warning(self):
  self.box((0,0,.06),(.42,.34,.12),'graphite');self.cyl((0,0,.52),.045,.78,'galvanized')
  self.box((0,0,.93),(.52,.22,.18),'graphite')
  for i,mat in enumerate(('orange','hazard','green')):
   x=-.16+i*.16;self.cyl((x,-.01,1.08),.07,.10,mat);self.tor((x,-.01,1.13),.065,.009,'galvanized')
  self.label((0,-.118,.91),(.22,.01,.07))
 def pipes(self):
  for row in range(2):
   for col in range(3):
    y=(col-1)*.22;z=.18+row*.23;self.cyl((0,y,z),.085,1.22,'galvanized','X',16);self.tor((-.59,y,z),.078,.012,'steel','X');self.tor((.59,y,z),.078,.012,'steel','X')
  for x in (-.38,.38):self.box((x,0,.40),(.07,.72,.035),'orange');self.box((x,0,.40),(.08,.08,.06),'galvanized')
 def barrier(self):
  self.box((0,0,.12),(1.75,.62,.24),'concrete',.035);self.box((0,0,.40),(1.58,.42,.40),'concrete',.06);self.box((0,0,.63),(1.42,.27,.12),'concrete',.035)
  for x in (-.55,-.18,.18,.55):self.box((x,-.218,.42),(.16,.018,.18),'orange',.012,(0,0,-.18 if x<0 else .18))
  self.label((.42,-.225,.19),(.34,.012,.10))
 def fan(self):
  self.box((0,0,.66),(.62,.12,.72),'graphite',.035);self.box((0,-.085,.66),(.48,.045,.56),'steel')
  self.tor((0,-.16,.68),.25,.025,'galvanized','Y',24);self.cyl((0,-.16,.68),.22,.04,'dark','Y',24)
  for i in range(5):
   a=2*math.pi*i/5;self.rod((.035*math.cos(a),-.195,.68+.035*math.sin(a)),(.23*math.cos(a+.5),-.195,.68+.23*math.sin(a+.5)),.035,'steel')
  self.cyl((0,-.22,.68),.052,.08,'orange','Y',16)
  for i in range(16):
   a=2*math.pi*i/16;self.rod((.25*math.cos(a),-.20,.68+.25*math.sin(a)),(0,-.20,.68),.004,'galvanized',5)
 def bollard(self):
  self.box((0,0,.045),(.34,.34,.09),'graphite');self.cyl((0,0,.49),.095,.82,'hazard')
  for z in (.24,.49,.74):self.tor((0,0,z),.096,.012,'dark')
  self.cyl((0,0,.91),.09,.045,'graphite')
  for x in (-.11,.11):
   for y in (-.11,.11):self.cyl((x,y,.10),.018,.025,'galvanized')
 def doors(self):
  for side in (-1,1):
   x=side*.60;self.box((x,0,1.20),(1.16,.10,2.36),'red' if side<0 else 'navy',.025)
   for i in range(9):self.box((x-.53+i*.132,-.061,1.20),(.035,.035,2.27),'galvanized',.006)
   for z in (.16,.55,1.22,1.90,2.25):self.box((x+side*.52,-.092,z),(.12,.055,.18),'steel');self.cyl((x+side*.56,-.13,z),.028,.08,'graphite','Y',12)
   self.label((x,-.065,1.95),(.38,.015,.20))
  for x in (-.62,.62):
   self.cyl((x,-.15,1.20),.025,2.22,'galvanized')
   for z in (.32,1.20,2.08):self.box((x,-.18,z),(.12,.06,.16),'steel');self.cyl((x,-.23,z),.035,.06,'orange','Y',12)
  self.box((0,-.13,.08),(2.5,.12,.12),'steel');self.box((0,-.13,2.34),(2.5,.12,.12),'steel')
 def lock(self):
  self.box((0,0,1.10),(.36,.12,2.15),'navy',.025)
  for x in (-.12,.12):
   self.cyl((x,-.11,1.10),.022,2,'galvanized')
   for z in (.24,.72,1.48,1.96):self.box((x,-.15,z),(.10,.08,.12),'steel');self.cyl((x,-.20,z),.035,.06,'dark','Y',12)
  self.box((0,-.22,1.10),(.12,.12,.32),'graphite');self.rod((0,-.30,.95),(0,-.30,1.27),.018,'orange');self.box((0,-.34,1.27),(.20,.06,.055),'galvanized')
 def crate(self):
  self.box((0,0,.43),(.98,.80,.78),'wood',.025)
  for z in (.10,.31,.53,.75):self.box((0,-.408,z),(.88,.025,.16),'wood');self.box((0,.408,z),(.88,.025,.16),'wood')
  for x in (-.46,.46):self.box((x,-.39,.43),(.09,.055,.78),'olive');self.box((x,.39,.43),(.09,.055,.78),'olive')
  for x in (-.40,.40):
   for y in (-.34,.34):self.box((x,y,.43),(.055,.055,.78),'galvanized');self.cyl((x,y-.035,.43),.012,.018,'dark','Y',8)
  self.box((0,0,.835),(.98,.80,.06),'wood');self.label((0,-.438,.48),(.42,.012,.24))
 def straps(self):
  for x,mat in ((-.36,'olive'),(.36,'navy')):self.box((x,0,.40),(.66,.72,.72),mat,.035)
  for x in (-.56,-.16,.16,.56):
   self.box((x,-.374,.40),(.065,.025,.76),'orange');self.box((x,.374,.40),(.065,.025,.76),'orange');self.box((x,0,.775),(.065,.76,.025),'orange')
  for x in (-.36,.36):self.box((x,-.40,.38),(.15,.045,.10),'galvanized');self.box((x,-.43,.38),(.10,.025,.045),'dark')
  self.label((.36,-.39,.62),(.30,.012,.14))
 def corner(self):
  self.box((0,0,.09),(.18,.16,.18),'rust',.025);self.box((0,-.087,.09),(.105,.018,.095),'dark');self.box((0,-.101,.09),(.072,.008,.062),'graphite');self.box((-.098,0,.09),(.018,.085,.095),'dark');self.box((-.111,0,.09),(.008,.055,.065),'graphite');self.box((0,0,.188),(.12,.10,.018),'galvanized')
  for x in (-.065,.065):
   for y in (-.055,.055):self.cyl((x,y,.196),.008,.012,'steel')
 def labels(self):
  self.box((0,0,.025),(.88,.56,.05),'graphite');self.box((0,-.035,.055),(.78,.44,.018),'label');self.box((0,-.18,.068),(.72,.075,.012),'red')
  self.label((-.18,-.035,.072),(.32,.20,.012))
  for i in range(14):self.box((.08+i*.025,.02,.074),(.009,.16,.008),'dark',.001)
  self.box((.36,-.10,.081),(.018,.16,.008),'dark',.002)
 def bundles(self):
  self.box((0,0,.34),(1.35,.78,.62),'olive',.06);self.box((-.28,0,.90),(.74,.72,.48),'navy',.05);self.box((.40,.02,.90),(.70,.72,.48),'red',.05)
  for x in (-.48,0,.48):self.box((x,-.40,.34),(.055,.025,.68),'hazard');self.box((x,.40,.34),(.055,.025,.68),'hazard');self.box((x,0,.67),(.055,.80,.025),'hazard')
  for x in (-.48,-.08,.28,.62):self.box((x,-.37,.90),(.045,.025,.54),'galvanized');self.box((x,.37,.90),(.045,.025,.54),'galvanized');self.box((x,0,1.15),(.045,.75,.02),'galvanized')
  self.label((.36,-.405,1.00),(.30,.012,.14))
 def pallet_jack(self):
  self.box((0,.05,.20),(.46,.48,.16),'red',.035)
  for x in (-.17,.17):self.box((x,-.52,.12),(.11,1.12,.09),'steel');self.box((x,-.98,.11),(.13,.12,.08),'graphite');self.cyl((x,-.96,.06),.055,.10,'rubber','X',14)
  self.box((0,.38,.25),(.30,.22,.20),'graphite');self.cyl((0,.50,.25),.09,.28,'steel','Y');self.rod((0,.54,.30),(0,.84,.88),.035,'galvanized');self.rod((0,.84,.88),(-.24,.84,1.04),.03,'graphite');self.rod((0,.84,.88),(.24,.84,1.04),.03,'graphite');self.box((0,.85,1.02),(.54,.10,.10),'rubber');self.box((0,.20,.34),(.34,.24,.06),'orange');self.label((0,-.02,.29),(.20,.012,.10))

BUILDERS={'industrial_barrel':'barrel','electrical_control_cabinet':'cabinet','ventilation_unit':'vent','cable_spool':'spool','metal_pallet':'metal_pallet','warning_light_assembly':'warning','pipe_bundle':'pipes','concrete_barrier':'barrier','wall_mounted_fan':'fan','safety_bollard':'bollard','container_doors':'doors','container_locking_mechanism':'lock','freight_pallet':'freight_pallet','wooden_shipping_crate':'crate','cargo_straps':'straps','metal_drum':'metal_drum','container_corner_casting':'corner','freight_labels_stencils':'labels','stacked_cargo_bundles':'bundles','industrial_loading_equipment':'pallet_jack'}
INFO=[('industrial_barrel','Industrial metal barrel','INDUSTRIAL-01','ground-centre'),('electrical_control_cabinet','Electrical control cabinet','INDUSTRIAL-01','ground-centre'),('ventilation_unit','Large ventilation unit','INDUSTRIAL-01','ground-centre'),('cable_spool','Industrial cable spool','INDUSTRIAL-01','ground-centre'),('metal_pallet','Metal pallet','INDUSTRIAL-01','ground-centre'),('warning_light_assembly','Warning-light assembly','INDUSTRIAL-01','ground-centre'),('pipe_bundle','Industrial pipe bundle','INDUSTRIAL-01','ground-centre'),('concrete_barrier','Concrete traffic barrier','INDUSTRIAL-01','ground-centre'),('wall_mounted_fan','Wall-mounted industrial fan','INDUSTRIAL-01','backplate-centre'),('safety_bollard','Industrial safety bollard','INDUSTRIAL-01','ground-centre'),('container_doors','Detailed cargo-container doors','CARGO-02','ground-centre'),('container_locking_mechanism','Container locking mechanism','CARGO-02','ground-centre'),('freight_pallet','Wooden freight pallet','CARGO-02','ground-centre'),('wooden_shipping_crate','Wooden shipping crate','CARGO-02','ground-centre'),('cargo_straps','Cargo strap and ratchet assembly','CARGO-02','ground-centre'),('metal_drum','Cargo metal drum','CARGO-02','ground-centre'),('container_corner_casting','Container corner casting','CARGO-02','ground-centre'),('freight_labels_stencils','Freight labels and stencils panel','CARGO-02','ground-centre'),('stacked_cargo_bundles','Stacked cargo bundles','CARGO-02','ground-centre'),('industrial_loading_equipment','Industrial pallet-jack loading equipment','CARGO-02','ground-centre')]

def uv_atlas(obj):
 mesh=obj.data; uv=mesh.uv_layers.active or mesh.uv_layers.new(name='SC_AtlasUV')
 for poly in mesh.polygons:
  name=mesh.materials[poly.material_index].name.split(' / ')[-1].lower().replace(' ','_'); idx=INDEX.get(name,0); row,col=divmod(idx,4)
  for li in poly.loop_indices:
   old=uv.data[li].uv.copy(); pad=.045; uv.data[li].uv=((col+pad+(1-2*pad)*old.x)/4,(row+pad+(1-2*pad)*old.y)/4)

def join_asset(builder,mats,pivot):
 b=Build(mats); getattr(b,BUILDERS[builder])()
 bpy.ops.object.select_all(action='DESELECT')
 for o in b.parts:o.select_set(True)
 active=b.parts[0]; bpy.context.view_layer.objects.active=active; bpy.ops.object.join(); obj=bpy.context.object; obj.name=builder.upper()
 bpy.context.scene.cursor.location=(0,0,.66 if builder=='wall_mounted_fan' else 0); bpy.ops.object.origin_set(type='ORIGIN_CURSOR'); bpy.context.scene.cursor.location=(0,0,0)
 uv_atlas(obj); obj['visualOnly']=True; obj['collisionGeometry']=False; obj['intendedMap']=pivot[0]; return obj

def inspect_glb(filepath,expected,preview_dir,asset_id):
 clear(); bpy.ops.import_scene.gltf(filepath=str(filepath)); meshes=[o for o in bpy.context.scene.objects if o.type=='MESH']
 if not meshes or not all(o.data.uv_layers for o in meshes):raise RuntimeError(asset_id+': missing mesh/UVs after GLB re-import')
 tris=sum(sum(max(1,len(p.vertices)-2) for p in o.data.polygons) for o in meshes)
 if tris!=expected or tris>5000:raise RuntimeError(asset_id+': triangle budget/count mismatch '+str(tris))
 mats={s.material for o in meshes for s in o.material_slots if s.material}; images={n.image.name for m in mats if m.use_nodes for n in m.node_tree.nodes if n.type=='TEX_IMAGE' and n.image}
 if len(mats)<3 or len(images)<2:raise RuntimeError(asset_id+': embedded PBR atlases missing')
 pts=[o.matrix_world@Vector(c) for o in meshes for c in o.bound_box]; lo=[min(p[i] for p in pts) for i in range(3)]; hi=[max(p[i] for p in pts) for i in range(3)]
 if any(not math.isfinite(hi[i]-lo[i]) or hi[i]-lo[i]<=.015 for i in range(3)):raise RuntimeError(asset_id+': invalid bounds')
 if preview_dir:render_preview(asset_id,meshes,lo,hi,preview_dir)
 return tris,sorted(m.name for m in mats),sorted(images),lo,hi

def render_preview(asset_id,meshes,lo,hi,out):
 scene=bpy.context.scene; scene.render.engine='BLENDER_EEVEE_NEXT'; scene.render.resolution_x=640; scene.render.resolution_y=480; scene.render.resolution_percentage=100; scene.render.image_settings.file_format='PNG'; scene.view_settings.view_transform='AgX'
 world=bpy.data.worlds.new('SC inspection') if not bpy.data.worlds else bpy.data.worlds[0]; scene.world=world; world.use_nodes=True; world.node_tree.nodes['Background'].inputs['Color'].default_value=(.035,.045,.052,1)
 center=Vector([(lo[i]+hi[i])/2 for i in range(3)]); ext=max(hi[i]-lo[i] for i in range(3)); bpy.ops.mesh.primitive_plane_add(size=ext*4,location=(center.x,center.y,lo[2]-.02*ext)); floor=bpy.context.object; fm=bpy.data.materials.new('SC inspection floor'); fm.diffuse_color=(.05,.06,.07,1); floor.data.materials.append(fm)
 bpy.ops.object.camera_add(location=(center.x+ext*1.8,center.y-ext*2.3,center.z+ext*1.2)); cam=bpy.context.object; cam.data.type='ORTHO'; cam.data.ortho_scale=ext*2.1; cam.rotation_euler=(center-cam.location).to_track_quat('-Z','Y').to_euler(); scene.camera=cam
 for i,(loc,power,color) in enumerate([((center.x-ext,center.y-ext,center.z+ext*2),800,(.8,.88,1)),((center.x+ext,center.y+ext,center.z+ext*1.5),1000,(1,.6,.35))]):
  ld=bpy.data.lights.new('SC preview light '+str(i),'AREA'); ld.energy=power; ld.shape='DISK'; ld.size=ext; ld.color=color; loobj=bpy.data.objects.new(ld.name,ld); scene.collection.objects.link(loobj); loobj.location=loc; loobj.rotation_euler=(center-loobj.location).to_track_quat('-Z','Y').to_euler()
 scene.render.filepath=str(out/(asset_id+'.png')); bpy.ops.render.render(write_still=True)

def main():
 if bpy.app.version<(4,2,0):raise RuntimeError('Blender 4.2+ required')
 addon_utils.enable('io_scene_gltf2',default_set=True,persistent=True); a=args(); out=Path(a.output).expanduser().resolve(); out.mkdir(parents=True,exist_ok=True); prev=Path(a.preview_dir).expanduser().resolve() if a.preview_dir else None
 if prev:prev.mkdir(parents=True,exist_ok=True)
 clear(); bpy.context.scene.unit_settings.system='METRIC'; bpy.context.scene.unit_settings.scale_length=1; base,mr=atlases(); mats=materials(base,mr); reports=[]
 for asset_id,name,map_name,pivot in INFO:
  clear(); obj=join_asset(asset_id,mats,(map_name,pivot)); bpy.ops.object.select_all(action='DESELECT'); obj.select_set(True); bpy.context.view_layer.objects.active=obj
  triangles=sum(max(1,len(p.vertices)-2) for p in obj.data.polygons); dims=list(obj.dimensions); filepath=out/(asset_id+'.glb')
  bpy.ops.export_scene.gltf(filepath=str(filepath),export_format='GLB',use_selection=True,export_apply=True,export_yup=True,export_materials='EXPORT',export_image_format='AUTO',export_texcoords=True,export_normals=True,export_tangents=False,export_cameras=False,export_lights=False)
  got,matnames,images,lo,hi=inspect_glb(filepath,triangles,prev,asset_id)
  reports.append({'id':asset_id,'name':name,'file':filepath.name,'intendedMap':map_name,'dimensionsMeters':{'x':round(dims[0],3),'y':round(dims[1],3),'z':round(dims[2],3)},'originPivot':pivot,'triangleCount':got,'texture':{'type':'embedded PBR texture atlas','baseColor':'128x128 PNG shared worn-material atlas','metallicRoughness':'128x128 PNG shared metallic/roughness atlas','uvMapped':True,'materials':matnames,'embeddedImages':images},'visualOnly':True,'collisionGeometry':False,'sightlineOrRouteChange':False,'fileBytes':filepath.stat().st_size,'sha256':hashlib.sha256(filepath.read_bytes()).hexdigest(),'inspection':'GLB re-imported in Blender; UVs, embedded atlases, bounds and triangle budget passed'})
  print('[SHOTCLASH] inspected',asset_id,got,'triangles',filepath.stat().st_size,'bytes')
 manifest={'schemaVersion':1,'generator':'tools/blender/generate_arena_props.py','blenderVersion':bpy.app.version_string,'generatedAtUtc':datetime.now(timezone.utc).isoformat(),'coordinateSystem':'meters; Blender Z-up; glTF Y-up; pivots documented per asset','designLanguage':{'industrial':'concrete grey, graphite, faded orange and cool steel','cargo':'muted red, navy blue, olive green, oxidized metal and faded freight markings'},'sharedTextureAtlas':{'resolution':'128x128','maps':['base colour','metallic-roughness'],'embeddedInEveryGLB':True,'thirdPartyAssets':[]},'gameplaySafety':{'allAssetsVisualOnly':True,'collisionGeometryAdded':False,'spawnLocationsChanged':False,'sightlinesOrMovementRoutesChanged':False,'mapGeometryModified':False},'assets':reports}
 (out/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8'); print('[SHOTCLASH] generated and inspected',len(reports),'props')
if __name__=='__main__':main()
