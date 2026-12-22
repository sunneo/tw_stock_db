/* d3dxof-shim: freestanding PE32 d3dxof.dll (DirectXFile) replacement
   for Wine-on-wasm. DirectXFileCreate + DllGetClassObject
   (CLSID_CDirectXFile), IDirectXFile vt0-5, IDirectXFileEnumObject
   vt0-5, IDirectXFileSaveObject vt0-5, IDirectXFileData vt0-10,
   IDirectXFileDataReference vt0-5, IDirectXFileBinary vt0-7.
   GUIDs/vtable order verified against MinGW dxfile.h; template
   GUIDs are the standard 3d82abXX-62da-11cf-ab39-0020af71e433
   family (several confirmed present in the Wine d3dxof asset).
   Real behaviour: text .x parsing (header check, top-level and
   nested data objects with type/name/raw body, template
   definitions skipped), enum by next/name/id, data references
   resolved through a global registry, binary objects, and a
   save object that writes a text .x file.
   Honest gaps: binary/compressed .x is rejected
   (DXFILEERR_BADFILETYPE), GetData returns the raw text body
   (not a template-typed struct), member-name GetData is
   NOTFOUND, resource/stream/URL loading is unsupported, and
   SaveTemplates writes GUID comments instead of template
   definitions. */
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef unsigned char BYTE; typedef unsigned short WORD;
typedef void* HANDLE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) HANDLE WINAPI CreateFileA(const char*,DWORD,DWORD,void*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI ReadFile(HANDLE,void*,DWORD,DWORD*,void*);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
__declspec(dllimport) DWORD WINAPI GetFileSize(HANDLE,DWORD*);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
#define S_OK 0
#define S_FALSE 1
#define E_INVALIDARG ((LONG)0x80070057)
#define E_NOINTERFACE ((LONG)0x80004002)
#define E_OUTOFMEMORY ((LONG)0x8007000E)
#define E_POINTER ((LONG)0x80004003)
#define CLASSNOTAVAILABLE ((LONG)0x80040111)
#define DXERR(c) ((LONG)(0x88760000+(c))) /* MAKE_HRESULT(1,0x876,c) */
#define ERR_BADVALUE DXERR(851)
#define ERR_NOTFOUND DXERR(855)
#define ERR_FILENOTFOUND DXERR(857)
#define ERR_BADFILETYPE DXERR(861)
#define ERR_BADFILE DXERR(865)
#define ERR_PARSEERROR DXERR(866)
#define ERR_NOMOREOBJECTS DXERR(871)
#define GENERIC_READ 0x80000000UL
#define GENERIC_WRITE 0x40000000UL
#define OPEN_EXISTING 3
#define CREATE_ALWAYS 2
void*memcpy(void*d,const void*s,unsigned n){BYTE*a=d;const BYTE*b=s;unsigned i;for(i=0;i<n;i++)a[i]=b[i];return d;}
void*memset(void*d,int v,unsigned n){BYTE*a=d;unsigned i;for(i=0;i<n;i++)a[i]=(BYTE)v;return d;}
static void z(void*p,int n){BYTE*b=p;int i;for(i=0;i<n;i++)b[i]=0;}
static int slen(const char*s){int n=0;if(s)while(s[n])n++;return n;}
static int seq(const char*a,const char*b){int i=0;if(!a||!b)return 0;while(a[i]&&a[i]==b[i])i++;return a[i]==b[i];}
static void scopy(char*d,const char*s,int cap){int i=0;if(s)while(s[i]&&i<cap-1){d[i]=s[i];i++;}d[i]=0;}
static int eq16(const BYTE*a,const BYTE*b){int i;if(!a||!b)return 0;for(i=0;i<16;i++)if(a[i]!=b[i])return 0;return 1;}
static int memcmp_(const BYTE*a,const char*b,int n);
static void*alloc(DWORD n){void*p=HeapAlloc(GetProcessHeap(),0,n?n:1);if(p)z(p,(int)n);return p;}
static void afree(void*p){if(p)HeapFree(GetProcessHeap(),0,p);}

#define G(n,a,b,c,d,e,f,g,h,i,j,k,l,m,n2,o,p2) \
  static const BYTE n[16]={(BYTE)(a),(BYTE)(b),(BYTE)(c),(BYTE)(d),(BYTE)(e),(BYTE)(f),(BYTE)(g),(BYTE)(h),\
  (BYTE)(i),(BYTE)(j),(BYTE)(k),(BYTE)(l),(BYTE)(m),(BYTE)(n2),(BYTE)(o),(BYTE)(p2)}
G(IID_IUnknown,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0xC0,0x00,0x00,0x00,0x00,0x00,0x00,0x46);
G(IID_IClassFactory,0x01,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0xC0,0x00,0x00,0x00,0x00,0x00,0x00,0x46);
G(CLSID_CDirectXFile,0x43,0xEC,0x16,0x45,0x20,0x8F,0xD0,0x11,0x9B,0x6D,0x00,0x00,0xC0,0x78,0x1B,0xC3);
/* interface IIDs 3d82ab40..46 */
#define DXIID(n,xx) G(n,xx,0xAB,0x82,0x3D,0xDA,0x62,0xCF,0x11,0xAB,0x39,0x00,0x20,0xAF,0x71,0xE4,0x33)
DXIID(IID_IDirectXFile,0x40); DXIID(IID_Enum,0x41); DXIID(IID_Save,0x42);
DXIID(IID_Object,0x43); DXIID(IID_Data,0x44); DXIID(IID_Ref,0x45); DXIID(IID_Binary,0x46);

/* template name -> low byte of 3d82abXX */
struct Tmpl{const char*name;BYTE xx;};
static const struct Tmpl g_tmpls[]={
 {"Header",0x43},{"Vector",0x47},{"Matrix4x4",0x48},{"ColorRGBA",0x49},
 {"ColorRGB",0x4A},{"IndexedColor",0x4B},{"Boolean",0x4C},{"Boolean2d",0x4D},
 {"TextureFilename",0x4E},{"Material",0x4F},{"MeshFace",0x50},{"MeshFaceWraps",0x51},
 {"MeshTextureCoords",0x52},{"MeshMaterialList",0x53},{"MeshNormals",0x54},
 {"MeshVertexColors",0x55},{"Mesh",0x56},{"FrameTransformMatrix",0x57},
 {"Frame",0x58},{"FloatKeys",0x59},{"TimedFloatKeys",0x5A},{"AnimationKey",0x5B},
 {"AnimationOptions",0x5C},{"Animation",0x5D},{"AnimationSet",0x5E},
 {"InlineData",0x5F},{"Url",0x60},{0,0}};
static void tmpl_guid(const char*type,BYTE*out){
  int i; z(out,16);
  for(i=0;g_tmpls[i].name;i++) if(seq(type,g_tmpls[i].name)){
    out[0]=g_tmpls[i].xx;out[1]=0xAB;out[2]=0x82;out[3]=0x3D;out[4]=0xDA;out[5]=0x62;
    out[6]=0xCF;out[7]=0x11;out[8]=0xAB;out[9]=0x39;out[11]=0x20;out[12]=0xAF;
    out[13]=0x71;out[14]=0xE4;out[15]=0x33; return; }
  /* unknown type: deterministic name hash GUID */
  { DWORD h=2166136261UL; const char*s=type?type:"";
    while(*s){h^=(BYTE)*s++;h*=16777619UL;}
    memcpy(out,&h,4); out[4]=0xDA;out[5]=0x62;out[6]=0xCF;out[7]=0x11;
    out[8]=0xAB;out[9]=0x39;out[11]=0x20;out[12]=0xAF;out[13]=0x71;out[14]=0xE4;out[15]=0x33; }
}
static const char*tmpl_name(const BYTE*guid){
  int i; if(!guid) return "";
  for(i=0;g_tmpls[i].name;i++){ BYTE g[16]; tmpl_guid(g_tmpls[i].name,g);
    if(eq16(g,guid)) return g_tmpls[i].name; }
  return "Data";
}

enum{ KIND_DATA=1, KIND_REF=2, KIND_BINARY=3 };
struct Obj{
  void**vt; LONG ref; int kind;
  char type[64]; char name[64]; BYTE guid[16]; int hasGuid; BYTE typeGuid[16];
  BYTE*data; DWORD dataSize;           /* data body / binary bytes */
  char mime[64]; DWORD pos;            /* binary */
  char refName[64]; BYTE refGuid[16];  /* reference */
  struct Obj**kids; int nkids, kidCap, kidCursor;
  struct Obj*nextReg;
};
static struct Obj*g_registry;
static void reg_add(struct Obj*o){ o->nextReg=g_registry; g_registry=o; }
static struct Obj*reg_find_name(const char*name){
  struct Obj*o; for(o=g_registry;o;o=o->nextReg)
    if(o->kind==KIND_DATA&&name&&seq(o->name,name)) return o; return NULL; }
static struct Obj*reg_find_guid(const BYTE*g){
  struct Obj*o; for(o=g_registry;o;o=o->nextReg)
    if(o->kind==KIND_DATA&&o->hasGuid&&eq16(o->guid,g)) return o; return NULL; }

static LONG WINAPI obj_qi(struct Obj*o,const BYTE*iid,void**out);
static LONG WINAPI obj_addref(struct Obj*o){ return ++o->ref; }
static LONG WINAPI obj_release(struct Obj*o){
  LONG r=--o->ref; int i;
  if(r<=0){ for(i=0;i<o->nkids;i++) obj_release(o->kids[i]);
    afree(o->kids); afree(o->data); afree(o); }
  return r; }
static int kid_add(struct Obj*o,struct Obj*k){
  if(o->nkids>=o->kidCap){ int nc=o->kidCap?o->kidCap*2:8; int i;
    struct Obj**nk=alloc(sizeof(void*)*nc); if(!nk) return 0;
    for(i=0;i<o->nkids;i++) nk[i]=o->kids[i]; afree(o->kids); o->kids=nk; o->kidCap=nc; }
  obj_addref(k); o->kids[o->nkids++]=k; return 1; }

/* ---- IDirectXFileObject shared ---- */
static LONG WINAPI obj_getname(struct Obj*o,char*buf,DWORD*size){
  DWORD need=(DWORD)slen(o->name)+1;
  if(!size) return E_POINTER;
  if(buf){ DWORD cap=*size; DWORD n=need<cap?need:cap;
    if(n){ memcpy(buf,o->name,n-1); buf[n-1]=0; } }
  *size=need; return S_OK; }
static LONG WINAPI obj_getid(struct Obj*o,BYTE*guid){
  if(!guid) return E_POINTER;
  if(o->hasGuid) memcpy(guid,o->guid,16); else z(guid,16);
  return o->hasGuid?S_OK:ERR_NOTFOUND; }

/* ---- IDirectXFileData ---- */
static LONG WINAPI data_getdata(struct Obj*o,const char*name,DWORD*size,void**ptr){
  if(name&&name[0]) return ERR_NOTFOUND;
  if(size) *size=o->dataSize;
  if(ptr) *ptr=o->data;
  return S_OK; }
static LONG WINAPI data_gettype(struct Obj*o,const BYTE**guid){
  if(!guid) return E_POINTER; *guid=o->typeGuid; return S_OK; }
static LONG WINAPI data_getnext(struct Obj*o,struct Obj**out){
  if(!out) return E_POINTER; *out=NULL;
  if(o->kidCursor>=o->nkids) return ERR_NOMOREOBJECTS;
  *out=o->kids[o->kidCursor++]; obj_addref(*out); return S_OK; }
static struct Obj*new_obj(int kind);
static LONG WINAPI data_adddata(struct Obj*o,struct Obj*child){
  if(!child||child->kind!=KIND_DATA) return E_INVALIDARG;
  return kid_add(o,child)?S_OK:E_OUTOFMEMORY; }
static LONG WINAPI data_addref_obj(struct Obj*o,const char*name,const BYTE*guid){
  struct Obj*r=new_obj(KIND_REF); if(!r) return E_OUTOFMEMORY;
  scopy(r->refName,name,sizeof(r->refName)); scopy(r->name,name,sizeof(r->name));
  if(guid){ memcpy(r->refGuid,guid,16); memcpy(r->guid,guid,16); r->hasGuid=1; }
  if(!kid_add(o,r)){ obj_release(r); return E_OUTOFMEMORY; }
  obj_release(r); return S_OK; }
static LONG WINAPI data_addbinary(struct Obj*o,const char*name,const BYTE*guid,
    const char*mime,void*data,DWORD size){
  struct Obj*b=new_obj(KIND_BINARY); if(!b) return E_OUTOFMEMORY;
  scopy(b->name,name,sizeof(b->name)); scopy(b->mime,mime,sizeof(b->mime));
  if(guid){ memcpy(b->guid,guid,16); b->hasGuid=1; }
  if(size){ b->data=alloc(size); if(!b->data){obj_release(b);return E_OUTOFMEMORY;}
    memcpy(b->data,data,size); b->dataSize=size; }
  if(!kid_add(o,b)){ obj_release(b); return E_OUTOFMEMORY; }
  obj_release(b); return S_OK; }

/* ---- IDirectXFileDataReference ---- */
static LONG WINAPI ref_resolve(struct Obj*o,struct Obj**out){
  struct Obj*t=NULL;
  if(!out) return E_POINTER; *out=NULL;
  if(o->refName[0]) t=reg_find_name(o->refName);
  if(!t&&o->hasGuid) t=reg_find_guid(o->refGuid);
  if(!t) return ERR_NOTFOUND;
  *out=t; obj_addref(t); return S_OK; }

/* ---- IDirectXFileBinary ---- */
static LONG WINAPI bin_getsize(struct Obj*o,DWORD*size){
  if(!size) return E_POINTER; *size=o->dataSize; return S_OK; }
static LONG WINAPI bin_getmime(struct Obj*o,const char**mime){
  if(!mime) return E_POINTER; *mime=o->mime; return S_OK; }
static LONG WINAPI bin_read(struct Obj*o,void*buf,DWORD size,DWORD*read){
  DWORD avail=o->dataSize-o->pos; DWORD n=size<avail?size:avail;
  if(buf&&n) memcpy(buf,o->data+o->pos,n);
  o->pos+=n; if(read) *read=n;
  return n==size?S_OK:DXERR(874); /* NOMOREDATA on short read */ }

static void*vt_data[]={(void*)obj_qi,(void*)obj_addref,(void*)obj_release,
  (void*)obj_getname,(void*)obj_getid,(void*)data_getdata,(void*)data_gettype,
  (void*)data_getnext,(void*)data_adddata,(void*)data_addref_obj,(void*)data_addbinary};
static void*vt_ref[]={(void*)obj_qi,(void*)obj_addref,(void*)obj_release,
  (void*)obj_getname,(void*)obj_getid,(void*)ref_resolve};
static void*vt_binary[]={(void*)obj_qi,(void*)obj_addref,(void*)obj_release,
  (void*)obj_getname,(void*)obj_getid,(void*)bin_getsize,(void*)bin_getmime,(void*)bin_read};

static LONG WINAPI obj_qi(struct Obj*o,const BYTE*iid,void**out){
  if(!out) return E_POINTER; *out=NULL;
  if(eq16(iid,IID_IUnknown)||eq16(iid,IID_Object)){ *out=o; }
  else if(o->kind==KIND_DATA&&eq16(iid,IID_Data)){ *out=o; }
  else if(o->kind==KIND_REF&&eq16(iid,IID_Ref)){ *out=o; }
  else if(o->kind==KIND_BINARY&&eq16(iid,IID_Binary)){ *out=o; }
  else return E_NOINTERFACE;
  obj_addref(o); return S_OK; }

static struct Obj*new_obj(int kind){
  struct Obj*o=alloc(sizeof(struct Obj)); if(!o) return NULL;
  o->ref=1; o->kind=kind;
  o->vt=kind==KIND_DATA?vt_data:kind==KIND_REF?vt_ref:vt_binary;
  if(kind==KIND_DATA) reg_add(o);
  return o; }

/* ---- text .x parser ---- */
struct Parser{ const char*p; const char*end; int depth; };
static void skip_ws(struct Parser*ps){
  for(;;){
    while(ps->p<ps->end&&(*ps->p==' '||*ps->p=='\t'||*ps->p=='\r'||*ps->p=='\n')) ps->p++;
    if(ps->end-ps->p>=2&&ps->p[0]=='/'&&ps->p[1]=='/'){
      while(ps->p<ps->end&&*ps->p!='\n') ps->p++; continue; }
    break; } }
static int is_ident_start(char c){ return (c>='A'&&c<='Z')||(c>='a'&&c<='z')||c=='_'; }
static int is_ident(char c){ return is_ident_start(c)||(c>='0'&&c<='9'); }
static int read_ident(struct Parser*ps,char*out,int cap){
  int n=0; skip_ws(ps);
  if(ps->p>=ps->end||!is_ident_start(*ps->p)) return 0;
  while(ps->p<ps->end&&is_ident(*ps->p)){ if(n<cap-1) out[n++]=*ps->p; ps->p++; }
  out[n]=0; return 1; }
/* find matching '}' for the '{' at ps->p; returns body span, advances past '}' */
static int read_block(struct Parser*ps,const char**body,DWORD*bodySize){
  const char*start; int depth=0; int inStr=0;
  skip_ws(ps);
  if(ps->p>=ps->end||*ps->p!='{') return 0;
  ps->p++; start=ps->p;
  while(ps->p<ps->end){
    char c=*ps->p;
    if(inStr){ if(c=='"') inStr=0; ps->p++; continue; }
    if(c=='"'){ inStr=1; ps->p++; continue; }
    if(c=='/'&&ps->end-ps->p>=2&&ps->p[1]=='/'){
      while(ps->p<ps->end&&*ps->p!='\n') ps->p++; continue; }
    if(c=='{') depth++;
    else if(c=='}'){ if(depth==0){ *body=start; *bodySize=(DWORD)(ps->p-start);
        ps->p++; return 1; } depth--; }
    ps->p++; }
  return 0; }
/* parse nested child objects inside a body span */
static void parse_children(struct Obj*parent,const char*body,DWORD size){
  struct Parser ps; ps.p=body; ps.end=body+size; ps.depth=parent->nkids;
  if(size>1<<20) return;
  while(ps.p<ps.end){
    char type[64]; const char*save; struct Parser probe;
    /* scan to next identifier that starts uppercase */
    while(ps.p<ps.end&&!is_ident_start(*ps.p)){
      if(*ps.p=='"'){ ps.p++; while(ps.p<ps.end&&*ps.p!='"') ps.p++;
        if(ps.p<ps.end) ps.p++; }
      else ps.p++; }
    if(ps.p>=ps.end) break;
    save=ps.p;
    if(!read_ident(&ps,type,sizeof(type))){ ps.p=save+1; continue; }
    if(!(type[0]>='A'&&type[0]<='Z')) continue;
    probe=ps;
    { char name[64]; const char*b2; DWORD s2; struct Parser after=probe;
      name[0]=0;
      /* optional instance name, then '{' */
      { struct Parser t=probe; char id2[64];
        if(read_ident(&t,id2,sizeof(id2))){ struct Parser t2=t; skip_ws(&t2);
          if(t2.p<t2.end&&*t2.p=='{'){ scopy(name,id2,sizeof(name)); after=t; } } }
      skip_ws(&after);
      if(after.p<after.end&&*after.p=='{'){
        struct Parser blk=after;
        if(read_block(&blk,&b2,&s2)){
          if(!seq(type,"template")){
            struct Obj*kid=new_obj(KIND_DATA);
            if(kid){ scopy(kid->type,type,sizeof(kid->type));
              scopy(kid->name,name,sizeof(kid->name));
              tmpl_guid(type,kid->typeGuid);
              kid->data=alloc(s2+1); if(kid->data){ memcpy(kid->data,b2,s2);
                kid->data[s2]=0; kid->dataSize=s2; }
              parse_children(kid,b2,s2);
              kid_add(parent,kid); obj_release(kid); } }
          ps=blk; continue; } }
      /* not an object; continue after type ident */
      ps=probe; } } }

/* ---- IDirectXFileEnumObject ---- */
struct Enum{ void**vt; LONG ref; struct Obj**tops; int ntops, cap, cursor; BYTE*buf; };
static LONG WINAPI enum_qi(struct Enum*e,const BYTE*iid,void**out){
  if(!out) return E_POINTER; *out=NULL;
  if(eq16(iid,IID_IUnknown)||eq16(iid,IID_Enum)){ *out=e; e->ref++; return S_OK; }
  return E_NOINTERFACE; }
static LONG WINAPI enum_addref(struct Enum*e){ return ++e->ref; }
static LONG WINAPI enum_release(struct Enum*e){
  LONG r=--e->ref; int i;
  if(r<=0){ for(i=0;i<e->ntops;i++) obj_release(e->tops[i]);
    afree(e->tops); afree(e->buf); afree(e); }
  return r; }
static LONG WINAPI enum_next(struct Enum*e,struct Obj**out){
  if(!out) return E_POINTER; *out=NULL;
  if(e->cursor>=e->ntops) return ERR_NOMOREOBJECTS;
  *out=e->tops[e->cursor++]; obj_addref(*out); return S_OK; }
static struct Obj*find_in(struct Obj*o,const char*name,const BYTE*guid){
  int i;
  if(name&&seq(o->name,name)) return o;
  if(guid&&o->hasGuid&&eq16(o->guid,guid)) return o;
  for(i=0;i<o->nkids;i++) if(o->kids[i]->kind==KIND_DATA){
    struct Obj*f=find_in(o->kids[i],name,guid); if(f) return f; }
  return NULL; }
static LONG WINAPI enum_byid(struct Enum*e,const BYTE*guid,struct Obj**out){
  int i; if(!out||!guid) return E_POINTER; *out=NULL;
  for(i=0;i<e->ntops;i++){ struct Obj*f=find_in(e->tops[i],NULL,guid);
    if(f){ *out=f; obj_addref(f); return S_OK; } }
  return ERR_NOTFOUND; }
static LONG WINAPI enum_byname(struct Enum*e,const char*name,struct Obj**out){
  int i; if(!out||!name) return E_POINTER; *out=NULL;
  for(i=0;i<e->ntops;i++){ struct Obj*f=find_in(e->tops[i],name,NULL);
    if(f){ *out=f; obj_addref(f); return S_OK; } }
  return ERR_NOTFOUND; }
static void*vt_enum[]={(void*)enum_qi,(void*)enum_addref,(void*)enum_release,
  (void*)enum_next,(void*)enum_byid,(void*)enum_byname};

/* ---- IDirectXFileSaveObject ---- */
struct Save{ void**vt; LONG ref; HANDLE file; DWORD format; int wroteHeader; };
static LONG WINAPI save_qi(struct Save*s,const BYTE*iid,void**out){
  if(!out) return E_POINTER; *out=NULL;
  if(eq16(iid,IID_IUnknown)||eq16(iid,IID_Save)){ *out=s; s->ref++; return S_OK; }
  return E_NOINTERFACE; }
static LONG WINAPI save_addref(struct Save*s){ return ++s->ref; }
static LONG WINAPI save_release(struct Save*s){
  LONG r=--s->ref;
  if(r<=0){ if(s->file) CloseHandle(s->file); afree(s); }
  return r; }
static void save_write(struct Save*s,const char*data,DWORD n){
  DWORD w=0; if(s->file&&n) WriteFile(s->file,data,n,&w,NULL); }
static void save_str(struct Save*s,const char*str){ save_write(s,str,(DWORD)slen(str)); }
static LONG WINAPI save_templates(struct Save*s,DWORD count,const BYTE**guids){
  DWORD i; char line[96];
  for(i=0;i<count;i++){ const char*name=guids?tmpl_name(guids[i]):"";
    int n=0; const char*pre="// template ";
    while(pre[n]){line[n]=pre[n];n++;}
    { int j=0; while(name[j]&&n<90) line[n++]=name[j++]; }
    line[n++]='\n'; line[n]=0; save_str(s,line); }
  return S_OK; }
static LONG WINAPI save_createdata(struct Save*s,const BYTE*typeGuid,const char*name,
    const BYTE*idGuid,DWORD size,void*data,struct Obj**out){
  struct Obj*o; (void)s;
  if(!out) return E_POINTER; *out=NULL;
  o=new_obj(KIND_DATA); if(!o) return E_OUTOFMEMORY;
  scopy(o->type,tmpl_name(typeGuid),sizeof(o->type));
  scopy(o->name,name,sizeof(o->name));
  if(typeGuid) memcpy(o->typeGuid,typeGuid,16);
  else tmpl_guid(o->type,o->typeGuid);
  if(idGuid){ memcpy(o->guid,idGuid,16); o->hasGuid=1; }
  if(size&&data){ o->data=alloc(size); if(!o->data){obj_release(o);return E_OUTOFMEMORY;}
    memcpy(o->data,data,size); o->dataSize=size; }
  *out=o; return S_OK; }
static void save_obj(struct Save*s,struct Obj*o,int depth){
  int i; for(i=0;i<depth;i++) save_str(s,"  ");
  save_str(s,o->type[0]?o->type:"Data");
  if(o->name[0]){ save_str(s," "); save_str(s,o->name); }
  save_str(s," {\n");
  if(o->data&&o->dataSize) save_write(s,(const char*)o->data,o->dataSize);
  save_str(s,"\n");
  for(i=0;i<o->nkids;i++) if(o->kids[i]->kind==KIND_DATA) save_obj(s,o->kids[i],depth+1);
  for(i=0;i<depth;i++) save_str(s,"  ");
  save_str(s,"}\n"); }
static LONG WINAPI save_data(struct Save*s,struct Obj*o){
  if(!o||o->kind!=KIND_DATA) return E_INVALIDARG;
  if(!s->file) return ERR_BADFILE;
  save_obj(s,o,0); return S_OK; }
static void*vt_save[]={(void*)save_qi,(void*)save_addref,(void*)save_release,
  (void*)save_templates,(void*)save_createdata,(void*)save_data};

/* ---- IDirectXFile ---- */
struct File{ void**vt; LONG ref; int ntemplates; };
static LONG WINAPI file_qi(struct File*f,const BYTE*iid,void**out){
  if(!out) return E_POINTER; *out=NULL;
  if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IDirectXFile)){ *out=f; f->ref++; return S_OK; }
  return E_NOINTERFACE; }
