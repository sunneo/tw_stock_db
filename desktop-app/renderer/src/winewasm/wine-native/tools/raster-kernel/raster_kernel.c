/* 三角形像素迴圈（WebAssembly 向量指令版）；與 ../../raster_host.js 的 tri() 逐位元組相同，改一邊要改另一邊。
 * 直接匯入客體記憶體，不能有資料段、不能用堆疊（build.js 會檢查）。建置：node tools/raster-kernel/build.js */
#include <wasm_simd128.h>
typedef unsigned int u32; typedef unsigned short u16; typedef unsigned char u8;
#define PX static inline __attribute__((always_inline))
PX u32 t5(u32 i){ return (i*8424u)>>10; }          /* i*255/31 */
PX u32 t6(u32 i){ return (i*16580u)>>12; }         /* i*255/63 */
PX u32 from565(u32 v){ return 0xFF000000u|(t5(v>>11)<<16)|(t6((v>>5)&63)<<8)|t5(v&31); }
PX u32 texel(int kind,u32 row,int ix){
  if(kind==4)return ((u32*)(row&~3u))[ix];
  u32 v=((u16*)(row&~1u))[ix];
  if(kind==1)return from565(v);
  if(kind==2)return (((v>>12)*17)<<24)|((((v>>8)&15)*17)<<16)|((((v>>4)&15)*17)<<8)|((v&15)*17);
  return ((v&0x8000)?0xFF000000u:0)|(t5((v>>10)&31)<<16)|(t5((v>>5)&31)<<8)|t5(v&31); }
PX v128_t ext(u32 c){ return wasm_u16x8_extend_low_u8x16(wasm_i32x4_splat((int)c)); }   /* B G R A 各 16 位元 */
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
PX int apass(int fn,int al,int ref){ switch(fn){ case 1:return 0; case 2:return al<ref; case 3:return al==ref; case 4:return al<=ref; case 5:return al>ref; case 6:return al!=ref; case 7:return al>=ref; default:return 1; } }

/* 常數參數展開成專用迴圈：kind／linear／blend 不在像素迴圈裡判斷 */
PX int span(int kind,int linear,int blend,int bpp,const int*P,u32 row,int xs,int xe,float*zp,double z,double dz,
    v128_t c,v128_t dc,v128_t sp,v128_t dsp,int hasSp,int U,int dU,int V,int dV){
  const u32 tex=(u32)P[6]; const int tpitch=P[7],tw=P[9],th=P[10],clampu=P[11],clampv=P[12],usetex=P[14],amode=P[15],atest=P[17],aref=P[18],afunc=P[19];
  const int um=tw-1,vm=th-1,zfn=P[4],zwr=P[5],zon=P[3]!=0,uw=tw<<16,vw=th<<16; int count=0,x;
  const v128_t zero=wasm_i32x4_splat(0),m255=wasm_i32x4_splat(255);
  for(x=xs;x<=xe;x++,zp++,z+=dz,c=wasm_i32x4_add(c,dc),sp=wasm_i32x4_add(sp,dsp),U+=dU,V+=dV){
    if(zon){ float fz=(float)z; if(zfn==4){ if(!(fz<=*zp)&&!atest)continue; } else if(zfn==2){ if(!(fz<*zp)&&!atest)continue; } }   /* 沒有透明測試時先擋掉 */
    v128_t s=wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_shr(c,16),zero),m255); s=wasm_i16x8_narrow_i32x4(s,s);
    if(usetex){ v128_t t;
      if(!kind)t=wasm_i16x8_splat(255);
      else { int u=U,v=V;
        if(clampu){ if(u<0)u=0; if(u>uw)u=uw; }
        if(clampv){ if(v<0)v=0; if(v>vw)v=vw; }
        if(linear){ int ix,iy,ix1,iy1; u32 fu,fv,w11,r0,r1;
          if(!clampu)u&=uw-1; if(!clampv)v&=vw-1;
          u-=32768; v-=32768; ix=u>>16; iy=v>>16; ix1=ix+1; iy1=iy+1; fu=(u>>8)&255; fv=(v>>8)&255;
          if(ix<0)ix=0; if(ix>um)ix=um; if(ix1<0)ix1=0; if(ix1>um)ix1=um;
          if(iy<0)iy=0; if(iy>vm)iy=vm; if(iy1<0)iy1=0; if(iy1>vm)iy1=vm;
          r0=tex+(u32)(iy*tpitch); r1=tex+(u32)(iy1*tpitch); w11=(fu*fv)>>8;
          t=wasm_i16x8_add(wasm_i16x8_mul(ext(texel(kind,r0,ix)),wasm_i16x8_splat((short)(256-fu-fv+w11))),wasm_i16x8_mul(ext(texel(kind,r0,ix1)),wasm_i16x8_splat((short)(fu-w11))));
          t=wasm_i16x8_add(t,wasm_i16x8_add(wasm_i16x8_mul(ext(texel(kind,r1,ix)),wasm_i16x8_splat((short)(fv-w11))),wasm_i16x8_mul(ext(texel(kind,r1,ix1)),wasm_i16x8_splat((short)w11))));
          t=wasm_u16x8_shr(wasm_i16x8_add(t,wasm_i16x8_splat(128)),8); }
        else { int ix=u>>16,iy=v>>16;
          if(clampu){ if(ix>um)ix=um; } else ix&=um;
          if(clampv){ if(iy>vm)iy=vm; } else iy&=vm;
          t=ext(texel(kind,tex+(u32)(iy*tpitch),ix)); } }
      v128_t m=div255(wasm_i16x8_mul(t,s)),rgb=usetex==1?m:t,a=amode==1?t:amode==2?m:s;
      s=wasm_i16x8_shuffle(rgb,a,0,1,2,11,0,1,2,11); }
    if(hasSp){ v128_t q=wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_shr(sp,16),zero),m255); s=wasm_i16x8_min(wasm_i16x8_add(s,wasm_i16x8_narrow_i32x4(q,q)),wasm_i16x8_splat(255)); }
    int al=wasm_u16x8_extract_lane(s,3);
    if(atest&&!apass(afunc,al,aref))continue;
    if(zon){ float fz=(float)z; if(zfn==4){ if(!(fz<=*zp))continue; } else if(zfn==2){ if(!(fz<*zp))continue; } if(zwr)*zp=fz; }
    count++;
    if(blend){ v128_t d;
      if((blend==1||blend==3)&&!al)continue;
      d=ext(bpp==16?from565(((u16*)(row&~1u))[x]):((u32*)(row&~3u))[x]);
      if(blend==1)s=div255(wasm_i16x8_add(wasm_i16x8_mul(s,wasm_i16x8_splat((short)al)),wasm_i16x8_mul(d,wasm_i16x8_splat((short)(255-al)))));
      else { if(blend==3)s=div255(wasm_i16x8_mul(s,wasm_i16x8_splat((short)al))); s=wasm_i16x8_min(wasm_i16x8_add(s,d),wasm_i16x8_splat(255)); } }
    { u32 o=(u32)wasm_i32x4_extract_lane(wasm_u8x16_narrow_i16x8(s,s),0);
      if(bpp==16)((u16*)(row&~1u))[x]=(u16)(((o>>19)&31)<<11|((o>>10)&63)<<5|((o>>3)&31)); else ((u32*)(row&~3u))[x]=o; } }
  return count; }

