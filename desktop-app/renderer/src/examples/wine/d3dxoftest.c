/* d3dxoftest: verify DirectXFile shim text .x parse/enum/save. */
typedef unsigned long DWORD; typedef long LONG; typedef unsigned char BYTE;
typedef void* HANDLE;
__declspec(dllimport) HANDLE __stdcall LoadLibraryA(const char*);
__declspec(dllimport) void* __stdcall GetProcAddress(HANDLE,const char*);
__declspec(dllimport) HANDLE __stdcall GetStdHandle(DWORD);
__declspec(dllimport) int __stdcall WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
__declspec(dllimport) HANDLE __stdcall CreateFileA(const char*,DWORD,DWORD,void*,DWORD,DWORD,HANDLE);
__declspec(dllimport) int __stdcall ReadFile(HANDLE,void*,DWORD,DWORD*,void*);
__declspec(dllimport) int __stdcall CloseHandle(HANDLE);
__declspec(dllimport) DWORD __stdcall GetTickCount(void);
__declspec(dllimport) void __stdcall ExitProcess(DWORD);
static int pass,fail;
static void puts_(const char*s){DWORD n=0;while(s[n])n++;DWORD w;WriteFile(GetStdHandle((DWORD)-11),s,n,&w,0);}
static void num(int v){char b[16];int i=0;if(!v)b[i++]='0';char t[16];int j=0;while(v){t[j++]='0'+v%10;v/=10;}while(j)b[i++]=t[--j];b[i]=0;puts_(b);}
static void chk(const char*name,int ok){ if(ok)pass++; else {fail++;puts_("FAIL ");puts_(name);puts_("\n");} }
static int slen(const char*s){int n=0;while(s[n])n++;return n;}
static int contains(const char*h,const char*n){int i,j;for(i=0;h[i];i++){for(j=0;n[j]&&h[i+j]==n[j];j++);if(!n[j])return 1;}return 0;}
static int seq(const char*a,const char*b){int i=0;while(a[i]&&a[i]==b[i])i++;return a[i]==b[i];}
typedef struct{ void**vt; } Obj;
static LONG qi(Obj*o,const BYTE*g,void**out){ return ((LONG(__stdcall*)(Obj*,const BYTE*,void**))o->vt[0])(o,g,out); }
static DWORD rel(Obj*o){ return ((DWORD(__stdcall*)(Obj*))o->vt[2])(o); }
static void mk_guid(BYTE*g,BYTE xx){int i;for(i=0;i<16;i++)g[i]=0;
  g[0]=xx;g[1]=0xAB;g[2]=0x82;g[3]=0x3D;g[4]=0xDA;g[5]=0x62;g[6]=0xCF;g[7]=0x11;
  g[8]=0xAB;g[9]=0x39;g[11]=0x20;g[12]=0xAF;g[13]=0x71;g[14]=0xE4;g[15]=0x33;}
static int guid_eq(const BYTE*a,const BYTE*b){int i;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}

static const char*XTEXT=
"xof 0303txt 0032\n"
"template MyThing {\n <12345678-1234-1234-1234-1234567890AB>\n DWORD value;\n}\n"
"Header {\n 1; 0; 1;\n}\n"
"Frame Root {\n"
" FrameTransformMatrix {\n 1.0,0.0,0.0,0.0, 0.0,1.0,0.0,0.0, 0.0,0.0,1.0,0.0, 0.0,0.0,0.0,1.0;;\n }\n"
" Mesh Cube {\n 3;\n 0.0;0.0;0.0;, 1.0;0.0;0.0;, 0.0;1.0;0.0;;\n 1;\n 3;0,1,2;;\n"
"  MeshMaterialList {\n 1; 1; 0;;\n"
"   Material Red {\n 1.0;0.0;0.0;1.0;;\n 0.0;\n 0.0;0.0;0.0;;\n 0.0;0.0;0.0;;\n"
"    TextureFilename {\n \"red.bmp\";\n }\n   }\n  }\n }\n}\n"
"AnimationSet Walk {\n Animation Anim {\n }\n}\n";