static LONG WINAPI file_addref(struct File*f){ return ++f->ref; }
static LONG WINAPI file_release(struct File*f){
  LONG r=--f->ref; if(r<=0) afree(f); return r; }

static LONG parse_x(struct Enum*e,BYTE*buf,DWORD size){
  struct Parser ps;
  if(size<16||memcmp_(buf,"xof ",4)) return ERR_BADFILETYPE;
  /* header: xof 0303txt 0032 */
  if(!(buf[8]=='t'&&buf[9]=='x'&&buf[10]=='t')) return ERR_BADFILETYPE;
  ps.p=(const char*)buf+16; ps.end=(const char*)buf+size; ps.depth=0;
  for(;;){
    char type[64]; char name[64]; const char*body; DWORD bodySize;
    skip_ws(&ps);
    if(ps.p>=ps.end) break;
    if(!read_ident(&ps,type,sizeof(type))){
      /* stray token: skip one char, but a file of pure junk is an error */
      if(e->ntops==0) return ERR_PARSEERROR;
      ps.p++; continue; }
    name[0]=0;
    { struct Parser t=ps; char id2[64];
      if(read_ident(&t,id2,sizeof(id2))){ struct Parser t2=t; skip_ws(&t2);
        if(t2.p<t2.end&&*t2.p=='{'){ scopy(name,id2,sizeof(name)); ps=t; } } }
    skip_ws(&ps);
    if(ps.p>=ps.end||*ps.p!='{') return ERR_PARSEERROR;
    if(!read_block(&ps,&body,&bodySize)) return ERR_PARSEERROR;
    if(seq(type,"template")) continue; /* template definition, not data */
    { struct Obj*o=new_obj(KIND_DATA); if(!o) return E_OUTOFMEMORY;
      scopy(o->type,type,sizeof(o->type)); scopy(o->name,name,sizeof(o->name));
      tmpl_guid(type,o->typeGuid);
      o->data=alloc(bodySize+1);
      if(o->data){ memcpy(o->data,body,bodySize); o->data[bodySize]=0; o->dataSize=bodySize; }
      parse_children(o,body,bodySize);
      if(e->ntops>=e->cap){ int nc=e->cap?e->cap*2:8; int i;
        struct Obj**nt=alloc(sizeof(void*)*nc); if(!nt){obj_release(o);return E_OUTOFMEMORY;}
        for(i=0;i<e->ntops;i++) nt[i]=e->tops[i]; afree(e->tops); e->tops=nt; e->cap=nc; }
      e->tops[e->ntops++]=o; /* takes the ref */ } }
  return S_OK; }
