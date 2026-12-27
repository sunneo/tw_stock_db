/* 三角形像素迴圈（WebAssembly 向量指令版）；與 ../../raster_host.js 的 tri() 逐位元組相同，改一邊要改另一邊。
 * 直接匯入客體記憶體，不能有資料段、不能用堆疊（build.js 會檢查）。建置：node tools/raster-kernel/build.js */
#include <wasm_simd128.h>
typedef unsigned int u32; typedef unsigned short u16; typedef unsigned char u8;
#define PX static inline __attribute__((always_inline))
/* i*255/31＝(i*8424)>>10，i*255/63＝(i*16580)>>12 */
PX v128_t div255(v128_t x){ return wasm_u16x8_shr(wasm_i16x8_add(wasm_i16x8_add(x,wasm_i16x8_splat(1)),wasm_u16x8_shr(x,8)),8); }
PX v128_t chan(u32 c){ return wasm_i32x4_make(c&255,(c>>8)&255,(c>>16)&255,c>>24); }
PX v128_t fch(u32 c){ return wasm_f64x2_convert_low_i32x4(chan(c)); }
PX v128_t fch2(u32 c){ v128_t v=chan(c); return wasm_f64x2_convert_low_i32x4(wasm_i32x4_shuffle(v,v,2,3,2,3)); }
PX v128_t fix(v128_t lo,v128_t hi){ v128_t f=wasm_f64x2_splat(65536.0);   /* (int)(v*65536) */
  return wasm_i32x4_shuffle(wasm_i32x4_trunc_sat_f64x2_zero(wasm_f64x2_mul(lo,f)),wasm_i32x4_trunc_sat_f64x2_zero(wasm_f64x2_mul(hi,f)),0,1,4,5); }
PX v128_t mix3(v128_t a,v128_t b,v128_t c,double w0,double w1,double w2){
  return wasm_f64x2_add(wasm_f64x2_add(wasm_f64x2_mul(wasm_f64x2_splat(w0),a),wasm_f64x2_mul(wasm_f64x2_splat(w1),b)),wasm_f64x2_mul(wasm_f64x2_splat(w2),c)); }
PX v128_t grad(v128_t a,v128_t b,v128_t c,double B0,double B1){
  return wasm_f64x2_add(wasm_f64x2_mul(wasm_f64x2_splat(B0),wasm_f64x2_sub(a,c)),wasm_f64x2_mul(wasm_f64x2_splat(B1),wasm_f64x2_sub(b,c))); }

/* ---- 一次 4 個像素。像素用 2 個 i16x8（各 2 像素的 B G R A），貼圖與畫面讀寫是逐道純量 ---- */
#define SPLAT32(v) wasm_i32x4_splat((int)(v))
PX v128_t vt5(v128_t i){ return wasm_u32x4_shr(wasm_i32x4_mul(i,SPLAT32(8424)),10); }
PX v128_t vt6(v128_t i){ return wasm_u32x4_shr(wasm_i32x4_mul(i,SPLAT32(16580)),12); }
PX v128_t vargb(v128_t a,v128_t r,v128_t g,v128_t b){ return wasm_v128_or(wasm_v128_or(wasm_i32x4_shl(a,24),wasm_i32x4_shl(r,16)),wasm_v128_or(wasm_i32x4_shl(g,8),b)); }
PX v128_t vfrom565(v128_t v){ const v128_t m31=SPLAT32(31);
  return vargb(SPLAT32(255),vt5(wasm_u32x4_shr(v,11)),vt6(wasm_v128_and(wasm_u32x4_shr(v,5),SPLAT32(63))),vt5(wasm_v128_and(v,m31))); }