#define ARGS P,row,xs,xe,zp,z,dz,c,dc,sp,dsp,hasSp,U,dU,V,dV
#define VARIANT(k,l) switch(blend){ case 0:n+=span(k,l,0,bpp,ARGS);break; case 1:n+=span(k,l,1,bpp,ARGS);break; case 2:n+=span(k,l,2,bpp,ARGS);break; default:n+=span(k,l,3,bpp,ARGS); }
__attribute__((export_name("tri"))) int tri(const int*P,int x0,int x1,int y0,int y1,
    double ax,double ay,double az,u32 ac,double au,double av,u32 as,
    double bx,double by,double bz,u32 bc,double bu,double bv,u32 bs,
    double cx,double cy,double cz,u32 cc,double cu,double cv,u32 cs){
  const double area=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax); int y,n=0;
  if(area==0)return 0;
  const double B0=(by-cy)/area,B1=(cy-ay)/area,B2=-B0-B1;
  const int hasSp=(as|bs|cs)!=0,kind=P[8],linear=P[13],blend=P[16],bpp=P[2],tw=P[9],th=P[10],sw=P[42]; const int flat=ac==bc&&bc==cc;
  const v128_t z4=wasm_i32x4_splat(0),r32=wasm_i32x4_splat(32);
  const v128_t aL=fch(ac),aH=fch2(ac),bL=fch(bc),bH=fch2(bc),cL=fch(cc),cH=fch2(cc);
  const v128_t dc=flat?z4:fix(grad(aL,bL,cL,B0,B1),grad(aH,bH,cH,B0,B1));
  const v128_t dsp=hasSp?fix(grad(fch(as),fch(bs),fch(cs),B0,B1),grad(fch2(as),fch2(bs),fch2(cs),B0,B1)):z4;
  int dU=0,dV=0; double dz=0;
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
    const u32 row=(u32)P[0]+(u32)(y*P[1]); float*zp=(float*)(((u32)P[3]&~3u)+(u32)(y*sw+xs)*4u);
    if(!kind)VARIANT(0,0) else if(kind==4){ if(linear)VARIANT(4,1) else VARIANT(4,0) }
    else if(kind==1){ if(linear)VARIANT(1,1) else VARIANT(1,0) } else { if(linear)VARIANT(kind,1) else VARIANT(kind,0) } }
  return n; }