static int memcmp_(const BYTE*a,const char*b,int n){
  int i; for(i=0;i<n;i++) if(a[i]!=(BYTE)b[i]) return 1; return 0; }

static LONG WINAPI file_createenum(struct File*f,void*source,DWORD options,struct Enum**out){
  struct Enum*e; LONG hr;
  (void)f;
  if(!out) return E_POINTER; *out=NULL;
  if(!source) return E_INVALIDARG;
  e=alloc(sizeof(struct Enum)); if(!e) return E_OUTOFMEMORY;
  e->vt=vt_enum; e->ref=1;
  if(options==0){ /* FROMFILE */
    HANDLE h=CreateFileA((const char*)source,GENERIC_READ,1,NULL,OPEN_EXISTING,0,NULL);
    DWORD size,rd=0;
    if(!h||h==(HANDLE)-1){ afree(e); return ERR_FILENOTFOUND; }
    size=GetFileSize(h,NULL);
    e->buf=alloc(size+1);
    if(!e->buf){ CloseHandle(h); afree(e); return E_OUTOFMEMORY; }
    ReadFile(h,e->buf,size,&rd,NULL); CloseHandle(h);
    hr=parse_x(e,e->buf,rd);
  } else if(options==2){ /* FROMMEMORY */
    DWORD*lm=(DWORD*)source; BYTE*mem=(BYTE*)lm[0]; DWORD size=lm[1];
    if(!mem||!size){ afree(e); return E_INVALIDARG; }
    e->buf=alloc(size+1);
    if(!e->buf){ afree(e); return E_OUTOFMEMORY; }
    memcpy(e->buf,mem,size);
    hr=parse_x(e,e->buf,size);
  } else { afree(e); return ERR_BADVALUE; } /* resource/stream/url unsupported */
  if(hr!=S_OK){ enum_release(e); return hr; }
  *out=e; return S_OK; }