/* 4 道的貼圖取樣：row＝各道該列起始位址，ix＝各道欄號 */
PX v128_t vtexel(int kind,v128_t row,v128_t ix){
  if(kind==4){ v128_t a=wasm_i32x4_add(wasm_v128_and(row,SPLAT32(~3u)),wasm_i32x4_shl(ix,2));
    return wasm_i32x4_make(*(int*)wasm_i32x4_extract_lane(a,0),*(int*)wasm_i32x4_extract_lane(a,1),*(int*)wasm_i32x4_extract_lane(a,2),*(int*)wasm_i32x4_extract_lane(a,3)); }
  v128_t a=wasm_i32x4_add(wasm_v128_and(row,SPLAT32(~1u)),wasm_i32x4_shl(ix,1));
  v128_t v=wasm_i32x4_make(*(u16*)wasm_i32x4_extract_lane(a,0),*(u16*)wasm_i32x4_extract_lane(a,1),*(u16*)wasm_i32x4_extract_lane(a,2),*(u16*)wasm_i32x4_extract_lane(a,3));
  if(kind==1)return vfrom565(v);
  const v128_t m31=SPLAT32(31),m15=SPLAT32(15),x17=SPLAT32(17);
  if(kind==2)return vargb(wasm_i32x4_mul(wasm_u32x4_shr(v,12),x17),wasm_i32x4_mul(wasm_v128_and(wasm_u32x4_shr(v,8),m15),x17),wasm_i32x4_mul(wasm_v128_and(wasm_u32x4_shr(v,4),m15),x17),wasm_i32x4_mul(wasm_v128_and(v,m15),x17));
  return vargb(wasm_v128_and(wasm_i32x4_shr(wasm_i32x4_shl(v,16),31),SPLAT32(255)),vt5(wasm_v128_and(wasm_u32x4_shr(v,10),m31)),vt5(wasm_v128_and(wasm_u32x4_shr(v,5),m31)),vt5(wasm_v128_and(v,m31))); }
/* 把每像素的權重（i32x4）展成一對像素的 8 個 16 位元道 */
#define WLO(w) wasm_i16x8_shuffle(w,w,0,0,0,0,2,2,2,2)
#define WHI(w) wasm_i16x8_shuffle(w,w,4,4,4,4,6,6,6,6)
#define ALPHA2(s) wasm_i16x8_shuffle(s,s,3,3,3,3,7,7,7,7)
PX v128_t shade(v128_t t,v128_t s,int usetex,int amode){
  v128_t m=div255(wasm_i16x8_mul(t,s)),rgb=usetex==1?m:t,a=amode==1?t:amode==2?m:s;
  return wasm_i16x8_shuffle(rgb,a,0,1,2,11,4,5,6,15); }
PX v128_t clamp16(v128_t lo,v128_t hi){ return wasm_i16x8_min(wasm_i16x8_max(wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(lo,16),wasm_i32x4_shr(hi,16)),wasm_i32x4_splat(0)),wasm_i16x8_splat(255)); }
/* 透視：4 個像素的定點屬性值（分子 n 起、每像素加 dn；inv01/inv23＝1/分母）。
 * 算式與累加順序同 raster_host.js tri()：((n*inv)*scale) 截斷＋add。 */
PX v128_t pfix(double n,double dn,v128_t inv01,v128_t inv23,double scale,int add){
  double n1=n+dn,n2=n1+dn,n3=n2+dn;
  v128_t a=wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_make(n,n1),inv01),wasm_f64x2_splat(scale));
  v128_t b=wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_make(n2,n3),inv23),wasm_f64x2_splat(scale));
  return wasm_i32x4_add(wasm_i32x4_shuffle(wasm_i32x4_trunc_sat_f64x2_zero(a),wasm_i32x4_trunc_sat_f64x2_zero(b),0,1,4,5),SPLAT32(add)); }
/* 4 道（各道是 4 個像素的同一個色版）轉成 span 用的 s0/s1（各 2 個像素的 B G R A） */
PX void pchan(v128_t B,v128_t G,v128_t R,v128_t A,v128_t*s0,v128_t*s1){
  v128_t bg=wasm_i16x8_narrow_i32x4(B,G),ra=wasm_i16x8_narrow_i32x4(R,A);
  *s0=wasm_i16x8_shuffle(bg,ra,0,4,8,12,1,5,9,13); *s1=wasm_i16x8_shuffle(bg,ra,2,6,10,14,3,7,11,15); }