void __cdecl _start(void){
  HANDLE h=LoadLibraryA("d3dxof.dll"); chk("load",h!=0);
  if(!h){puts_("RESULT d3dxof pass=0 fail=1\n");ExitProcess(1);}
  LONG (__stdcall *create)(Obj**)=(void*)GetProcAddress(h,"DirectXFileCreate");
  LONG (__stdcall *getClass)(const BYTE*,const BYTE*,void**)=(void*)GetProcAddress(h,"DllGetClassObject");
  chk("exports",create&&getClass);
  chk("bogus",GetProcAddress(h,"DirectXFileBogus")==0);
  Obj*f=0; chk("create",create(&f)==0&&f!=0);
  chk("create_null",create(0)!=0);
  BYTE iidFile[16],iidEnum[16],iidSave[16],iidData[16],iidRef[16],iidBin[16],bogus[16];
  mk_guid(iidFile,0x40);mk_guid(iidEnum,0x41);mk_guid(iidSave,0x42);
  mk_guid(iidData,0x44);mk_guid(iidRef,0x45);mk_guid(iidBin,0x46);
  {int i;for(i=0;i<16;i++)bogus[i]=0xEE;}
  Obj*q=0; chk("qi_file",qi(f,iidFile,(void**)&q)==0&&q==f); if(q)rel(q);
  q=(Obj*)1; chk("qi_bogus",qi(f,bogus,(void**)&q)!=0&&q==0);
  /* RegisterTemplates */
  LONG hr=((LONG(__stdcall*)(Obj*,void*,DWORD))f->vt[5])(f,(void*)XTEXT,(DWORD)slen(XTEXT));
  chk("register_templates",hr==0);
  hr=((LONG(__stdcall*)(Obj*,void*,DWORD))f->vt[5])(f,(void*)"nothing here",12);
  chk("register_bad",hr!=0);
  /* CreateEnumObject from memory */
  struct{ void*mem; DWORD size; } lm; lm.mem=(void*)XTEXT; lm.size=(DWORD)slen(XTEXT);
  Obj*en=0;
  hr=((LONG(__stdcall*)(Obj*,void*,DWORD,Obj**))f->vt[3])(f,&lm,2,&en);
  chk("enum_memory",hr==0&&en!=0);
  /* bad format */
  { const char*bad="xof 0303bin 0032\n...."; struct{void*m;DWORD s;} b; b.m=(void*)bad;b.s=20;
    Obj*e2=(Obj*)1; hr=((LONG(__stdcall*)(Obj*,void*,DWORD,Obj**))f->vt[3])(f,&b,2,&e2);
    chk("enum_binary_rejected",hr!=0&&e2==0); }
  { Obj*e2=(Obj*)1; hr=((LONG(__stdcall*)(Obj*,void*,DWORD,Obj**))f->vt[3])(f,(void*)"no_such_file_690.x",0,&e2);
    chk("enum_missing_file",hr!=0&&e2==0); }
  { Obj*e2=(Obj*)1; hr=((LONG(__stdcall*)(Obj*,void*,DWORD,Obj**))f->vt[3])(f,(void*)"http://x/y.x",8,&e2);
    chk("enum_url_unsupported",hr!=0&&e2==0); }
  /* enumerate top-level: Header, Frame Root, AnimationSet Walk */
  char name[64]; DWORD nsz;
  Obj*o1=0,*o2=0,*o3=0,*o4=(Obj*)1;
  chk("next1",((LONG(__stdcall*)(Obj*,Obj**))en->vt[3])(en,&o1)==0&&o1!=0);
  nsz=sizeof(name); name[0]=0;
  chk("next1_name_empty",((LONG(__stdcall*)(Obj*,char*,DWORD*))o1->vt[3])(o1,name,&nsz)==0&&name[0]==0);
  { const BYTE*tg=0; BYTE want[16]; mk_guid(want,0x43);
    chk("header_type",((LONG(__stdcall*)(Obj*,const BYTE**))o1->vt[6])(o1,&tg)==0&&tg&&guid_eq(tg,want)); }
  chk("next2",((LONG(__stdcall*)(Obj*,Obj**))en->vt[3])(en,&o2)==0&&o2!=0);
  nsz=sizeof(name);
  chk("frame_name",((LONG(__stdcall*)(Obj*,char*,DWORD*))o2->vt[3])(o2,name,&nsz)==0&&seq(name,"Root"));
  { const BYTE*tg=0; BYTE want[16]; mk_guid(want,0x58);
    chk("frame_type",((LONG(__stdcall*)(Obj*,const BYTE**))o2->vt[6])(o2,&tg)==0&&tg&&guid_eq(tg,want)); }
  { DWORD sz=0; void*ptr=0;
    chk("frame_data",((LONG(__stdcall*)(Obj*,const char*,DWORD*,void**))o2->vt[5])(o2,0,&sz,&ptr)==0&&sz>50&&ptr&&contains((char*)ptr,"Mesh Cube"));
    chk("frame_data_member_notfound",((LONG(__stdcall*)(Obj*,const char*,DWORD*,void**))o2->vt[5])(o2,"nope",&sz,&ptr)!=0); }
  /* children of Frame: FrameTransformMatrix, Mesh Cube */
  Obj*c1=0,*c2=0,*c3=(Obj*)1;
  chk("child1",((LONG(__stdcall*)(Obj*,Obj**))o2->vt[7])(o2,&c1)==0&&c1!=0);
  chk("child2",((LONG(__stdcall*)(Obj*,Obj**))o2->vt[7])(o2,&c2)==0&&c2!=0);
  nsz=sizeof(name);
  chk("mesh_name",((LONG(__stdcall*)(Obj*,char*,DWORD*))c2->vt[3])(c2,name,&nsz)==0&&seq(name,"Cube"));
  { const BYTE*tg=0; BYTE want[16]; mk_guid(want,0x56);
    chk("mesh_type",((LONG(__stdcall*)(Obj*,const BYTE**))c2->vt[6])(c2,&tg)==0&&tg&&guid_eq(tg,want)); }
  chk("child_end",((LONG(__stdcall*)(Obj*,Obj**))o2->vt[7])(o2,&c3)!=0&&c3==0);
  /* GetDataObjectByName nested */
  Obj*red=0;
  chk("byname_red",((LONG(__stdcall*)(Obj*,const char*,Obj**))en->vt[5])(en,"Red",&red)==0&&red!=0);
  { Obj*none=(Obj*)1;
    chk("byname_missing",((LONG(__stdcall*)(Obj*,const char*,Obj**))en->vt[5])(en,"Nope",&none)!=0&&none==0); }
  chk("next3",((LONG(__stdcall*)(Obj*,Obj**))en->vt[3])(en,&o3)==0&&o3!=0);
  nsz=sizeof(name);
  chk("animset_name",((LONG(__stdcall*)(Obj*,char*,DWORD*))o3->vt[3])(o3,name,&nsz)==0&&seq(name,"Walk"));
  chk("next_end",((LONG(__stdcall*)(Obj*,Obj**))en->vt[3])(en,&o4)!=0&&o4==0);
  /* AddDataReference + Resolve, AddBinaryObject + Read */
  chk("add_ref",((LONG(__stdcall*)(Obj*,const char*,const BYTE*))o2->vt[9])(o2,"Red",0)==0);
  chk("add_binary",((LONG(__stdcall*)(Obj*,const char*,const BYTE*,const char*,void*,DWORD))o2->vt[10])
      (o2,"Blob",0,"application/octet-stream",(void*)"HELLO",5)==0);
  /* children cursor already at end; new kids are after, GetNextObject continues */
  Obj*r1=0,*b1=0;
  chk("ref_obj",((LONG(__stdcall*)(Obj*,Obj**))o2->vt[7])(o2,&r1)==0&&r1!=0);
  { Obj*rq=0; chk("ref_qi",qi(r1,iidRef,(void**)&rq)==0&&rq==r1); if(rq)rel(rq); }
  { Obj*target=0;
    chk("ref_resolve",((LONG(__stdcall*)(Obj*,Obj**))r1->vt[5])(r1,&target)==0&&target==red);
    if(target)rel(target); }
  chk("bin_obj",((LONG(__stdcall*)(Obj*,Obj**))o2->vt[7])(o2,&b1)==0&&b1!=0);
  { Obj*bq=0; chk("bin_qi",qi(b1,iidBin,(void**)&bq)==0&&bq==b1); if(bq)rel(bq); }
  { DWORD sz=0; const char*mime=0; char buf[8]; DWORD rd=0;
    chk("bin_size",((LONG(__stdcall*)(Obj*,DWORD*))b1->vt[5])(b1,&sz)==0&&sz==5);
    chk("bin_mime",((LONG(__stdcall*)(Obj*,const char**))b1->vt[6])(b1,&mime)==0&&mime&&contains(mime,"octet"));
    chk("bin_read",((LONG(__stdcall*)(Obj*,void*,DWORD,DWORD*))b1->vt[7])(b1,buf,5,&rd)==0&&rd==5&&buf[0]=='H'&&buf[4]=='O');
    chk("bin_read_eof",((LONG(__stdcall*)(Obj*,void*,DWORD,DWORD*))b1->vt[7])(b1,buf,5,&rd)!=0&&rd==0); }
  /* Save object roundtrip */
  Obj*sv=0;
  hr=((LONG(__stdcall*)(Obj*,const char*,DWORD,Obj**))f->vt[4])(f,"d3dxof690_out.x",1,&sv);
  chk("create_save",hr==0&&sv!=0);
  { BYTE meshGuid[16]; mk_guid(meshGuid,0x56);
    const BYTE*arr[1]; arr[0]=meshGuid;
    chk("save_templates",((LONG(__stdcall*)(Obj*,DWORD,const BYTE**))sv->vt[3])(sv,1,arr)==0); }
  { BYTE meshGuid[16]; mk_guid(meshGuid,0x56); Obj*created=0;
    const char*body=" 1;\n 0.0;0.0;0.0;;\n 0;\n";
    chk("save_create_data",((LONG(__stdcall*)(Obj*,const BYTE*,const char*,const BYTE*,DWORD,void*,Obj**))sv->vt[4])
        (sv,meshGuid,"SavedMesh",0,(DWORD)slen(body),(void*)body,&created)==0&&created!=0);
    chk("save_data",((LONG(__stdcall*)(Obj*,Obj*))sv->vt[5])(sv,created)==0);
    chk("save_frame",((LONG(__stdcall*)(Obj*,Obj*))sv->vt[5])(sv,o2)==0);
    if(created)rel(created); }
  rel(sv);
  /* re-read saved file through enum-from-file */
  Obj*en2=0;
  hr=((LONG(__stdcall*)(Obj*,void*,DWORD,Obj**))f->vt[3])(f,(void*)"d3dxof690_out.x",0,&en2);
  chk("enum_saved_file",hr==0&&en2!=0);
  if(en2){ Obj*saved=0;
    chk("saved_byname",((LONG(__stdcall*)(Obj*,const char*,Obj**))en2->vt[5])(en2,"SavedMesh",&saved)==0&&saved!=0);
    if(saved)rel(saved);
    Obj*root2=0;
    chk("saved_root",((LONG(__stdcall*)(Obj*,const char*,Obj**))en2->vt[5])(en2,"Root",&root2)==0&&root2!=0);
    if(root2)rel(root2);
    rel(en2); }
  /* DllGetClassObject */
  { BYTE clsid[16]={0x43,0xEC,0x16,0x45,0x20,0x8F,0xD0,0x11,0x9B,0x6D,0,0,0xC0,0x78,0x1B,0xC3};
    BYTE iidFac[16]={1,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
    Obj*fac=0;
    chk("get_class",getClass(clsid,iidFac,(void**)&fac)==0&&fac!=0);
    Obj*f2=0;
    chk("factory_create",((LONG(__stdcall*)(Obj*,void*,const BYTE*,void**))fac->vt[3])(fac,0,iidFile,(void**)&f2)==0&&f2!=0);
    if(f2)rel(f2);
    Obj*none=(Obj*)1;
    chk("get_class_bogus",getClass(bogus,iidFac,(void**)&none)!=0&&none==0);
    if(fac)rel(fac); }
  /* PERF: enum create+walk from memory */
  { DWORD t0=GetTickCount(); int i; int okc=0;
    for(i=0;i<200;i++){ Obj*e=0;
      if(((LONG(__stdcall*)(Obj*,void*,DWORD,Obj**))f->vt[3])(f,&lm,2,&e)==0&&e){
        Obj*o=0; int cnt=0;
        while(((LONG(__stdcall*)(Obj*,Obj**))e->vt[3])(e,&o)==0&&o){cnt++;rel(o);o=0;}
        if(cnt==3)okc++; rel(e); } }
    DWORD dt=GetTickCount()-t0;
    chk("perf_enum_ok",okc==200);
    puts_("PERF enum_parse 200 ms="); num((int)dt); puts_("\n"); }
  if(o1)rel(o1); if(o2)rel(o2); if(o3)rel(o3);
  if(c1)rel(c1); if(c2)rel(c2); if(red)rel(red);
  if(r1)rel(r1); if(b1)rel(b1);
  if(en)rel(en); if(f)rel(f);
  puts_("RESULT d3dxof pass="); num(pass); puts_(" fail="); num(fail); puts_("\n");
  ExitProcess(fail?1:0);
}