static LONG WINAPI file_createsave(struct File*f,const char*filename,DWORD format,struct Save**out){
  struct Save*s; (void)f;
  if(!out) return E_POINTER; *out=NULL;
  if(!filename) return E_INVALIDARG;
  if(format>2) return ERR_BADVALUE;
  s=alloc(sizeof(struct Save)); if(!s) return E_OUTOFMEMORY;
  s->vt=vt_save; s->ref=1; s->format=format;
  s->file=CreateFileA(filename,GENERIC_WRITE,0,NULL,CREATE_ALWAYS,0,NULL);
  if(!s->file||s->file==(HANDLE)-1){ afree(s); return ERR_BADFILE; }
  save_str(s,format==0?"xof 0303bin 0032\n":"xof 0303txt 0032\n");
  s->wroteHeader=1;
  *out=s; return S_OK; }

static LONG WINAPI file_registertemplates(struct File*f,void*data,DWORD size){
  const char*p=(const char*)data; DWORD i; int found=0;
  if(!data||!size) return E_INVALIDARG;
  for(i=0;i+8<size;i++) if(memcmp_((const BYTE*)p+i,"template",8)==0){ found++; i+=8; }
  if(!found) return ERR_BADVALUE;
  f->ntemplates+=found; return S_OK; }

static void*vt_file[]={(void*)file_qi,(void*)file_addref,(void*)file_release,
  (void*)file_createenum,(void*)file_createsave,(void*)file_registertemplates};