PX v128_t pclamp(v128_t v){ return wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_shr(v,16),SPLAT32(0)),SPLAT32(255)); }
PX v128_t avec(int fn,v128_t al,v128_t ref){ switch(fn){ case 1:return SPLAT32(0); case 2:return wasm_i32x4_lt(al,ref); case 3:return wasm_i32x4_eq(al,ref); case 4:return wasm_i32x4_le(al,ref); case 5:return wasm_i32x4_gt(al,ref); case 6:return wasm_i32x4_ne(al,ref); case 7:return wasm_i32x4_ge(al,ref); default:return SPLAT32(-1); } }
PX v128_t blendv(int blend,v128_t s,v128_t d){
  if(blend==1){ v128_t a=ALPHA2(s); return div255(wasm_i16x8_add(wasm_i16x8_mul(s,a),wasm_i16x8_mul(d,wasm_i16x8_sub(wasm_i16x8_splat(255),a)))); }
  if(blend==3)s=div255(wasm_i16x8_mul(s,ALPHA2(s)));
  return wasm_i16x8_min(wasm_i16x8_add(s,d),wasm_i16x8_splat(255)); }

/* 常數參數展開成專用迴圈：kind／linear／blend 不在像素迴圈裡判斷 */
PX int span(int kind,int linear,int blend,int bpp,const int*P,u32 row,int xs,int xe,float*zp,double z,double dz,
    v128_t c,v128_t dc,v128_t sp,v128_t dsp,int hasSp,int U,int dU,int V,int dV,
    int persp,int flat,double den,double dden,double nb,double ng,double nr,double na,double dnb,double dng,double dnr,double dna,
    double nsb,double nsg,double nsr,double dnsb,double dnsg,double dnsr,double nU,double dnU,double nV,double dnV){
  const u32 tex=(u32)P[6]; const int tpitch=P[7],tw=P[9],th=P[10],clampu=P[11],clampv=P[12],usetex=P[14],amode=P[15],atest=P[17],aref=P[18],afunc=P[19];
  const int um=tw-1,vm=th-1,zfn=P[4],zwr=P[5],zon=P[3]!=0,uw=tw<<16,vw=th<<16; int count=0,x;
  const v128_t lane=wasm_i32x4_make(0,1,2,3),zero=SPLAT32(0),z4_=zero,vum=SPLAT32(um),vvm=SPLAT32(vm);
  const v128_t dc2=wasm_i32x4_shl(dc,1),dc4=wasm_i32x4_shl(dc,2),dsp2=wasm_i32x4_shl(dsp,1),dsp4=wasm_i32x4_shl(dsp,2);
  v128_t U4=wasm_i32x4_add(SPLAT32(U),wasm_i32x4_mul(lane,SPLAT32(dU))),V4=wasm_i32x4_add(SPLAT32(V),wasm_i32x4_mul(lane,SPLAT32(dV)));
  const v128_t dU4=SPLAT32((u32)dU*4u),dV4=SPLAT32((u32)dV*4u);
  for(x=xs;x<=xe;x+=4,zp+=4,c=wasm_i32x4_add(c,dc4),sp=wasm_i32x4_add(sp,dsp4),U4=wasm_i32x4_add(U4,dU4),V4=wasm_i32x4_add(V4,dV4)){
    int m=xe-x>=3?15:(2<<(xe-x))-1;
    v128_t ps0=z4_,ps1=z4_,psp0=z4_,psp1=z4_;
    if(persp){ /* 先算這 4 個像素並把分子／分母推進到下一組，之後的 continue 才不會錯位 */
      double d1=den+dden,d2=d1+dden,d3=d2+dden;
      v128_t inv01=wasm_f64x2_div(wasm_f64x2_splat(1.0),wasm_f64x2_make(den,d1));
      v128_t inv23=wasm_f64x2_div(wasm_f64x2_splat(1.0),wasm_f64x2_make(d2,d3));
      den=d3+dden;
      if(!flat){ pchan(pclamp(pfix(nb,dnb,inv01,inv23,65536.0,32)),pclamp(pfix(ng,dng,inv01,inv23,65536.0,32)),
                        pclamp(pfix(nr,dnr,inv01,inv23,65536.0,32)),pclamp(pfix(na,dna,inv01,inv23,65536.0,32)),&ps0,&ps1);
        nb+=dnb; nb+=dnb; nb+=dnb; nb+=dnb; ng+=dng; ng+=dng; ng+=dng; ng+=dng;
        nr+=dnr; nr+=dnr; nr+=dnr; nr+=dnr; na+=dna; na+=dna; na+=dna; na+=dna; }
      if(hasSp){ pchan(pclamp(pfix(nsb,dnsb,inv01,inv23,65536.0,32)),pclamp(pfix(nsg,dnsg,inv01,inv23,65536.0,32)),
                       pclamp(pfix(nsr,dnsr,inv01,inv23,65536.0,32)),z4_,&psp0,&psp1);
        nsb+=dnsb; nsb+=dnsb; nsb+=dnsb; nsb+=dnsb; nsg+=dnsg; nsg+=dnsg; nsg+=dnsg; nsg+=dnsg;
        nsr+=dnsr; nsr+=dnsr; nsr+=dnsr; nsr+=dnsr; }
      if(kind){ U4=pfix(nU,dnU,inv01,inv23,(double)tw*65536.0,0); V4=pfix(nV,dnV,inv01,inv23,(double)th*65536.0,0);
        nU+=dnU; nU+=dnU; nU+=dnU; nU+=dnU; nV+=dnV; nV+=dnV; nV+=dnV; nV+=dnV; }
    }
    /* 深度值要和逐像素累加完全一樣 */
    double z1=z+dz,z2=z1+dz,z3=z2+dz; v128_t fz=wasm_f32x4_make((float)z,(float)z1,(float)z2,(float)z3); z=z3+dz;
    if(zon){   /* 深度先測（沒過的像素不管透明測試結果都不畫）；整組被擋就跳過 */
      if(zfn==4)m&=wasm_i32x4_bitmask(wasm_f32x4_le(fz,wasm_v128_load(zp))); else if(zfn==2)m&=wasm_i32x4_bitmask(wasm_f32x4_lt(fz,wasm_v128_load(zp)));
      if(!m)continue; }
    v128_t s0=(persp&&!flat)?ps0:clamp16(c,wasm_i32x4_add(c,dc)),s1=(persp&&!flat)?ps1:clamp16(wasm_i32x4_add(c,dc2),wasm_i32x4_add(c,wasm_i32x4_add(dc2,dc)));
    if(usetex){ v128_t t0,t1;
      if(!kind){ t0=wasm_i16x8_splat(255); t1=t0; }
      else { v128_t u=U4,v=V4;
        if(clampu)u=wasm_i32x4_min(wasm_i32x4_max(u,zero),SPLAT32(uw));
        if(clampv)v=wasm_i32x4_min(wasm_i32x4_max(v,zero),SPLAT32(vw));
        if(linear){
          if(!clampu)u=wasm_v128_and(u,SPLAT32(uw-1)); if(!clampv)v=wasm_v128_and(v,SPLAT32(vw-1));
          u=wasm_i32x4_sub(u,SPLAT32(32768)); v=wasm_i32x4_sub(v,SPLAT32(32768));
          v128_t ix=wasm_i32x4_shr(u,16),iy=wasm_i32x4_shr(v,16),fu=wasm_v128_and(wasm_u32x4_shr(u,8),SPLAT32(255)),fv=wasm_v128_and(wasm_u32x4_shr(v,8),SPLAT32(255));
          v128_t ix1=wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(ix,SPLAT32(1)),zero),vum),iy1=wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(iy,SPLAT32(1)),zero),vvm);
          ix=wasm_i32x4_min(wasm_i32x4_max(ix,zero),vum); iy=wasm_i32x4_min(wasm_i32x4_max(iy,zero),vvm);
          v128_t r0=wasm_i32x4_add(SPLAT32(tex),wasm_i32x4_mul(iy,SPLAT32(tpitch))),r1=wasm_i32x4_add(SPLAT32(tex),wasm_i32x4_mul(iy1,SPLAT32(tpitch)));
          v128_t c00=vtexel(kind,r0,ix),c10=vtexel(kind,r0,ix1),c01=vtexel(kind,r1,ix),c11=vtexel(kind,r1,ix1);
          v128_t w11=wasm_u32x4_shr(wasm_i32x4_mul(fu,fv),8),w10=wasm_i32x4_sub(fu,w11),w01=wasm_i32x4_sub(fv,w11),w00=wasm_i32x4_add(wasm_i32x4_sub(wasm_i32x4_sub(SPLAT32(256),fu),fv),w11);
#define MIX(X,W) wasm_u16x8_shr(wasm_i16x8_add(wasm_i16x8_add(wasm_i16x8_add(wasm_i16x8_mul(wasm_u16x8_extend_##X##_u8x16(c00),W(w00)),wasm_i16x8_mul(wasm_u16x8_extend_##X##_u8x16(c10),W(w10))), \
          wasm_i16x8_add(wasm_i16x8_mul(wasm_u16x8_extend_##X##_u8x16(c01),W(w01)),wasm_i16x8_mul(wasm_u16x8_extend_##X##_u8x16(c11),W(w11)))),wasm_i16x8_splat(128)),8)
          t0=MIX(low,WLO); t1=MIX(high,WHI);
        } else { v128_t ix=wasm_i32x4_shr(u,16),iy=wasm_i32x4_shr(v,16);
          ix=clampu?wasm_i32x4_min(ix,vum):wasm_v128_and(ix,vum);
          iy=clampv?wasm_i32x4_min(iy,vvm):wasm_v128_and(iy,vvm);
          v128_t t=vtexel(kind,wasm_i32x4_add(SPLAT32(tex),wasm_i32x4_mul(iy,SPLAT32(tpitch))),ix);
          t0=wasm_u16x8_extend_low_u8x16(t); t1=wasm_u16x8_extend_high_u8x16(t); } }
      s0=shade(t0,s0,usetex,amode); s1=shade(t1,s1,usetex,amode); }
    if(hasSp){ const v128_t m16=wasm_i16x8_splat(255);
      s0=wasm_i16x8_min(wasm_i16x8_add(s0,persp?psp0:clamp16(sp,wasm_i32x4_add(sp,dsp))),m16);
      s1=wasm_i16x8_min(wasm_i16x8_add(s1,persp?psp1:clamp16(wasm_i32x4_add(sp,dsp2),wasm_i32x4_add(sp,wasm_i32x4_add(dsp2,dsp)))),m16); }
    v128_t al=wasm_u32x4_extend_low_u16x8(wasm_i16x8_shuffle(s0,s1,3,7,11,15,3,7,11,15));
    if(atest){ m&=wasm_i32x4_bitmask(avec(afunc,al,SPLAT32(aref))); if(!m)continue; }
    if(zon&&zwr){ if(m==15)wasm_v128_store(zp,fz); else {
      if(m&1)zp[0]=wasm_f32x4_extract_lane(fz,0); if(m&2)zp[1]=wasm_f32x4_extract_lane(fz,1); if(m&4)zp[2]=wasm_f32x4_extract_lane(fz,2); if(m&8)zp[3]=wasm_f32x4_extract_lane(fz,3); } }
    count+=__builtin_popcount(m);
    if(blend==1||blend==3){ m&=~wasm_i32x4_bitmask(wasm_i32x4_eq(al,zero)); if(!m)continue; }
    u16*p16=(u16*)(row&~1u)+x; u32*p32=(u32*)(row&~3u)+x;
    if(blend){ v128_t d;   /* 只讀要混的那幾道（跨度外的位址可能超出記憶體） */
      if(bpp==16){
        d=m==15?wasm_u32x4_load16x4(p16):wasm_i32x4_make(m&1?p16[0]:0,m&2?p16[1]:0,m&4?p16[2]:0,m&8?p16[3]:0);
        d=vfrom565(d);
      } else d=m==15?wasm_v128_load(p32):wasm_i32x4_make(m&1?p32[0]:0,m&2?p32[1]:0,m&4?p32[2]:0,m&8?p32[3]:0);
      s0=blendv(blend,s0,wasm_u16x8_extend_low_u8x16(d)); s1=blendv(blend,s1,wasm_u16x8_extend_high_u8x16(d)); }
    v128_t o=wasm_u8x16_narrow_i16x8(s0,s1);
    if(bpp==16){
      o=wasm_v128_or(wasm_v128_or(wasm_i32x4_shl(wasm_v128_and(wasm_u32x4_shr(o,19),SPLAT32(31)),11),wasm_i32x4_shl(wasm_v128_and(wasm_u32x4_shr(o,10),SPLAT32(63)),5)),wasm_v128_and(wasm_u32x4_shr(o,3),SPLAT32(31)));
      o=wasm_i16x8_shuffle(o,o,0,2,4,6,0,2,4,6);
      if(m==15)wasm_v128_store64_lane(p16,o,0); else {
        if(m&1)p16[0]=wasm_u16x8_extract_lane(o,0); if(m&2)p16[1]=wasm_u16x8_extract_lane(o,1); if(m&4)p16[2]=wasm_u16x8_extract_lane(o,2); if(m&8)p16[3]=wasm_u16x8_extract_lane(o,3); }
    } else { if(m==15)wasm_v128_store(p32,o); else {
        if(m&1)p32[0]=wasm_i32x4_extract_lane(o,0); if(m&2)p32[1]=wasm_i32x4_extract_lane(o,1); if(m&4)p32[2]=wasm_i32x4_extract_lane(o,2); if(m&8)p32[3]=wasm_i32x4_extract_lane(o,3); } } }
  return count; }