LONG WINAPI DirectXFileCreate(struct File**out){
  struct File*f;
  if(!out) return E_POINTER; *out=NULL;
  f=alloc(sizeof(struct File)); if(!f) return E_OUTOFMEMORY;
  f->vt=vt_file; f->ref=1; *out=f; return S_OK; }

/* ---- IClassFactory ---- */
struct Factory{ void**vt; LONG ref; };
static LONG WINAPI fac_qi(struct Factory*fc,const BYTE*iid,void**out){
  if(!out) return E_POINTER; *out=NULL;
  if(eq16(iid,IID_IUnknown)||eq16(iid,IID_IClassFactory)){ *out=fc; fc->ref++; return S_OK; }
  return E_NOINTERFACE; }
static LONG WINAPI fac_addref(struct Factory*fc){ return ++fc->ref; }
static LONG WINAPI fac_release(struct Factory*fc){
  LONG r=--fc->ref; if(r<=0) afree(fc); return r; }
static LONG WINAPI fac_create(struct Factory*fc,void*outer,const BYTE*iid,void**out){
  struct File*f=NULL; LONG hr; (void)fc;
  if(!out) return E_POINTER; *out=NULL;
  if(outer) return (LONG)0x80040110; /* CLASS_E_NOAGGREGATION */
  hr=DirectXFileCreate(&f); if(hr!=S_OK) return hr;
  hr=file_qi(f,iid,out); file_release(f); return hr; }
static LONG WINAPI fac_lock(struct Factory*fc,BOOL lock){ (void)fc;(void)lock; return S_OK; }
static void*vt_factory[]={(void*)fac_qi,(void*)fac_addref,(void*)fac_release,
  (void*)fac_create,(void*)fac_lock};

LONG WINAPI DllGetClassObject(const BYTE*clsid,const BYTE*iid,void**out){
  struct Factory*fc; LONG hr;
  if(!out) return E_POINTER; *out=NULL;
  if(!eq16(clsid,CLSID_CDirectXFile)) return CLASSNOTAVAILABLE;
  fc=alloc(sizeof(struct Factory)); if(!fc) return E_OUTOFMEMORY;
  fc->vt=vt_factory; fc->ref=1;
  hr=fac_qi(fc,iid,out); fac_release(fc); return hr; }
LONG WINAPI DllCanUnloadNow(void){ return S_FALSE; }
LONG WINAPI DllRegisterServer(void){ return S_OK; }
LONG WINAPI DllUnregisterServer(void){ return S_OK; }
int WINAPI DllMain(void*h,DWORD reason,void*r){ (void)h;(void)reason;(void)r; return 1; }