#define ARGS P,row,xs,xe,zp,z,dz,c,dc,sp,dsp,hasSp,U,dU,V,dV,persp,flat,den,dden,nb,ng,nr,na,dnb,dng,dnr,dna,nsb,nsg,nsr,dnsb,dnsg,dnsr,nU,dnU,nV,dnV
#define VARIANT(k,l) switch(blend){ case 0:n+=span(k,l,0,bpp,ARGS);break; case 1:n+=span(k,l,1,bpp,ARGS);break; case 2:n+=span(k,l,2,bpp,ARGS);break; default:n+=span(k,l,3,bpp,ARGS); }
__attribute__((export_name("tri"))) int tri(const int*P,int x0,int x1,int y0,int y1,
    double ax,double ay,double az,u32 ac,double au,double av,u32 as,
    double bx,double by,double bz,u32 bc,double bu,double bv,u32 bs,
    double cx,double cy,double cz,u32 cc,double cu,double cv,u32 cs,double aiw,double biw,double ciw){
  if(!(aiw>0&&aiw<1e30))aiw=1; if(!(biw>0&&biw<1e30))biw=1; if(!(ciw>0&&ciw<1e30))ciw=1;
  /* P[76]＝TEXWRAP_MAGIC｜旗標（同 raster_host.js）：1 WRAPU unwrap、2 WRAPV unwrap、4 仿射 */
  const int tflags=((P[76]>>8)==0x465257)?(P[76]&7):0;
  if(tflags&1){ double df; df=au-bu; if(df>-16&&df<16)bu+=(int)(df+0.5)-(df+0.5<0&&df+0.5!=(int)(df+0.5)?1:0);
                 df=au-cu; if(df>-16&&df<16)cu+=(int)(df+0.5)-(df+0.5<0&&df+0.5!=(int)(df+0.5)?1:0); }
  if(tflags&2){ double df; df=av-bv; if(df>-16&&df<16)bv+=(int)(df+0.5)-(df+0.5<0&&df+0.5!=(int)(df+0.5)?1:0);
                 df=av-cv; if(df>-16&&df<16)cv+=(int)(df+0.5)-(df+0.5<0&&df+0.5!=(int)(df+0.5)?1:0); }
  int persp=!(tflags&4)&&!(aiw==biw&&biw==ciw);
  const double area=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax); int y,n=0;
  if(area==0)return 0;
  const double B0=(by-cy)/area,B1=(cy-ay)/area,B2=-B0-B1;
  const int hasSp=(as|bs|cs)!=0,kind=P[8],linear=P[13],blend=P[16],bpp=P[2],tw=P[9],th=P[10],sw=P[42]; const int flat=ac==bc&&bc==cc;
  persp=persp&&((kind&&(P[14]||P[15]))||!flat||hasSp);
  const v128_t z4=wasm_i32x4_splat(0),r32=wasm_i32x4_splat(32);
  const v128_t aL=fch(ac),aH=fch2(ac),bL=fch(bc),bH=fch2(bc),cL=fch(cc),cH=fch2(cc);
  const v128_t dc=flat?z4:fix(grad(aL,bL,cL,B0,B1),grad(aH,bH,cH,B0,B1));
  const v128_t dsp=hasSp?fix(grad(fch(as),fch(bs),fch(cs),B0,B1),grad(fch2(as),fch2(bs),fch2(cs),B0,B1)):z4;
  int dU=0,dV=0; double dz=0;
  double dden=0,dnb=0,dng=0,dnr=0,dna=0,dnsb=0,dnsg=0,dnsr=0,dnU=0,dnV=0;
  if(persp){ const double ab=ac&255,ag=(ac>>8)&255,ar=(ac>>16)&255,aa=ac>>24,bb=bc&255,bg=(bc>>8)&255,br=(bc>>16)&255,ba=bc>>24,
      cb=cc&255,cg=(cc>>8)&255,cr=(cc>>16)&255,ca=cc>>24;
    dden=B0*(aiw-ciw)+B1*(biw-ciw);
    if(!flat){ dnb=B0*(ab*aiw-cb*ciw)+B1*(bb*biw-cb*ciw); dng=B0*(ag*aiw-cg*ciw)+B1*(bg*biw-cg*ciw);
      dnr=B0*(ar*aiw-cr*ciw)+B1*(br*biw-cr*ciw); dna=B0*(aa*aiw-ca*ciw)+B1*(ba*biw-ca*ciw); }
    if(hasSp){ dnsb=B0*((as&255)*aiw-(cs&255)*ciw)+B1*((bs&255)*biw-(cs&255)*ciw);
      dnsg=B0*(((as>>8)&255)*aiw-((cs>>8)&255)*ciw)+B1*(((bs>>8)&255)*biw-((cs>>8)&255)*ciw);
      dnsr=B0*((as>>16)*aiw-(cs>>16)*ciw)+B1*((bs>>16)*biw-(cs>>16)*ciw); }
    if(kind){ dnU=B0*(au*aiw-cu*ciw)+B1*(bu*biw-cu*ciw); dnV=B0*(av*aiw-cv*ciw)+B1*(bv*biw-cv*ciw); } }
  if(kind){ dU=(int)((B0*(au-cu)+B1*(bu-cu))*tw*65536.0); dV=(int)((B0*(av-cv)+B1*(bv-cv))*th*65536.0); }
  if(P[3])dz=B0*(az-cz)+B1*(bz-cz);
  for(y=y0;y<y1;y++){ const double py=y+0.5; double A0=(bx*(cy-py)-(by-py)*cx)/area,A1=(cx*(ay-py)-(cy-py)*ax)/area,A2=1-A0-A1,lo=x0,hi=x1,r;
    if(B0>0){ r=-A0/B0; if(r>lo)lo=r; } else if(B0<0){ r=-A0/B0; if(r<hi)hi=r; } else if(A0<0)continue;
    if(B1>0){ r=-A1/B1; if(r>lo)lo=r; } else if(B1<0){ r=-A1/B1; if(r<hi)hi=r; } else if(A1<0)continue;
    if(B2>0){ r=-A2/B2; if(r>lo)lo=r; } else if(B2<0){ r=-A2/B2; if(r<hi)hi=r; } else if(A2<0)continue;
    if(!(hi>=lo-1))continue;
    int xs=(int)(lo-0.5)-1,xe=(int)(hi-0.5)+1; if(xs<x0)xs=x0; if(xe>x1-1)xe=x1-1;
    for(;xs<=xe;xs++){ double u0=A0+B0*(xs+0.5),u1=A1+B1*(xs+0.5); if(u0>=0&&u1>=0&&1-u0-u1>=0)break; }
    for(;xe>=xs;xe--){ double u0=A0+B0*(xe+0.5),u1=A1+B1*(xe+0.5); if(u0>=0&&u1>=0&&1-u0-u1>=0)break; }
    if(xs>xe)continue;
    const double px=xs+0.5,w0=A0+B0*px,w1=A1+B1*px,w2=1-w0-w1; int U=0,V=0; double z=0;
    v128_t c=wasm_i32x4_add(flat?wasm_i32x4_shl(chan(ac),16):fix(mix3(aL,bL,cL,w0,w1,w2),mix3(aH,bH,cH,w0,w1,w2)),r32),sp=z4;
    if(hasSp)sp=wasm_i32x4_add(fix(mix3(fch(as),fch(bs),fch(cs),w0,w1,w2),mix3(fch2(as),fch2(bs),fch2(cs),w0,w1,w2)),r32);
    if(kind){ U=(int)((w0*au+w1*bu+w2*cu)*tw*65536.0); V=(int)((w0*av+w1*bv+w2*cv)*th*65536.0); }
    if(P[3])z=w0*az+w1*bz+w2*cz;
    double den=0,nb=0,ng=0,nr=0,na=0,nsb=0,nsg=0,nsr=0,nU=0,nV=0;
    if(persp){ den=w0*aiw+w1*biw+w2*ciw;
      if(!flat){ nb=w0*((ac&255)*aiw)+w1*((bc&255)*biw)+w2*((cc&255)*ciw);
        ng=w0*(((ac>>8)&255)*aiw)+w1*(((bc>>8)&255)*biw)+w2*(((cc>>8)&255)*ciw);
        nr=w0*(((ac>>16)&255)*aiw)+w1*(((bc>>16)&255)*biw)+w2*(((cc>>16)&255)*ciw);
        na=w0*((ac>>24)*aiw)+w1*((bc>>24)*biw)+w2*((cc>>24)*ciw); }
      if(hasSp){ nsb=w0*((as&255)*aiw)+w1*((bs&255)*biw)+w2*((cs&255)*ciw);
        nsg=w0*(((as>>8)&255)*aiw)+w1*(((bs>>8)&255)*biw)+w2*(((cs>>8)&255)*ciw);
        nsr=w0*((as>>16)*aiw)+w1*((bs>>16)*biw)+w2*((cs>>16)*ciw); }
      if(kind){ nU=w0*(au*aiw)+w1*(bu*biw)+w2*(cu*ciw); nV=w0*(av*aiw)+w1*(bv*biw)+w2*(cv*ciw); } }
    const u32 row=(u32)P[0]+(u32)(y*P[1]); float*zp=(float*)(((u32)P[3]&~3u)+(u32)(y*sw+xs)*4u);
    if(!kind)VARIANT(0,0) else if(kind==4){ if(linear)VARIANT(4,1) else VARIANT(4,0) }
    else if(kind==1){ if(linear)VARIANT(1,1) else VARIANT(1,0) } else { if(linear)VARIANT(kind,1) else VARIANT(kind,0) } }
  return n; }
