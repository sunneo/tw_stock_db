// Made by tools/qemu/gpu/cuda/tex.sh from tex.cu: what a texture unit does, in PTX (FaPtxTex).
(function (root, t) { if (typeof module === 'object' && module.exports) { module.exports = t; } else { root.FaPtxTex = t; } })(typeof self !== 'undefined' ? self : this, `.version 7.5
.target sm_52
.address_size 64
.visible .func (.param .align 16 .b8 func_retval0[16]) fa_tex(
.param .b64 fa_tex_param_0,
.param .b32 fa_tex_param_1,
.param .b32 fa_tex_param_2,
.param .b32 fa_tex_param_3,
.param .b32 fa_tex_param_4,
.param .b32 fa_tex_param_5
)
{
.reg .pred %p<110>;
.reg .f32 %f<137>;
.reg .b32 %r<255>;
.reg .b64 %rd<50>;
ld.param.u64 %rd25, [fa_tex_param_0];
ld.param.u32 %r117, [fa_tex_param_1];
ld.param.u32 %r118, [fa_tex_param_2];
ld.param.f32 %f51, [fa_tex_param_3];
ld.param.f32 %f52, [fa_tex_param_4];
ld.param.f32 %f53, [fa_tex_param_5];
ld.global.u64 %rd1, [%rd25];
ld.global.u32 %rd2, [%rd25+20];
ld.global.u32 %rd3, [%rd25+24];
ld.global.u32 %r1, [%rd25+28];
ld.global.u32 %r2, [%rd25+16];
setp.gt.s32 %p1, %r2, %r118;
add.s32 %r3, %r2, -1;
selp.b32 %r119, %r118, %r3, %p1;
setp.lt.s32 %p2, %r118, 0;
selp.b32 %r244, 0, %r119, %p2;
ld.global.u32 %r5, [%rd25+32];
ld.global.u32 %r6, [%rd25+8];
cvt.rn.f32.s32 %f54, %r6;
mul.f32 %f55, %f54, %f51;
and.b32 %r120, %r5, 1;
setp.eq.b32 %p3, %r120, 1;
selp.f32 %f1, %f55, %f51, %p3;
ld.global.u32 %r7, [%rd25+12];
cvt.rn.f32.s32 %f56, %r7;
mul.f32 %f57, %f56, %f52;
selp.f32 %f58, %f57, %f52, %p3;
setp.gt.s32 %p4, %r117, 1;
selp.f32 %f2, %f58, 0f00000000, %p4;
cvt.rn.f32.s32 %f59, %r2;
mul.f32 %f60, %f59, %f53;
selp.f32 %f61, %f60, %f53, %p3;
setp.gt.s32 %p5, %r117, 2;
selp.f32 %f3, %f61, 0f00000000, %p5;
ld.global.u32 %r121, [%rd25+36];
and.b32 %r122, %r121, 1;
setp.eq.b32 %p6, %r122, 1;
or.pred %p7, %p6, %p3;
selp.b32 %r8, %r121, 1, %p7;
ld.global.u32 %r123, [%rd25+40];
and.b32 %r124, %r123, 1;
setp.eq.b32 %p8, %r124, 1;
or.pred %p9, %p8, %p3;
selp.b32 %r9, %r123, 1, %p9;
ld.global.u32 %r125, [%rd25+44];
and.b32 %r126, %r125, 1;
setp.eq.b32 %p10, %r126, 1;
or.pred %p11, %p10, %p3;
selp.b32 %r10, %r125, 1, %p11;
and.b32 %r127, %r5, 2;
setp.eq.s32 %p12, %r127, 0;
@%p12 bra \$L__BB0_53;
bra.uni \$L__BB0_1;
\$L__BB0_53:
cvt.rmi.f32.f32 %f108, %f1;
cvt.rzi.s32.f32 %r68, %f108;
setp.lt.u32 %p68, %r68, %r6;
mov.u32 %r242, %r68;
@%p68 bra \$L__BB0_58;
setp.eq.s32 %p69, %r8, 3;
mov.u32 %r242, -1;
@%p69 bra \$L__BB0_58;
setp.eq.s32 %p70, %r8, 1;
@%p70 bra \$L__BB0_57;
bra.uni \$L__BB0_56;
\$L__BB0_57:
setp.lt.s32 %p73, %r68, 0;
add.s32 %r185, %r6, -1;
selp.b32 %r242, 0, %r185, %p73;
bra.uni \$L__BB0_58;
\$L__BB0_1:
setp.lt.s32 %p13, %r117, 2;
add.f32 %f4, %f1, 0fBF000000;
cvt.rmi.f32.f32 %f5, %f4;
mov.f32 %f128, 0f00000000;
mov.f32 %f119, %f128;
@%p13 bra \$L__BB0_3;
add.f32 %f63, %f2, 0fBF000000;
cvt.rmi.f32.f32 %f119, %f63;
\$L__BB0_3:
setp.lt.s32 %p14, %r117, 3;
mov.f32 %f120, %f128;
@%p14 bra \$L__BB0_5;
add.f32 %f65, %f3, 0fBF000000;
cvt.rmi.f32.f32 %f120, %f65;
\$L__BB0_5:
sub.f32 %f67, %f4, %f5;
fma.rn.f32 %f68, %f67, 0f43800000, 0f3F000000;
cvt.rmi.f32.f32 %f69, %f68;
mul.f32 %f10, %f69, 0f3B800000;
mov.f32 %f121, %f128;
@%p13 bra \$L__BB0_7;
add.f32 %f70, %f2, 0fBF000000;
sub.f32 %f71, %f70, %f119;
fma.rn.f32 %f72, %f71, 0f43800000, 0f3F000000;
cvt.rmi.f32.f32 %f73, %f72;
mul.f32 %f121, %f73, 0f3B800000;
\$L__BB0_7:
mov.f32 %f122, %f128;
@%p14 bra \$L__BB0_9;
add.f32 %f75, %f3, 0fBF000000;
sub.f32 %f76, %f75, %f120;
fma.rn.f32 %f77, %f76, 0f43800000, 0f3F000000;
cvt.rmi.f32.f32 %f78, %f77;
mul.f32 %f122, %f78, 0f3B800000;
\$L__BB0_9:
setp.eq.s32 %p17, %r117, 31;
mov.f32 %f129, %f128;
mov.f32 %f130, %f128;
mov.f32 %f131, %f128;
@%p17 bra \$L__BB0_52;
mov.f32 %f87, 0f3F800000;
sub.f32 %f15, %f87, %f10;
sub.f32 %f16, %f87, %f121;
sub.f32 %f17, %f87, %f122;
add.s32 %r11, %r6, -1;
setp.eq.s32 %p18, %r8, 2;
selp.u32 %r129, 1, 0, %p18;
shl.b32 %r12, %r6, %r129;
shr.u32 %r13, %r1, 20;
bfe.u32 %r14, %r1, 8, 4;
bfe.u32 %r15, %r1, 16, 4;
and.b32 %r16, %r1, 255;
setp.eq.s32 %p19, %r16, 8;
and.b32 %r17, %r5, 4;
and.b32 %r18, %r5, 8;
selp.f32 %f18, 0f42FE0000, 0f46FFFE00, %p19;
selp.f32 %f19, 0f437F0000, 0f477FFF00, %p19;
add.s32 %r19, %r7, -1;
setp.eq.s32 %p20, %r9, 2;
selp.u32 %r130, 1, 0, %p20;
shl.b32 %r20, %r7, %r130;
setp.eq.s32 %p21, %r10, 2;
selp.u32 %r131, 1, 0, %p21;
shl.b32 %r21, %r2, %r131;
mov.u32 %r132, 1;
shl.b32 %r22, %r132, %r117;
cvt.rzi.s32.f32 %r23, %f120;
cvt.rzi.s32.f32 %r24, %f119;
cvt.rzi.s32.f32 %r25, %f5;
mov.u32 %r232, 0;
setp.eq.s32 %p26, %r8, 3;
setp.eq.s32 %p33, %r9, 3;
mov.f32 %f131, %f128;
mov.f32 %f130, %f128;
mov.f32 %f129, %f128;
\$L__BB0_11:
.pragma "nounroll";
and.b32 %r27, %r232, 1;
setp.eq.s32 %p22, %r27, 0;
selp.f32 %f88, %f15, %f10, %p22;
and.b32 %r133, %r232, 2;
setp.eq.s32 %p23, %r133, 0;
selp.f32 %f89, %f16, %f121, %p23;
mul.f32 %f90, %f88, %f89;
and.b32 %r134, %r232, 4;
setp.eq.s32 %p24, %r134, 0;
selp.f32 %f91, %f17, %f122, %p24;
mul.f32 %f24, %f91, %f90;
setp.eq.f32 %p25, %f24, 0f00000000;
@%p25 bra \$L__BB0_51;
add.s32 %r28, %r27, %r25;
setp.lt.u32 %p27, %r28, %r6;
or.pred %p28, %p27, %p26;
selp.b32 %r233, %r28, -1, %p27;
@%p28 bra \$L__BB0_16;
setp.eq.s32 %p29, %r8, 1;
@%p29 bra \$L__BB0_15;
bra.uni \$L__BB0_14;
\$L__BB0_15:
setp.lt.s32 %p31, %r28, 0;
selp.b32 %r233, 0, %r11, %p31;
bra.uni \$L__BB0_16;
\$L__BB0_14:
rem.s32 %r135, %r28, %r12;
shr.s32 %r136, %r135, 31;
and.b32 %r137, %r136, %r12;
add.s32 %r138, %r137, %r135;
setp.lt.s32 %p30, %r138, %r6;
not.b32 %r139, %r138;
add.s32 %r140, %r12, %r139;
selp.b32 %r233, %r138, %r140, %p30;
\$L__BB0_16:
mov.u32 %r234, 0;
@%p13 bra \$L__BB0_21;
bfe.u32 %r142, %r232, 1, 1;
add.s32 %r33, %r142, %r24;
setp.lt.u32 %p34, %r33, %r7;
or.pred %p35, %p34, %p33;
selp.b32 %r234, %r33, -1, %p34;
@%p35 bra \$L__BB0_21;
setp.eq.s32 %p36, %r9, 1;
@%p36 bra \$L__BB0_20;
bra.uni \$L__BB0_19;
\$L__BB0_20:
setp.lt.s32 %p38, %r33, 0;
selp.b32 %r234, 0, %r19, %p38;
bra.uni \$L__BB0_21;
\$L__BB0_19:
rem.s32 %r143, %r33, %r20;
shr.s32 %r144, %r143, 31;
and.b32 %r145, %r144, %r20;
add.s32 %r146, %r145, %r143;
setp.lt.s32 %p37, %r146, %r7;
not.b32 %r147, %r146;
add.s32 %r148, %r20, %r147;
selp.b32 %r234, %r146, %r148, %p37;
\$L__BB0_21:
mov.u32 %r235, %r244;
@%p14 bra \$L__BB0_26;
setp.eq.s32 %p40, %r10, 3;
shr.u32 %r149, %r232, 2;
add.s32 %r38, %r149, %r23;
setp.lt.u32 %p41, %r38, %r2;
or.pred %p42, %p41, %p40;
selp.b32 %r235, %r38, -1, %p41;
@%p42 bra \$L__BB0_26;
setp.eq.s32 %p43, %r10, 1;
@%p43 bra \$L__BB0_25;
bra.uni \$L__BB0_24;
\$L__BB0_25:
add.s32 %r230, %r2, -1;
setp.lt.s32 %p45, %r38, 0;
selp.b32 %r235, 0, %r230, %p45;
bra.uni \$L__BB0_26;
\$L__BB0_24:
rem.s32 %r150, %r38, %r21;
shr.s32 %r151, %r150, 31;
and.b32 %r152, %r151, %r21;
add.s32 %r153, %r152, %r150;
setp.lt.s32 %p44, %r153, %r2;
not.b32 %r154, %r153;
add.s32 %r155, %r21, %r154;
selp.b32 %r235, %r153, %r155, %p44;
\$L__BB0_26:
or.b32 %r156, %r234, %r233;
or.b32 %r157, %r156, %r235;
setp.lt.s32 %p46, %r157, 0;
@%p46 bra \$L__BB0_50;
cvt.u64.u32 %rd26, %r235;
mul.lo.s64 %rd27, %rd26, %rd3;
cvt.u64.u32 %rd28, %r234;
mul.lo.s64 %rd29, %rd28, %rd2;
mul.lo.s32 %r162, %r233, %r13;
cvt.u64.u32 %rd30, %r162;
add.s64 %rd31, %rd1, %rd30;
add.s64 %rd32, %rd31, %rd29;
add.s64 %rd44, %rd32, %rd27;
mov.u32 %r236, 0;
mov.u64 %rd45, %rd44;
mov.u64 %rd46, %rd44;
mov.u32 %r241, %r236;
mov.u32 %r238, %r236;
mov.u32 %r239, %r236;
bra.uni \$L__BB0_28;
\$L__BB0_50:
ld.global.f32 %f104, [%rd25+48];
fma.rn.f32 %f128, %f24, %f104, %f128;
ld.global.f32 %f105, [%rd25+52];
fma.rn.f32 %f129, %f24, %f105, %f129;
ld.global.f32 %f106, [%rd25+56];
fma.rn.f32 %f130, %f24, %f106, %f130;
ld.global.f32 %f107, [%rd25+60];
fma.rn.f32 %f131, %f24, %f107, %f131;
bra.uni \$L__BB0_51;
\$L__BB0_39:
cvt.rn.f32.s32 %f94, %r51;
div.rn.f32 %f95, %f94, %f18;
setp.lt.f32 %p61, %f95, 0fBF800000;
selp.f32 %f96, 0fBF800000, %f95, %p61;
mov.b32 %r241, %f96;
bra.uni \$L__BB0_48;
\$L__BB0_28:
.pragma "nounroll";
mov.u32 %r46, %r239;
mov.u32 %r239, %r238;
mov.u32 %r238, %r241;
mov.u32 %r241, 0;
setp.le.u32 %p47, %r14, %r236;
@%p47 bra \$L__BB0_48;
@%p19 bra \$L__BB0_33;
bra.uni \$L__BB0_30;
\$L__BB0_33:
ld.global.u8 %r50, [%rd44];
bra.uni \$L__BB0_34;
\$L__BB0_30:
setp.eq.s32 %p49, %r16, 16;
@%p49 bra \$L__BB0_32;
bra.uni \$L__BB0_31;
\$L__BB0_32:
ld.global.u16 %r50, [%rd46];
\$L__BB0_34:
setp.eq.s32 %p50, %r15, 2;
@%p50 bra \$L__BB0_42;
bra.uni \$L__BB0_35;
\$L__BB0_42:
shl.b32 %r167, %r50, 16;
and.b32 %r57, %r167, -2147483648;
bfe.u32 %r58, %r50, 10, 5;
and.b32 %r59, %r50, 1023;
setp.eq.s32 %p63, %r58, 31;
@%p63 bra \$L__BB0_46;
bra.uni \$L__BB0_43;
\$L__BB0_46:
shl.b32 %r173, %r50, 13;
or.b32 %r174, %r173, %r57;
or.b32 %r175, %r174, 2139095040;
mov.b32 %f127, %r175;
bra.uni \$L__BB0_47;
\$L__BB0_35:
setp.eq.s32 %p51, %r17, 0;
cvt.s32.s8 %r164, %r50;
cvt.s32.s16 %r165, %r50;
selp.b32 %r51, %r164, %r165, %p19;
@%p51 bra \$L__BB0_41;
bra.uni \$L__BB0_36;
\$L__BB0_41:
setp.eq.s32 %p62, %r15, 0;
selp.b32 %r241, %r51, %r50, %p62;
bra.uni \$L__BB0_48;
\$L__BB0_31:
ld.global.u32 %r241, [%rd45];
bra.uni \$L__BB0_48;
\$L__BB0_43:
bfe.u32 %r227, %r50, 10, 5;
setp.eq.s32 %p64, %r227, 0;
@%p64 bra \$L__BB0_45;
bfe.u32 %r228, %r50, 10, 5;
shl.b32 %r168, %r228, 23;
add.s32 %r169, %r168, 939524096;
shl.b32 %r170, %r59, 13;
or.b32 %r171, %r170, %r57;
or.b32 %r172, %r171, %r169;
mov.b32 %f127, %r172;
bra.uni \$L__BB0_47;
\$L__BB0_36:
setp.ne.s32 %p53, %r15, 0;
setp.lt.u32 %p54, %r236, 3;
setp.ne.s32 %p55, %r18, 0;
and.pred %p56, %p55, %p54;
and.pred %p58, %p19, %p56;
and.pred %p59, %p53, %p58;
@%p59 bra \$L__BB0_40;
bra.uni \$L__BB0_37;
\$L__BB0_40:
add.s32 %r166, %r50, 152;
mul.wide.u32 %rd33, %r166, 4;
add.s64 %rd34, %rd25, %rd33;
ld.global.u32 %r241, [%rd34];
bra.uni \$L__BB0_48;
\$L__BB0_37:
setp.eq.s32 %p60, %r15, 0;
@%p60 bra \$L__BB0_39;
cvt.rn.f32.u32 %f92, %r50;
div.rn.f32 %f93, %f92, %f19;
mov.b32 %r241, %f93;
bra.uni \$L__BB0_48;
\$L__BB0_45:
and.b32 %r231, %r50, 32768;
cvt.rn.f32.u32 %f97, %r59;
mul.f32 %f98, %f97, 0f33800000;
mul.f32 %f99, %f97, 0fB3800000;
setp.eq.s32 %p65, %r231, 0;
selp.f32 %f127, %f98, %f99, %p65;
\$L__BB0_47:
mov.b32 %r241, %f127;
\$L__BB0_48:
add.s64 %rd46, %rd46, 2;
add.s64 %rd45, %rd45, 4;
add.s64 %rd44, %rd44, 1;
add.s32 %r236, %r236, 1;
setp.ne.s32 %p66, %r236, 4;
@%p66 bra \$L__BB0_28;
mov.b32 %f100, %r46;
fma.rn.f32 %f128, %f24, %f100, %f128;
mov.b32 %f101, %r239;
fma.rn.f32 %f129, %f24, %f101, %f129;
mov.b32 %f102, %r238;
fma.rn.f32 %f130, %f24, %f102, %f130;
mov.b32 %f103, %r241;
fma.rn.f32 %f131, %f24, %f103, %f131;
\$L__BB0_51:
add.s32 %r232, %r232, 1;
setp.lt.s32 %p67, %r232, %r22;
@%p67 bra \$L__BB0_11;
\$L__BB0_52:
mov.b32 %r250, %f131;
mov.b32 %r253, %f130;
mov.b32 %r252, %f129;
mov.b32 %r251, %f128;
bra.uni \$L__BB0_94;
\$L__BB0_56:
setp.eq.s32 %p71, %r8, 2;
selp.u32 %r177, 1, 0, %p71;
shl.b32 %r178, %r6, %r177;
rem.s32 %r179, %r68, %r178;
shr.s32 %r180, %r179, 31;
and.b32 %r181, %r180, %r178;
add.s32 %r182, %r181, %r179;
setp.lt.s32 %p72, %r182, %r6;
not.b32 %r183, %r182;
add.s32 %r184, %r178, %r183;
selp.b32 %r242, %r182, %r184, %p72;
\$L__BB0_58:
setp.lt.s32 %p74, %r117, 2;
mov.u32 %r243, 0;
@%p74 bra \$L__BB0_64;
cvt.rmi.f32.f32 %f109, %f2;
cvt.rzi.s32.f32 %r72, %f109;
setp.lt.u32 %p75, %r72, %r7;
mov.u32 %r243, %r72;
@%p75 bra \$L__BB0_64;
setp.eq.s32 %p76, %r9, 3;
mov.u32 %r243, -1;
@%p76 bra \$L__BB0_64;
setp.eq.s32 %p77, %r9, 1;
@%p77 bra \$L__BB0_63;
bra.uni \$L__BB0_62;
\$L__BB0_63:
setp.lt.s32 %p80, %r72, 0;
add.s32 %r196, %r7, -1;
selp.b32 %r243, 0, %r196, %p80;
bra.uni \$L__BB0_64;
\$L__BB0_62:
setp.eq.s32 %p78, %r9, 2;
selp.u32 %r188, 1, 0, %p78;
shl.b32 %r189, %r7, %r188;
rem.s32 %r190, %r72, %r189;
shr.s32 %r191, %r190, 31;
and.b32 %r192, %r191, %r189;
add.s32 %r193, %r192, %r190;
setp.lt.s32 %p79, %r193, %r7;
not.b32 %r194, %r193;
add.s32 %r195, %r189, %r194;
selp.b32 %r243, %r193, %r195, %p79;
\$L__BB0_64:
setp.lt.s32 %p81, %r117, 3;
@%p81 bra \$L__BB0_70;
cvt.rmi.f32.f32 %f110, %f3;
cvt.rzi.s32.f32 %r76, %f110;
setp.lt.u32 %p82, %r76, %r2;
mov.u32 %r244, %r76;
@%p82 bra \$L__BB0_70;
setp.eq.s32 %p83, %r10, 3;
mov.u32 %r244, -1;
@%p83 bra \$L__BB0_70;
setp.eq.s32 %p84, %r10, 1;
@%p84 bra \$L__BB0_69;
bra.uni \$L__BB0_68;
\$L__BB0_69:
setp.lt.s32 %p87, %r76, 0;
selp.b32 %r244, 0, %r3, %p87;
bra.uni \$L__BB0_70;
\$L__BB0_68:
setp.eq.s32 %p85, %r10, 2;
selp.u32 %r198, 1, 0, %p85;
shl.b32 %r199, %r2, %r198;
rem.s32 %r200, %r76, %r199;
shr.s32 %r201, %r200, 31;
and.b32 %r202, %r201, %r199;
add.s32 %r203, %r202, %r200;
setp.lt.s32 %p86, %r203, %r2;
not.b32 %r204, %r203;
add.s32 %r205, %r199, %r204;
selp.b32 %r244, %r203, %r205, %p86;
\$L__BB0_70:
or.b32 %r206, %r243, %r242;
or.b32 %r207, %r206, %r244;
cvt.u64.u32 %rd35, %r244;
mul.lo.s64 %rd36, %rd35, %rd3;
cvt.u64.u32 %rd37, %r243;
mul.lo.s64 %rd38, %rd37, %rd2;
shr.u32 %r208, %r1, 20;
mul.lo.s32 %r209, %r242, %r208;
cvt.u64.u32 %rd39, %r209;
add.s64 %rd40, %rd1, %rd39;
add.s64 %rd41, %rd40, %rd38;
add.s64 %rd47, %rd41, %rd36;
setp.lt.s32 %p88, %r207, 0;
@%p88 bra \$L__BB0_93;
and.b32 %r80, %r1, 255;
bfe.u32 %r81, %r1, 8, 4;
bfe.u32 %r82, %r1, 16, 4;
setp.eq.s32 %p89, %r80, 8;
and.b32 %r83, %r5, 4;
and.b32 %r84, %r5, 8;
selp.f32 %f45, 0f42FE0000, 0f46FFFE00, %p89;
selp.f32 %f46, 0f437F0000, 0f477FFF00, %p89;
mov.u32 %r213, 0;
setp.eq.s32 %p93, %r82, 2;
setp.eq.s32 %p94, %r83, 0;
setp.eq.s32 %p105, %r82, 0;
mov.u64 %rd48, %rd47;
mov.u64 %rd49, %rd47;
mov.u32 %r245, %r213;
mov.u32 %r250, %r213;
mov.u32 %r253, %r213;
mov.u32 %r252, %r213;
bra.uni \$L__BB0_72;
\$L__BB0_93:
ld.global.u32 %r250, [%rd25+60];
ld.global.u32 %r253, [%rd25+56];
ld.global.u32 %r252, [%rd25+52];
ld.global.u32 %r251, [%rd25+48];
bra.uni \$L__BB0_94;
\$L__BB0_83:
cvt.rn.f32.s32 %f113, %r93;
div.rn.f32 %f114, %f113, %f45;
setp.lt.f32 %p104, %f114, 0fBF800000;
selp.f32 %f115, 0fBF800000, %f114, %p104;
mov.b32 %r250, %f115;
bra.uni \$L__BB0_92;
\$L__BB0_72:
.pragma "nounroll";
mov.u32 %r251, %r252;
mov.u32 %r252, %r253;
mov.u32 %r253, %r250;
setp.le.u32 %p90, %r81, %r245;
mov.u32 %r250, %r213;
@%p90 bra \$L__BB0_92;
@%p89 bra \$L__BB0_77;
bra.uni \$L__BB0_74;
\$L__BB0_77:
ld.global.u8 %r92, [%rd47];
bra.uni \$L__BB0_78;
\$L__BB0_74:
setp.eq.s32 %p92, %r80, 16;
@%p92 bra \$L__BB0_76;
bra.uni \$L__BB0_75;
\$L__BB0_76:
ld.global.u16 %r92, [%rd49];
\$L__BB0_78:
@%p93 bra \$L__BB0_86;
bra.uni \$L__BB0_79;
\$L__BB0_86:
and.b32 %r98, %r92, 32768;
shl.b32 %r218, %r92, 16;
and.b32 %r99, %r218, -2147483648;
bfe.u32 %r100, %r92, 10, 5;
and.b32 %r101, %r92, 1023;
setp.eq.s32 %p106, %r100, 31;
@%p106 bra \$L__BB0_90;
bra.uni \$L__BB0_87;
\$L__BB0_90:
shl.b32 %r224, %r92, 13;
or.b32 %r225, %r224, %r99;
or.b32 %r226, %r225, 2139095040;
mov.b32 %f136, %r226;
bra.uni \$L__BB0_91;
\$L__BB0_79:
cvt.s32.s8 %r215, %r92;
cvt.s32.s16 %r216, %r92;
selp.b32 %r93, %r215, %r216, %p89;
@%p94 bra \$L__BB0_85;
bra.uni \$L__BB0_80;
\$L__BB0_85:
selp.b32 %r250, %r93, %r92, %p105;
bra.uni \$L__BB0_92;
\$L__BB0_75:
ld.global.u32 %r250, [%rd48];
bra.uni \$L__BB0_92;
\$L__BB0_87:
setp.eq.s32 %p107, %r100, 0;
@%p107 bra \$L__BB0_89;
shl.b32 %r219, %r100, 23;
add.s32 %r220, %r219, 939524096;
shl.b32 %r221, %r101, 13;
or.b32 %r222, %r221, %r99;
or.b32 %r223, %r222, %r220;
mov.b32 %f136, %r223;
bra.uni \$L__BB0_91;
\$L__BB0_80:
setp.ne.s32 %p96, %r82, 0;
setp.lt.u32 %p97, %r245, 3;
setp.ne.s32 %p98, %r84, 0;
and.pred %p99, %p98, %p97;
and.pred %p101, %p89, %p99;
and.pred %p102, %p96, %p101;
@%p102 bra \$L__BB0_84;
bra.uni \$L__BB0_81;
\$L__BB0_84:
add.s32 %r217, %r92, 152;
mul.wide.u32 %rd42, %r217, 4;
add.s64 %rd43, %rd25, %rd42;
ld.global.u32 %r250, [%rd43];
bra.uni \$L__BB0_92;
\$L__BB0_81:
@%p105 bra \$L__BB0_83;
cvt.rn.f32.u32 %f111, %r92;
div.rn.f32 %f112, %f111, %f46;
mov.b32 %r250, %f112;
bra.uni \$L__BB0_92;
\$L__BB0_89:
cvt.rn.f32.u32 %f116, %r101;
mul.f32 %f117, %f116, 0f33800000;
mul.f32 %f118, %f116, 0fB3800000;
setp.eq.s32 %p108, %r98, 0;
selp.f32 %f136, %f117, %f118, %p108;
\$L__BB0_91:
mov.b32 %r250, %f136;
\$L__BB0_92:
add.s64 %rd49, %rd49, 2;
add.s64 %rd48, %rd48, 4;
add.s64 %rd47, %rd47, 1;
add.s32 %r245, %r245, 1;
setp.ne.s32 %p109, %r245, 4;
@%p109 bra \$L__BB0_72;
\$L__BB0_94:
st.param.b32 [func_retval0+0], %r251;
st.param.b32 [func_retval0+4], %r252;
st.param.b32 [func_retval0+8], %r253;
st.param.b32 [func_retval0+12], %r250;
ret;
}
.visible .func (.param .align 16 .b8 func_retval0[16]) fa_lod(
.param .b64 fa_lod_param_0,
.param .b32 fa_lod_param_1,
.param .b32 fa_lod_param_2,
.param .b32 fa_lod_param_3,
.param .b32 fa_lod_param_4,
.param .b32 fa_lod_param_5,
.param .b32 fa_lod_param_6
)
{
.reg .pred %p<124>;
.reg .f32 %f<189>;
.reg .b32 %r<332>;
.reg .b64 %rd<50>;
ld.param.u64 %rd19, [fa_lod_param_0];
ld.param.u32 %r164, [fa_lod_param_1];
ld.param.u32 %r165, [fa_lod_param_2];
ld.param.f32 %f66, [fa_lod_param_6];
ld.global.u64 %rd46, [%rd19];
ld.global.u32 %r42, [%rd19+8];
ld.global.u32 %r41, [%rd19+12];
ld.global.u32 %r40, [%rd19+16];
ld.global.u32 %r300, [%rd19+20];
ld.global.u32 %r299, [%rd19+24];
ld.global.u32 %r6, [%rd19+28];
ld.global.u32 %r7, [%rd19+32];
ld.global.u32 %r8, [%rd19+64];
setp.eq.s32 %p1, %r8, 0;
mov.f32 %f166, 0f00000000;
mov.u32 %r298, 0;
mov.f32 %f165, %f166;
@%p1 bra \$L__BB1_5;
ld.global.f32 %f68, [%rd19+72];
add.f32 %f69, %f68, %f66;
ld.global.f32 %f70, [%rd19+76];
setp.gt.f32 %p2, %f69, %f70;
selp.f32 %f71, %f69, %f70, %p2;
ld.global.f32 %f72, [%rd19+80];
setp.gt.f32 %p3, %f71, %f72;
selp.f32 %f73, %f72, %f71, %p3;
max.f32 %f74, %f73, 0f00000000;
add.s32 %r167, %r8, -1;
cvt.rn.f32.s32 %f75, %r167;
setp.gt.f32 %p4, %f74, %f75;
selp.f32 %f1, %f75, %f74, %p4;
ld.global.u32 %r168, [%rd19+68];
setp.eq.s32 %p5, %r168, 0;
@%p5 bra \$L__BB1_3;
fma.rn.f32 %f76, %f1, 0f43800000, 0f3F000000;
cvt.rmi.f32.f32 %f77, %f76;
mul.f32 %f78, %f77, 0f3B800000;
cvt.rzi.s32.f32 %r298, %f78;
cvt.rn.f32.s32 %f79, %r298;
sub.f32 %f165, %f78, %f79;
bra.uni \$L__BB1_4;
\$L__BB1_3:
add.f32 %f81, %f1, 0f3F000000;
cvt.rmi.f32.f32 %f82, %f81;
cvt.rzi.s32.f32 %r298, %f82;
mov.f32 %f165, 0f00000000;
\$L__BB1_4:
shl.b32 %r169, %r298, 3;
mul.wide.s32 %rd20, %r169, 4;
add.s64 %rd21, %rd19, %rd20;
ld.global.u64 %rd46, [%rd21+96];
ld.global.u32 %r42, [%rd21+104];
ld.global.u32 %r41, [%rd21+108];
ld.global.u32 %r40, [%rd21+112];
ld.global.u32 %r300, [%rd21+116];
ld.global.u32 %r299, [%rd21+120];
\$L__BB1_5:
mov.f32 %f87, 0f3F800000;
sub.f32 %f170, %f87, %f165;
and.b32 %r23, %r7, 1;
ld.global.u32 %r171, [%rd19+36];
and.b32 %r172, %r171, 1;
setp.eq.b32 %p6, %r172, 1;
setp.eq.b32 %p7, %r23, 1;
or.pred %p8, %p6, %p7;
selp.b32 %r24, %r171, 1, %p8;
ld.global.u32 %r173, [%rd19+40];
and.b32 %r174, %r173, 1;
setp.eq.b32 %p9, %r174, 1;
or.pred %p10, %p9, %p7;
selp.b32 %r25, %r173, 1, %p10;
ld.global.u32 %r175, [%rd19+44];
and.b32 %r176, %r175, 1;
setp.eq.b32 %p11, %r176, 1;
or.pred %p12, %p11, %p7;
selp.b32 %r26, %r175, 1, %p12;
and.b32 %r27, %r7, 2;
shr.u32 %r28, %r6, 20;
setp.eq.s32 %p13, %r24, 2;
selp.u32 %r29, 1, 0, %p13;
bfe.u32 %r30, %r6, 8, 4;
bfe.u32 %r31, %r6, 16, 4;
and.b32 %r32, %r6, 255;
setp.eq.s32 %p14, %r32, 8;
and.b32 %r33, %r7, 4;
and.b32 %r34, %r7, 8;
selp.f32 %f6, 0f42FE0000, 0f46FFFE00, %p14;
selp.f32 %f7, 0f437F0000, 0f477FFF00, %p14;
setp.eq.s32 %p15, %r25, 2;
selp.u32 %r36, 1, 0, %p15;
setp.eq.s32 %p16, %r26, 2;
selp.u32 %r37, 1, 0, %p16;
setp.lt.s32 %p18, %r165, 0;
setp.eq.s32 %p19, %r23, 0;
mov.f32 %f167, %f166;
mov.f32 %f168, %f166;
mov.f32 %f169, %f166;
bra.uni \$L__BB1_6;
\$L__BB1_99:
shl.b32 %r267, %r298, 3;
add.s32 %r268, %r267, 8;
mul.wide.s32 %rd43, %r268, 4;
add.s64 %rd44, %rd19, %rd43;
ld.global.u64 %rd46, [%rd44+96];
ld.global.u32 %r42, [%rd44+104];
ld.global.u32 %r41, [%rd44+108];
ld.global.u32 %r40, [%rd44+112];
ld.global.u32 %r300, [%rd44+116];
ld.global.u32 %r299, [%rd44+120];
mov.u32 %r298, -1;
mov.f32 %f170, %f165;
\$L__BB1_6:
.pragma "nounroll";
ld.param.f32 %f159, [fa_lod_param_5];
ld.param.f32 %f158, [fa_lod_param_4];
ld.param.f32 %f157, [fa_lod_param_3];
ld.param.u32 %r277, [fa_lod_param_2];
add.s32 %r44, %r40, -1;
setp.gt.s32 %p17, %r40, %r277;
selp.b32 %r177, %r277, %r44, %p17;
selp.b32 %r317, 0, %r177, %p18;
cvt.rn.f32.s32 %f88, %r42;
mul.f32 %f89, %f88, %f157;
selp.f32 %f13, %f157, %f89, %p19;
cvt.rn.f32.s32 %f90, %r41;
mul.f32 %f91, %f90, %f158;
selp.f32 %f92, %f158, %f91, %p19;
setp.gt.s32 %p20, %r164, 1;
selp.f32 %f14, %f92, 0f00000000, %p20;
cvt.rn.f32.s32 %f93, %r40;
mul.f32 %f94, %f93, %f159;
selp.f32 %f95, %f159, %f94, %p19;
setp.gt.s32 %p21, %r164, 2;
selp.f32 %f15, %f95, 0f00000000, %p21;
setp.eq.s32 %p22, %r27, 0;
@%p22 bra \$L__BB1_59;
bra.uni \$L__BB1_7;
\$L__BB1_59:
setp.eq.s32 %p74, %r24, 3;
cvt.rmi.f32.f32 %f142, %f13;
cvt.rzi.s32.f32 %r96, %f142;
setp.lt.u32 %p75, %r96, %r42;
or.pred %p76, %p75, %p74;
selp.b32 %r315, %r96, -1, %p75;
@%p76 bra \$L__BB1_63;
setp.eq.s32 %p77, %r24, 1;
@%p77 bra \$L__BB1_62;
bra.uni \$L__BB1_61;
\$L__BB1_62:
setp.lt.s32 %p79, %r96, 0;
add.s32 %r229, %r42, -1;
selp.b32 %r315, 0, %r229, %p79;
bra.uni \$L__BB1_63;
\$L__BB1_7:
setp.lt.s32 %p23, %r164, 2;
add.f32 %f16, %f13, 0fBF000000;
cvt.rmi.f32.f32 %f17, %f16;
mov.f32 %f180, 0f00000000;
mov.f32 %f171, %f180;
@%p23 bra \$L__BB1_9;
add.f32 %f97, %f14, 0fBF000000;
cvt.rmi.f32.f32 %f171, %f97;
\$L__BB1_9:
setp.lt.s32 %p24, %r164, 3;
mov.f32 %f172, %f180;
@%p24 bra \$L__BB1_11;
add.f32 %f99, %f15, 0fBF000000;
cvt.rmi.f32.f32 %f172, %f99;
\$L__BB1_11:
setp.lt.s32 %p117, %r164, 2;
sub.f32 %f101, %f16, %f17;
fma.rn.f32 %f102, %f101, 0f43800000, 0f3F000000;
cvt.rmi.f32.f32 %f103, %f102;
mul.f32 %f22, %f103, 0f3B800000;
mov.f32 %f173, %f180;
@%p117 bra \$L__BB1_13;
add.f32 %f104, %f14, 0fBF000000;
sub.f32 %f105, %f104, %f171;
fma.rn.f32 %f106, %f105, 0f43800000, 0f3F000000;
cvt.rmi.f32.f32 %f107, %f106;
mul.f32 %f173, %f107, 0f3B800000;
\$L__BB1_13:
setp.lt.s32 %p118, %r164, 3;
mov.f32 %f174, %f180;
@%p118 bra \$L__BB1_15;
add.f32 %f109, %f15, 0fBF000000;
sub.f32 %f110, %f109, %f172;
fma.rn.f32 %f111, %f110, 0f43800000, 0f3F000000;
cvt.rmi.f32.f32 %f112, %f111;
mul.f32 %f174, %f112, 0f3B800000;
\$L__BB1_15:
setp.eq.s32 %p27, %r164, 31;
mov.f32 %f181, %f180;
mov.f32 %f182, %f180;
mov.f32 %f183, %f180;
@%p27 bra \$L__BB1_58;
mov.f32 %f160, 0f3F800000;
sub.f32 %f27, %f160, %f22;
cvt.u64.u32 %rd5, %r299;
cvt.u64.u32 %rd6, %r300;
cvt.rzi.s32.f32 %r51, %f172;
cvt.rzi.s32.f32 %r52, %f171;
cvt.rzi.s32.f32 %r53, %f17;
mov.u32 %r305, 0;
mov.f32 %f183, %f180;
mov.f32 %f182, %f180;
mov.f32 %f181, %f180;
\$L__BB1_17:
.pragma "nounroll";
sub.f32 %f163, %f160, %f174;
mov.f32 %f162, 0f3F800000;
sub.f32 %f161, %f160, %f173;
and.b32 %r55, %r305, 1;
setp.eq.s32 %p28, %r55, 0;
selp.f32 %f122, %f27, %f22, %p28;
and.b32 %r179, %r305, 2;
setp.eq.s32 %p29, %r179, 0;
selp.f32 %f123, %f161, %f173, %p29;
mul.f32 %f124, %f122, %f123;
and.b32 %r180, %r305, 4;
setp.eq.s32 %p30, %r180, 0;
selp.f32 %f125, %f163, %f174, %p30;
mul.f32 %f34, %f125, %f124;
setp.eq.f32 %p31, %f34, 0f00000000;
@%p31 bra \$L__BB1_57;
setp.eq.s32 %p32, %r24, 3;
add.s32 %r56, %r55, %r53;
setp.lt.u32 %p33, %r56, %r42;
or.pred %p34, %p33, %p32;
selp.b32 %r306, %r56, -1, %p33;
@%p34 bra \$L__BB1_22;
setp.eq.s32 %p35, %r24, 1;
@%p35 bra \$L__BB1_21;
bra.uni \$L__BB1_20;
\$L__BB1_21:
add.s32 %r281, %r42, -1;
setp.lt.s32 %p37, %r56, 0;
selp.b32 %r306, 0, %r281, %p37;
bra.uni \$L__BB1_22;
\$L__BB1_20:
setp.eq.s32 %p119, %r24, 2;
selp.u32 %r280, 1, 0, %p119;
shl.b32 %r279, %r42, %r280;
rem.s32 %r181, %r56, %r279;
shr.s32 %r182, %r181, 31;
and.b32 %r183, %r182, %r279;
add.s32 %r184, %r183, %r181;
setp.lt.s32 %p36, %r184, %r42;
not.b32 %r185, %r184;
add.s32 %r186, %r279, %r185;
selp.b32 %r306, %r184, %r186, %p36;
\$L__BB1_22:
setp.lt.s32 %p120, %r164, 2;
mov.u32 %r307, 0;
@%p120 bra \$L__BB1_27;
setp.eq.s32 %p39, %r25, 3;
bfe.u32 %r188, %r305, 1, 1;
add.s32 %r61, %r188, %r52;
setp.lt.u32 %p40, %r61, %r41;
or.pred %p41, %p40, %p39;
selp.b32 %r307, %r61, -1, %p40;
@%p41 bra \$L__BB1_27;
setp.eq.s32 %p42, %r25, 1;
@%p42 bra \$L__BB1_26;
bra.uni \$L__BB1_25;
\$L__BB1_26:
add.s32 %r287, %r41, -1;
setp.lt.s32 %p44, %r61, 0;
selp.b32 %r307, 0, %r287, %p44;
bra.uni \$L__BB1_27;
\$L__BB1_25:
setp.eq.s32 %p123, %r25, 2;
selp.u32 %r286, 1, 0, %p123;
shl.b32 %r285, %r41, %r286;
rem.s32 %r189, %r61, %r285;
shr.s32 %r190, %r189, 31;
and.b32 %r191, %r190, %r285;
add.s32 %r192, %r191, %r189;
setp.lt.s32 %p43, %r192, %r41;
not.b32 %r193, %r192;
add.s32 %r194, %r285, %r193;
selp.b32 %r307, %r192, %r194, %p43;
\$L__BB1_27:
setp.lt.s32 %p121, %r164, 3;
mov.u32 %r308, %r317;
@%p121 bra \$L__BB1_32;
setp.eq.s32 %p46, %r26, 3;
shr.u32 %r195, %r305, 2;
add.s32 %r66, %r195, %r51;
setp.lt.u32 %p47, %r66, %r40;
or.pred %p48, %p47, %p46;
selp.b32 %r308, %r66, -1, %p47;
@%p48 bra \$L__BB1_32;
setp.eq.s32 %p49, %r26, 1;
@%p49 bra \$L__BB1_31;
bra.uni \$L__BB1_30;
\$L__BB1_31:
add.s32 %r284, %r40, -1;
setp.lt.s32 %p51, %r66, 0;
selp.b32 %r308, 0, %r284, %p51;
bra.uni \$L__BB1_32;
\$L__BB1_30:
setp.eq.s32 %p122, %r26, 2;
selp.u32 %r283, 1, 0, %p122;
shl.b32 %r282, %r40, %r283;
rem.s32 %r196, %r66, %r282;
shr.s32 %r197, %r196, 31;
and.b32 %r198, %r197, %r282;
add.s32 %r199, %r198, %r196;
setp.lt.s32 %p50, %r199, %r40;
not.b32 %r200, %r199;
add.s32 %r201, %r282, %r200;
selp.b32 %r308, %r199, %r201, %p50;
\$L__BB1_32:
or.b32 %r202, %r307, %r306;
or.b32 %r203, %r202, %r308;
setp.lt.s32 %p52, %r203, 0;
@%p52 bra \$L__BB1_56;
cvt.u64.u32 %rd22, %r308;
mul.lo.s64 %rd23, %rd22, %rd5;
cvt.u64.u32 %rd24, %r307;
mul.lo.s64 %rd25, %rd24, %rd6;
mul.lo.s32 %r208, %r306, %r28;
cvt.u64.u32 %rd26, %r208;
add.s64 %rd27, %rd46, %rd26;
add.s64 %rd28, %rd27, %rd25;
add.s64 %rd47, %rd28, %rd23;
mov.u32 %r309, 0;
mov.u64 %rd48, %rd47;
mov.u64 %rd49, %rd47;
mov.u32 %r314, %r309;
mov.u32 %r311, %r309;
mov.u32 %r312, %r309;
bra.uni \$L__BB1_34;
\$L__BB1_56:
ld.global.f32 %f138, [%rd19+48];
fma.rn.f32 %f180, %f34, %f138, %f180;
ld.global.f32 %f139, [%rd19+52];
fma.rn.f32 %f181, %f34, %f139, %f181;
ld.global.f32 %f140, [%rd19+56];
fma.rn.f32 %f182, %f34, %f140, %f182;
ld.global.f32 %f141, [%rd19+60];
fma.rn.f32 %f183, %f34, %f141, %f183;
bra.uni \$L__BB1_57;
\$L__BB1_45:
cvt.rn.f32.s32 %f128, %r79;
div.rn.f32 %f129, %f128, %f6;
setp.lt.f32 %p67, %f129, 0fBF800000;
selp.f32 %f130, 0fBF800000, %f129, %p67;
mov.b32 %r314, %f130;
bra.uni \$L__BB1_54;
\$L__BB1_34:
.pragma "nounroll";
mov.u32 %r74, %r312;
mov.u32 %r312, %r311;
mov.u32 %r311, %r314;
mov.u32 %r314, 0;
setp.le.u32 %p53, %r30, %r309;
@%p53 bra \$L__BB1_54;
@%p14 bra \$L__BB1_39;
bra.uni \$L__BB1_36;
\$L__BB1_39:
ld.global.u8 %r78, [%rd47];
bra.uni \$L__BB1_40;
\$L__BB1_36:
setp.eq.s32 %p55, %r32, 16;
@%p55 bra \$L__BB1_38;
bra.uni \$L__BB1_37;
\$L__BB1_38:
ld.global.u16 %r78, [%rd49];
\$L__BB1_40:
setp.eq.s32 %p56, %r31, 2;
@%p56 bra \$L__BB1_48;
bra.uni \$L__BB1_41;
\$L__BB1_48:
bfe.u32 %r86, %r78, 10, 5;
setp.eq.s32 %p69, %r86, 31;
@%p69 bra \$L__BB1_52;
bra.uni \$L__BB1_49;
\$L__BB1_52:
shl.b32 %r291, %r78, 16;
and.b32 %r290, %r291, -2147483648;
shl.b32 %r219, %r78, 13;
or.b32 %r220, %r219, %r290;
or.b32 %r221, %r220, 2139095040;
mov.b32 %f179, %r221;
bra.uni \$L__BB1_53;
\$L__BB1_41:
setp.eq.s32 %p57, %r33, 0;
cvt.s32.s8 %r210, %r78;
cvt.s32.s16 %r211, %r78;
selp.b32 %r79, %r210, %r211, %p14;
@%p57 bra \$L__BB1_47;
bra.uni \$L__BB1_42;
\$L__BB1_47:
setp.eq.s32 %p68, %r31, 0;
selp.b32 %r314, %r79, %r78, %p68;
bra.uni \$L__BB1_54;
\$L__BB1_37:
ld.global.u32 %r314, [%rd48];
bra.uni \$L__BB1_54;
\$L__BB1_49:
bfe.u32 %r269, %r78, 10, 5;
setp.eq.s32 %p70, %r269, 0;
@%p70 bra \$L__BB1_51;
shl.b32 %r273, %r78, 16;
and.b32 %r272, %r273, -2147483648;
and.b32 %r271, %r78, 1023;
bfe.u32 %r270, %r78, 10, 5;
shl.b32 %r214, %r270, 23;
add.s32 %r215, %r214, 939524096;
shl.b32 %r216, %r271, 13;
or.b32 %r217, %r216, %r272;
or.b32 %r218, %r217, %r215;
mov.b32 %f179, %r218;
bra.uni \$L__BB1_53;
\$L__BB1_42:
setp.ne.s32 %p59, %r31, 0;
setp.lt.u32 %p60, %r309, 3;
setp.ne.s32 %p61, %r34, 0;
and.pred %p62, %p61, %p60;
and.pred %p64, %p14, %p62;
and.pred %p65, %p59, %p64;
@%p65 bra \$L__BB1_46;
bra.uni \$L__BB1_43;
\$L__BB1_46:
add.s32 %r212, %r78, 152;
mul.wide.u32 %rd29, %r212, 4;
add.s64 %rd30, %rd19, %rd29;
ld.global.u32 %r314, [%rd30];
bra.uni \$L__BB1_54;
\$L__BB1_43:
setp.eq.s32 %p66, %r31, 0;
@%p66 bra \$L__BB1_45;
cvt.rn.f32.u32 %f126, %r78;
div.rn.f32 %f127, %f126, %f7;
mov.b32 %r314, %f127;
bra.uni \$L__BB1_54;
\$L__BB1_51:
and.b32 %r289, %r78, 32768;
and.b32 %r288, %r78, 1023;
cvt.rn.f32.u32 %f131, %r288;
mul.f32 %f132, %f131, 0f33800000;
mul.f32 %f133, %f131, 0fB3800000;
setp.eq.s32 %p71, %r289, 0;
selp.f32 %f179, %f132, %f133, %p71;
\$L__BB1_53:
mov.b32 %r314, %f179;
\$L__BB1_54:
add.s64 %rd49, %rd49, 2;
add.s64 %rd48, %rd48, 4;
add.s64 %rd47, %rd47, 1;
add.s32 %r309, %r309, 1;
setp.ne.s32 %p72, %r309, 4;
@%p72 bra \$L__BB1_34;
mov.b32 %f134, %r74;
fma.rn.f32 %f180, %f34, %f134, %f180;
mov.b32 %f135, %r312;
fma.rn.f32 %f181, %f34, %f135, %f181;
mov.b32 %f136, %r311;
fma.rn.f32 %f182, %f34, %f136, %f182;
mov.b32 %f137, %r314;
fma.rn.f32 %f183, %f34, %f137, %f183;
\$L__BB1_57:
mov.u32 %r276, 1;
shl.b32 %r275, %r276, %r164;
add.s32 %r305, %r305, 1;
setp.lt.s32 %p73, %r305, %r275;
@%p73 bra \$L__BB1_17;
\$L__BB1_58:
mov.b32 %r323, %f183;
mov.b32 %r326, %f182;
mov.b32 %r325, %f181;
mov.b32 %r324, %f180;
bra.uni \$L__BB1_97;
\$L__BB1_61:
shl.b32 %r222, %r42, %r29;
rem.s32 %r223, %r96, %r222;
shr.s32 %r224, %r223, 31;
and.b32 %r225, %r224, %r222;
add.s32 %r226, %r225, %r223;
setp.lt.s32 %p78, %r226, %r42;
not.b32 %r227, %r226;
add.s32 %r228, %r222, %r227;
selp.b32 %r315, %r226, %r228, %p78;
\$L__BB1_63:
setp.lt.s32 %p80, %r164, 2;
mov.u32 %r316, 0;
@%p80 bra \$L__BB1_68;
setp.eq.s32 %p81, %r25, 3;
cvt.rmi.f32.f32 %f143, %f14;
cvt.rzi.s32.f32 %r101, %f143;
setp.lt.u32 %p82, %r101, %r41;
or.pred %p83, %p82, %p81;
selp.b32 %r316, %r101, -1, %p82;
@%p83 bra \$L__BB1_68;
setp.eq.s32 %p84, %r25, 1;
@%p84 bra \$L__BB1_67;
bra.uni \$L__BB1_66;
\$L__BB1_67:
setp.lt.s32 %p86, %r101, 0;
add.s32 %r238, %r41, -1;
selp.b32 %r316, 0, %r238, %p86;
bra.uni \$L__BB1_68;
\$L__BB1_66:
shl.b32 %r231, %r41, %r36;
rem.s32 %r232, %r101, %r231;
shr.s32 %r233, %r232, 31;
and.b32 %r234, %r233, %r231;
add.s32 %r235, %r234, %r232;
setp.lt.s32 %p85, %r235, %r41;
not.b32 %r236, %r235;
add.s32 %r237, %r231, %r236;
selp.b32 %r316, %r235, %r237, %p85;
\$L__BB1_68:
setp.lt.s32 %p87, %r164, 3;
@%p87 bra \$L__BB1_73;
setp.eq.s32 %p88, %r26, 3;
cvt.rmi.f32.f32 %f144, %f15;
cvt.rzi.s32.f32 %r106, %f144;
setp.lt.u32 %p89, %r106, %r40;
or.pred %p90, %p89, %p88;
selp.b32 %r317, %r106, -1, %p89;
@%p90 bra \$L__BB1_73;
setp.eq.s32 %p91, %r26, 1;
@%p91 bra \$L__BB1_72;
bra.uni \$L__BB1_71;
\$L__BB1_72:
add.s32 %r278, %r40, -1;
setp.lt.s32 %p93, %r106, 0;
selp.b32 %r317, 0, %r278, %p93;
bra.uni \$L__BB1_73;
\$L__BB1_71:
shl.b32 %r239, %r40, %r37;
rem.s32 %r240, %r106, %r239;
shr.s32 %r241, %r240, 31;
and.b32 %r242, %r241, %r239;
add.s32 %r243, %r242, %r240;
setp.lt.s32 %p92, %r243, %r40;
not.b32 %r244, %r243;
add.s32 %r245, %r239, %r244;
selp.b32 %r317, %r243, %r245, %p92;
\$L__BB1_73:
or.b32 %r246, %r316, %r315;
or.b32 %r247, %r246, %r317;
mul.wide.u32 %rd31, %r317, %r299;
mul.wide.u32 %rd32, %r316, %r300;
mul.lo.s32 %r248, %r315, %r28;
cvt.u64.u32 %rd33, %r248;
add.s64 %rd34, %rd46, %rd33;
add.s64 %rd35, %rd34, %rd32;
add.s64 %rd16, %rd35, %rd31;
setp.lt.s32 %p94, %r247, 0;
@%p94 bra \$L__BB1_96;
mov.u32 %r252, 0;
mov.u32 %r318, %r252;
mov.u32 %r323, %r252;
mov.u32 %r326, %r252;
mov.u32 %r325, %r252;
bra.uni \$L__BB1_75;
\$L__BB1_96:
ld.global.u32 %r323, [%rd19+60];
ld.global.u32 %r326, [%rd19+56];
ld.global.u32 %r325, [%rd19+52];
ld.global.u32 %r324, [%rd19+48];
bra.uni \$L__BB1_97;
\$L__BB1_86:
cvt.rn.f32.s32 %f147, %r119;
div.rn.f32 %f148, %f147, %f6;
setp.lt.f32 %p109, %f148, 0fBF800000;
selp.f32 %f149, 0fBF800000, %f148, %p109;
mov.b32 %r323, %f149;
bra.uni \$L__BB1_95;
\$L__BB1_75:
.pragma "nounroll";
mov.u32 %r324, %r325;
mov.u32 %r325, %r326;
mov.u32 %r326, %r323;
setp.le.u32 %p95, %r30, %r318;
mov.u32 %r323, %r252;
@%p95 bra \$L__BB1_95;
cvt.s64.s32 %rd17, %r318;
@%p14 bra \$L__BB1_80;
bra.uni \$L__BB1_77;
\$L__BB1_80:
add.s64 %rd40, %rd16, %rd17;
ld.global.u8 %r118, [%rd40];
bra.uni \$L__BB1_81;
\$L__BB1_77:
setp.eq.s32 %p97, %r32, 16;
@%p97 bra \$L__BB1_79;
bra.uni \$L__BB1_78;
\$L__BB1_79:
shl.b64 %rd38, %rd17, 1;
add.s64 %rd39, %rd16, %rd38;
ld.global.u16 %r118, [%rd39];
\$L__BB1_81:
setp.eq.s32 %p98, %r31, 2;
@%p98 bra \$L__BB1_89;
bra.uni \$L__BB1_82;
\$L__BB1_89:
and.b32 %r124, %r118, 32768;
shl.b32 %r257, %r118, 16;
and.b32 %r125, %r257, -2147483648;
bfe.u32 %r126, %r118, 10, 5;
and.b32 %r127, %r118, 1023;
setp.eq.s32 %p111, %r126, 31;
@%p111 bra \$L__BB1_93;
bra.uni \$L__BB1_90;
\$L__BB1_93:
shl.b32 %r263, %r118, 13;
or.b32 %r264, %r263, %r125;
or.b32 %r265, %r264, 2139095040;
mov.b32 %f188, %r265;
bra.uni \$L__BB1_94;
\$L__BB1_82:
setp.eq.s32 %p99, %r33, 0;
cvt.s32.s8 %r254, %r118;
cvt.s32.s16 %r255, %r118;
selp.b32 %r119, %r254, %r255, %p14;
@%p99 bra \$L__BB1_88;
bra.uni \$L__BB1_83;
\$L__BB1_88:
setp.eq.s32 %p110, %r31, 0;
selp.b32 %r323, %r119, %r118, %p110;
bra.uni \$L__BB1_95;
\$L__BB1_78:
shl.b64 %rd36, %rd17, 2;
add.s64 %rd37, %rd16, %rd36;
ld.global.u32 %r323, [%rd37];
bra.uni \$L__BB1_95;
\$L__BB1_90:
setp.eq.s32 %p112, %r126, 0;
@%p112 bra \$L__BB1_92;
shl.b32 %r258, %r126, 23;
add.s32 %r259, %r258, 939524096;
shl.b32 %r260, %r127, 13;
or.b32 %r261, %r260, %r125;
or.b32 %r262, %r261, %r259;
mov.b32 %f188, %r262;
bra.uni \$L__BB1_94;
\$L__BB1_83:
setp.ne.s32 %p101, %r31, 0;
setp.lt.u32 %p102, %r318, 3;
setp.ne.s32 %p103, %r34, 0;
and.pred %p104, %p103, %p102;
and.pred %p106, %p14, %p104;
and.pred %p107, %p101, %p106;
@%p107 bra \$L__BB1_87;
bra.uni \$L__BB1_84;
\$L__BB1_87:
add.s32 %r256, %r118, 152;
mul.wide.u32 %rd41, %r256, 4;
add.s64 %rd42, %rd19, %rd41;
ld.global.u32 %r323, [%rd42];
bra.uni \$L__BB1_95;
\$L__BB1_84:
setp.eq.s32 %p108, %r31, 0;
@%p108 bra \$L__BB1_86;
cvt.rn.f32.u32 %f145, %r118;
div.rn.f32 %f146, %f145, %f7;
mov.b32 %r323, %f146;
bra.uni \$L__BB1_95;
\$L__BB1_92:
cvt.rn.f32.u32 %f150, %r127;
mul.f32 %f151, %f150, 0f33800000;
mul.f32 %f152, %f150, 0fB3800000;
setp.eq.s32 %p113, %r124, 0;
selp.f32 %f188, %f151, %f152, %p113;
\$L__BB1_94:
mov.b32 %r323, %f188;
\$L__BB1_95:
add.s32 %r318, %r318, 1;
setp.ne.s32 %p114, %r318, 4;
@%p114 bra \$L__BB1_75;
\$L__BB1_97:
setp.eq.f32 %p115, %f165, 0f00000000;
@%p115 bra \$L__BB1_102;
mov.b32 %f153, %r324;
fma.rn.f32 %f169, %f170, %f153, %f169;
mov.b32 %f154, %r325;
fma.rn.f32 %f168, %f170, %f154, %f168;
mov.b32 %f155, %r326;
fma.rn.f32 %f167, %f170, %f155, %f167;
mov.b32 %f156, %r323;
fma.rn.f32 %f166, %f170, %f156, %f166;
setp.lt.s32 %p116, %r298, 0;
@%p116 bra \$L__BB1_100;
bra.uni \$L__BB1_99;
\$L__BB1_100:
mov.b32 %r323, %f166;
mov.b32 %r326, %f167;
mov.b32 %r325, %f168;
mov.b32 %r324, %f169;
\$L__BB1_102:
st.param.b32 [func_retval0+0], %r324;
st.param.b32 [func_retval0+4], %r325;
st.param.b32 [func_retval0+8], %r326;
st.param.b32 [func_retval0+12], %r323;
ret;
}
.visible .func (.param .align 16 .b8 func_retval0[16]) fa_grad(
.param .b64 fa_grad_param_0,
.param .b32 fa_grad_param_1,
.param .b32 fa_grad_param_2,
.param .b32 fa_grad_param_3,
.param .b32 fa_grad_param_4,
.param .b32 fa_grad_param_5,
.param .b32 fa_grad_param_6,
.param .b32 fa_grad_param_7
)
{
.reg .pred %p<8>;
.reg .f32 %f<68>;
.reg .b32 %r<13>;
.reg .b64 %rd<2>;
ld.param.u64 %rd1, [fa_grad_param_0];
ld.param.u32 %r1, [fa_grad_param_1];
ld.param.f32 %f5, [fa_grad_param_2];
ld.param.f32 %f6, [fa_grad_param_3];
ld.param.f32 %f7, [fa_grad_param_4];
ld.param.f32 %f8, [fa_grad_param_5];
ld.param.f32 %f9, [fa_grad_param_6];
ld.param.f32 %f10, [fa_grad_param_7];
ld.global.u32 %r2, [%rd1+8];
cvt.rn.f32.s32 %f11, %r2;
ld.global.u32 %r3, [%rd1+12];
cvt.rn.f32.s32 %f12, %r3;
setp.gt.s32 %p1, %r1, 1;
selp.f32 %f13, %f12, 0f00000000, %p1;
ld.global.u32 %r4, [%rd1+16];
cvt.rn.f32.s32 %f14, %r4;
setp.gt.s32 %p2, %r1, 2;
selp.f32 %f15, %f14, 0f00000000, %p2;
ld.global.u32 %r5, [%rd1+32];
and.b32 %r6, %r5, 1;
setp.eq.b32 %p3, %r6, 1;
selp.f32 %f16, 0f3F800000, 0f00000000, %p1;
selp.f32 %f17, 0f3F800000, 0f00000000, %p2;
selp.f32 %f18, %f11, 0f3F800000, %p3;
selp.f32 %f19, %f13, %f16, %p3;
selp.f32 %f20, %f15, %f17, %p3;
mul.f32 %f21, %f18, %f5;
mul.f32 %f22, %f19, %f6;
mul.f32 %f23, %f20, %f7;
mul.f32 %f24, %f18, %f8;
mul.f32 %f25, %f19, %f9;
mul.f32 %f26, %f20, %f10;
mul.f32 %f27, %f22, %f22;
fma.rn.f32 %f28, %f21, %f21, %f27;
fma.rn.f32 %f29, %f23, %f23, %f28;
mul.f32 %f30, %f25, %f25;
fma.rn.f32 %f31, %f24, %f24, %f30;
fma.rn.f32 %f32, %f26, %f26, %f31;
setp.gt.f32 %p4, %f29, %f32;
selp.f32 %f33, %f29, %f32, %p4;
setp.lt.f32 %p5, %f33, 0f00800000;
mul.f32 %f34, %f33, 0f4B000000;
selp.f32 %f1, %f34, %f33, %p5;
selp.f32 %f35, 0fC1B80000, 0f00000000, %p5;
mov.b32 %r7, %f1;
add.s32 %r8, %r7, -1060439283;
and.b32 %r9, %r8, -8388608;
sub.s32 %r10, %r7, %r9;
mov.b32 %f36, %r10;
cvt.rn.f32.s32 %f37, %r9;
mov.f32 %f38, 0f34000000;
fma.rn.f32 %f39, %f37, %f38, %f35;
add.f32 %f40, %f36, 0fBF800000;
mov.f32 %f41, 0fBE2C7F30;
mov.f32 %f42, 0f3DC6B27F;
fma.rn.f32 %f43, %f42, %f40, %f41;
mov.f32 %f44, 0f3E2FCF2A;
fma.rn.f32 %f45, %f43, %f40, %f44;
mov.f32 %f46, 0fBE374E43;
fma.rn.f32 %f47, %f45, %f40, %f46;
mov.f32 %f48, 0f3E520BF4;
fma.rn.f32 %f49, %f47, %f40, %f48;
mov.f32 %f50, 0fBE763C8B;
fma.rn.f32 %f51, %f49, %f40, %f50;
mov.f32 %f52, 0f3E93BF99;
fma.rn.f32 %f53, %f51, %f40, %f52;
mov.f32 %f54, 0fBEB8AA49;
fma.rn.f32 %f55, %f53, %f40, %f54;
mov.f32 %f56, 0f3EF6384A;
fma.rn.f32 %f57, %f55, %f40, %f56;
mov.f32 %f58, 0fBF38AA3B;
fma.rn.f32 %f59, %f57, %f40, %f58;
mul.f32 %f60, %f59, %f40;
mul.f32 %f61, %f40, %f60;
mov.f32 %f62, 0f3FB8AA3B;
fma.rn.f32 %f63, %f40, %f62, %f61;
add.f32 %f67, %f39, %f63;
setp.lt.u32 %p6, %r7, 2139095040;
@%p6 bra \$L__BB2_2;
mov.f32 %f64, 0f7F800000;
fma.rn.f32 %f67, %f1, %f64, %f64;
\$L__BB2_2:
mul.f32 %f65, %f67, 0f3F000000;
setp.eq.f32 %p7, %f1, 0f00000000;
selp.f32 %f66, 0fFF800000, %f65, %p7;
mov.b32 %r11, %f66;
mov.u32 %r12, 0;
st.param.b32 [func_retval0+0], %r11;
st.param.b32 [func_retval0+4], %r12;
st.param.b32 [func_retval0+8], %r12;
st.param.b32 [func_retval0+12], %r12;
ret;
}
.visible .func (.param .align 16 .b8 func_retval0[16]) fa_fetch(
.param .b64 fa_fetch_param_0,
.param .b32 fa_fetch_param_1,
.param .b32 fa_fetch_param_2,
.param .b32 fa_fetch_param_3
)
{
.reg .pred %p<28>;
.reg .f32 %f<16>;
.reg .b32 %r<77>;
.reg .b64 %rd<23>;
ld.param.u64 %rd11, [fa_fetch_param_0];
ld.param.u32 %r34, [fa_fetch_param_1];
ld.param.u32 %r35, [fa_fetch_param_2];
ld.param.u32 %r36, [fa_fetch_param_3];
add.s64 %rd1, %rd11, 8;
ld.global.u32 %r41, [%rd11+8];
setp.le.u32 %p1, %r41, %r34;
ld.global.u32 %r42, [%rd11+12];
setp.le.u32 %p2, %r42, %r35;
or.pred %p3, %p1, %p2;
ld.global.u32 %r43, [%rd11+16];
setp.le.u32 %p4, %r43, %r36;
or.pred %p5, %p3, %p4;
mov.u32 %r73, 0;
mov.u32 %r74, %r73;
mov.u32 %r75, %r73;
mov.u32 %r72, %r73;
@%p5 bra \$L__BB3_24;
ld.global.u32 %r48, [%rd1+20];
ld.global.u32 %r49, [%rd1+24];
ld.global.u32 %r50, [%rd11+24];
mul.wide.u32 %rd12, %r50, %r36;
ld.global.u32 %r51, [%rd11+20];
mul.wide.u32 %rd13, %r51, %r35;
shr.u32 %r52, %r48, 20;
mul.lo.s32 %r53, %r52, %r34;
cvt.u64.u32 %rd14, %r53;
ld.global.u64 %rd15, [%rd11];
add.s64 %rd16, %rd15, %rd14;
add.s64 %rd17, %rd16, %rd13;
add.s64 %rd20, %rd17, %rd12;
and.b32 %r1, %r48, 255;
bfe.u32 %r2, %r48, 8, 4;
bfe.u32 %r3, %r48, 16, 4;
and.b32 %r4, %r49, 4;
and.b32 %r5, %r49, 8;
setp.eq.s32 %p7, %r1, 8;
setp.eq.s32 %p9, %r3, 2;
setp.eq.s32 %p10, %r4, 0;
setp.eq.s32 %p23, %r3, 0;
mov.u64 %rd21, %rd20;
mov.u64 %rd22, %rd20;
mov.u32 %r67, %r73;
bra.uni \$L__BB3_2;
\$L__BB3_13:
cvt.rn.f32.s32 %f8, %r14;
selp.f32 %f9, 0f42FE0000, 0f46FFFE00, %p7;
div.rn.f32 %f10, %f8, %f9;
setp.lt.f32 %p22, %f10, 0fBF800000;
selp.f32 %f11, 0fBF800000, %f10, %p22;
mov.b32 %r72, %f11;
bra.uni \$L__BB3_22;
\$L__BB3_2:
.pragma "nounroll";
mov.u32 %r9, %r74;
mov.u32 %r74, %r75;
mov.u32 %r75, %r72;
setp.le.u32 %p6, %r2, %r67;
mov.u32 %r72, %r73;
@%p6 bra \$L__BB3_22;
@%p7 bra \$L__BB3_7;
bra.uni \$L__BB3_4;
\$L__BB3_7:
ld.global.u8 %r13, [%rd20];
bra.uni \$L__BB3_8;
\$L__BB3_4:
setp.eq.s32 %p8, %r1, 16;
@%p8 bra \$L__BB3_6;
bra.uni \$L__BB3_5;
\$L__BB3_6:
ld.global.u16 %r13, [%rd22];
\$L__BB3_8:
@%p9 bra \$L__BB3_16;
bra.uni \$L__BB3_9;
\$L__BB3_16:
and.b32 %r19, %r13, 32768;
shl.b32 %r58, %r13, 16;
and.b32 %r20, %r58, -2147483648;
bfe.u32 %r21, %r13, 10, 5;
and.b32 %r22, %r13, 1023;
setp.eq.s32 %p24, %r21, 31;
@%p24 bra \$L__BB3_20;
bra.uni \$L__BB3_17;
\$L__BB3_20:
shl.b32 %r64, %r13, 13;
or.b32 %r65, %r20, %r64;
or.b32 %r66, %r65, 2139095040;
mov.b32 %f15, %r66;
bra.uni \$L__BB3_21;
\$L__BB3_9:
cvt.s32.s8 %r55, %r13;
cvt.s32.s16 %r56, %r13;
selp.b32 %r14, %r55, %r56, %p7;
@%p10 bra \$L__BB3_15;
bra.uni \$L__BB3_10;
\$L__BB3_15:
selp.b32 %r72, %r14, %r13, %p23;
bra.uni \$L__BB3_22;
\$L__BB3_5:
ld.global.u32 %r72, [%rd21];
bra.uni \$L__BB3_22;
\$L__BB3_17:
setp.eq.s32 %p25, %r21, 0;
@%p25 bra \$L__BB3_19;
shl.b32 %r59, %r21, 23;
add.s32 %r60, %r59, 939524096;
shl.b32 %r61, %r22, 13;
or.b32 %r62, %r61, %r20;
or.b32 %r63, %r62, %r60;
mov.b32 %f15, %r63;
bra.uni \$L__BB3_21;
\$L__BB3_10:
setp.ne.s32 %p12, %r3, 0;
setp.lt.u32 %p13, %r67, 3;
setp.ne.s32 %p14, %r5, 0;
and.pred %p15, %p14, %p13;
and.pred %p17, %p7, %p15;
and.pred %p18, %p12, %p17;
@%p18 bra \$L__BB3_14;
bra.uni \$L__BB3_11;
\$L__BB3_14:
add.s32 %r57, %r13, 152;
mul.wide.u32 %rd18, %r57, 4;
add.s64 %rd19, %rd11, %rd18;
ld.global.u32 %r72, [%rd19];
bra.uni \$L__BB3_22;
\$L__BB3_11:
@%p23 bra \$L__BB3_13;
cvt.rn.f32.u32 %f5, %r13;
selp.f32 %f6, 0f437F0000, 0f477FFF00, %p7;
div.rn.f32 %f7, %f5, %f6;
mov.b32 %r72, %f7;
bra.uni \$L__BB3_22;
\$L__BB3_19:
cvt.rn.f32.u32 %f12, %r22;
mul.f32 %f13, %f12, 0f33800000;
mul.f32 %f14, %f12, 0fB3800000;
setp.eq.s32 %p26, %r19, 0;
selp.f32 %f15, %f13, %f14, %p26;
\$L__BB3_21:
mov.b32 %r72, %f15;
\$L__BB3_22:
add.s64 %rd22, %rd22, 2;
add.s64 %rd21, %rd21, 4;
add.s64 %rd20, %rd20, 1;
add.s32 %r67, %r67, 1;
setp.ne.s32 %p27, %r67, 4;
@%p27 bra \$L__BB3_2;
mov.u32 %r73, %r9;
\$L__BB3_24:
st.param.b32 [func_retval0+0], %r73;
st.param.b32 [func_retval0+4], %r74;
st.param.b32 [func_retval0+8], %r75;
st.param.b32 [func_retval0+12], %r72;
ret;
}
.visible .func (.param .align 16 .b8 func_retval0[16]) fa_gather(
.param .b64 fa_gather_param_0,
.param .b32 fa_gather_param_1,
.param .b32 fa_gather_param_2,
.param .b32 fa_gather_param_3,
.param .b32 fa_gather_param_4
)
{
.reg .pred %p<55>;
.reg .f32 %f<30>;
.reg .b32 %r<141>;
.reg .b64 %rd<21>;
ld.param.u64 %rd7, [fa_gather_param_0];
ld.param.u32 %r54, [fa_gather_param_1];
ld.param.u32 %r55, [fa_gather_param_2];
ld.param.f32 %f7, [fa_gather_param_3];
ld.param.f32 %f8, [fa_gather_param_4];
ld.global.u64 %rd1, [%rd7];
ld.global.u32 %r1, [%rd7+20];
ld.global.u32 %r2, [%rd7+24];
ld.global.u32 %r3, [%rd7+28];
ld.global.u32 %r4, [%rd7+32];
ld.global.u32 %r5, [%rd7+8];
cvt.rn.f32.s32 %f9, %r5;
mul.f32 %f10, %f9, %f7;
and.b32 %r56, %r4, 1;
setp.eq.b32 %p2, %r56, 1;
selp.f32 %f11, %f10, %f7, %p2;
add.f32 %f12, %f11, 0fBF000000;
cvt.rmi.f32.f32 %f13, %f12;
cvt.rzi.s32.f32 %r6, %f13;
ld.global.u32 %r7, [%rd7+12];
cvt.rn.f32.s32 %f14, %r7;
mul.f32 %f15, %f14, %f8;
selp.f32 %f16, %f15, %f8, %p2;
add.f32 %f17, %f16, 0fBF000000;
cvt.rmi.f32.f32 %f18, %f17;
cvt.rzi.s32.f32 %r8, %f18;
ld.global.u32 %r9, [%rd7+16];
ld.global.u32 %r57, [%rd7+36];
and.b32 %r58, %r57, 1;
setp.eq.b32 %p3, %r58, 1;
or.pred %p4, %p3, %p2;
selp.b32 %r10, %r57, 1, %p4;
ld.global.u32 %r59, [%rd7+40];
and.b32 %r60, %r59, 1;
setp.eq.b32 %p5, %r60, 1;
or.pred %p6, %p5, %p2;
selp.b32 %r11, %r59, 1, %p6;
setp.lt.u32 %p7, %r6, %r5;
mov.u32 %r131, %r6;
@%p7 bra \$L__BB4_5;
setp.eq.s32 %p8, %r10, 3;
mov.u32 %r131, -1;
@%p8 bra \$L__BB4_5;
setp.eq.s32 %p9, %r10, 1;
@%p9 bra \$L__BB4_4;
bra.uni \$L__BB4_3;
\$L__BB4_4:
setp.lt.s32 %p12, %r6, 0;
add.s32 %r70, %r5, -1;
selp.b32 %r131, 0, %r70, %p12;
bra.uni \$L__BB4_5;
\$L__BB4_3:
setp.eq.s32 %p10, %r10, 2;
selp.u32 %r62, 1, 0, %p10;
shl.b32 %r63, %r5, %r62;
rem.s32 %r64, %r6, %r63;
shr.s32 %r65, %r64, 31;
and.b32 %r66, %r65, %r63;
add.s32 %r67, %r66, %r64;
setp.lt.s32 %p11, %r67, %r5;
not.b32 %r68, %r67;
add.s32 %r69, %r63, %r68;
selp.b32 %r131, %r67, %r69, %p11;
\$L__BB4_5:
add.s32 %r15, %r6, 1;
setp.lt.u32 %p13, %r15, %r5;
mov.u32 %r132, %r15;
@%p13 bra \$L__BB4_10;
setp.eq.s32 %p14, %r10, 3;
mov.u32 %r132, -1;
@%p14 bra \$L__BB4_10;
setp.eq.s32 %p15, %r10, 1;
@%p15 bra \$L__BB4_9;
bra.uni \$L__BB4_8;
\$L__BB4_9:
setp.lt.s32 %p18, %r6, -1;
add.s32 %r80, %r5, -1;
selp.b32 %r132, 0, %r80, %p18;
bra.uni \$L__BB4_10;
\$L__BB4_8:
setp.eq.s32 %p16, %r10, 2;
selp.u32 %r72, 1, 0, %p16;
shl.b32 %r73, %r5, %r72;
rem.s32 %r74, %r15, %r73;
shr.s32 %r75, %r74, 31;
and.b32 %r76, %r75, %r73;
add.s32 %r77, %r76, %r74;
setp.lt.s32 %p17, %r77, %r5;
not.b32 %r78, %r77;
add.s32 %r79, %r73, %r78;
selp.b32 %r132, %r77, %r79, %p17;
\$L__BB4_10:
setp.lt.u32 %p19, %r8, %r7;
mov.u32 %r133, %r8;
@%p19 bra \$L__BB4_15;
setp.eq.s32 %p20, %r11, 3;
mov.u32 %r133, -1;
@%p20 bra \$L__BB4_15;
setp.eq.s32 %p21, %r11, 1;
@%p21 bra \$L__BB4_14;
bra.uni \$L__BB4_13;
\$L__BB4_14:
setp.lt.s32 %p24, %r8, 0;
add.s32 %r90, %r7, -1;
selp.b32 %r133, 0, %r90, %p24;
bra.uni \$L__BB4_15;
\$L__BB4_13:
setp.eq.s32 %p22, %r11, 2;
selp.u32 %r82, 1, 0, %p22;
shl.b32 %r83, %r7, %r82;
rem.s32 %r84, %r8, %r83;
shr.s32 %r85, %r84, 31;
and.b32 %r86, %r85, %r83;
add.s32 %r87, %r86, %r84;
setp.lt.s32 %p23, %r87, %r7;
not.b32 %r88, %r87;
add.s32 %r89, %r83, %r88;
selp.b32 %r133, %r87, %r89, %p23;
\$L__BB4_15:
add.s32 %r22, %r8, 1;
setp.lt.u32 %p25, %r22, %r7;
mov.u32 %r134, %r22;
@%p25 bra \$L__BB4_20;
setp.eq.s32 %p26, %r11, 3;
mov.u32 %r134, -1;
@%p26 bra \$L__BB4_20;
setp.eq.s32 %p27, %r11, 1;
@%p27 bra \$L__BB4_19;
bra.uni \$L__BB4_18;
\$L__BB4_19:
setp.lt.s32 %p30, %r8, -1;
add.s32 %r100, %r7, -1;
selp.b32 %r134, 0, %r100, %p30;
bra.uni \$L__BB4_20;
\$L__BB4_18:
setp.eq.s32 %p28, %r11, 2;
selp.u32 %r92, 1, 0, %p28;
shl.b32 %r93, %r7, %r92;
rem.s32 %r94, %r22, %r93;
shr.s32 %r95, %r94, 31;
and.b32 %r96, %r95, %r93;
add.s32 %r97, %r96, %r94;
setp.lt.s32 %p29, %r97, %r7;
not.b32 %r98, %r97;
add.s32 %r99, %r93, %r98;
selp.b32 %r134, %r97, %r99, %p29;
\$L__BB4_20:
add.s32 %r105, %r54, 12;
mul.wide.s32 %rd8, %r105, 4;
add.s64 %rd2, %rd7, %rd8;
setp.gt.s32 %p31, %r9, %r55;
add.s32 %r106, %r9, -1;
mov.u32 %r135, -1;
selp.b32 %r107, %r55, %r106, %p31;
setp.lt.s32 %p32, %r55, 0;
mov.u32 %r140, 0;
selp.b32 %r108, 0, %r107, %p32;
mul.wide.u32 %rd9, %r108, %r2;
add.s64 %rd3, %rd9, %rd1;
shr.u32 %r26, %r3, 20;
bfe.u32 %r27, %r3, 8, 4;
bfe.u32 %r28, %r3, 16, 4;
and.b32 %r29, %r3, 255;
setp.eq.s32 %p33, %r29, 8;
cvt.s64.s32 %rd4, %r54;
and.b32 %r30, %r4, 4;
shr.u32 %r109, %r4, 3;
and.b32 %r110, %r109, 1;
setp.eq.b32 %p34, %r110, 1;
setp.lt.s32 %p35, %r54, 3;
and.pred %p36, %p35, %p34;
and.pred %p37, %p33, %p36;
setp.ne.s32 %p38, %r28, 0;
and.pred %p1, %p38, %p37;
selp.f32 %f1, 0f42FE0000, 0f46FFFE00, %p33;
selp.f32 %f2, 0f437F0000, 0f477FFF00, %p33;
cvt.u64.u32 %rd5, %r1;
setp.le.s32 %p42, %r27, %r54;
setp.eq.s32 %p45, %r28, 2;
mov.u32 %r137, %r140;
mov.u32 %r138, %r140;
bra.uni \$L__BB4_21;
\$L__BB4_24:
setp.eq.s32 %p44, %r29, 16;
@%p44 bra \$L__BB4_26;
bra.uni \$L__BB4_25;
\$L__BB4_26:
shl.b64 %rd16, %rd4, 1;
add.s64 %rd17, %rd6, %rd16;
ld.global.u16 %r41, [%rd17];
\$L__BB4_28:
@%p45 bra \$L__BB4_36;
bra.uni \$L__BB4_29;
\$L__BB4_36:
and.b32 %r47, %r41, 32768;
shl.b32 %r117, %r41, 16;
and.b32 %r48, %r117, -2147483648;
bfe.u32 %r49, %r41, 10, 5;
and.b32 %r50, %r41, 1023;
setp.eq.s32 %p51, %r49, 31;
@%p51 bra \$L__BB4_40;
bra.uni \$L__BB4_37;
\$L__BB4_40:
shl.b32 %r123, %r41, 13;
or.b32 %r124, %r48, %r123;
or.b32 %r140, %r124, 2139095040;
mov.b32 %f5, %r140;
bra.uni \$L__BB4_42;
\$L__BB4_29:
setp.eq.s32 %p46, %r30, 0;
cvt.s32.s8 %r114, %r41;
cvt.s32.s16 %r115, %r41;
selp.b32 %r42, %r114, %r115, %p33;
@%p46 bra \$L__BB4_35;
bra.uni \$L__BB4_30;
\$L__BB4_35:
setp.eq.s32 %p50, %r28, 0;
selp.b32 %r140, %r42, %r41, %p50;
bra.uni \$L__BB4_42;
\$L__BB4_25:
shl.b64 %rd14, %rd4, 2;
add.s64 %rd15, %rd6, %rd14;
ld.global.u32 %r140, [%rd15];
bra.uni \$L__BB4_42;
\$L__BB4_37:
setp.eq.s32 %p52, %r49, 0;
@%p52 bra \$L__BB4_39;
shl.b32 %r118, %r49, 23;
add.s32 %r119, %r118, 939524096;
shl.b32 %r120, %r50, 13;
or.b32 %r121, %r120, %r48;
or.b32 %r140, %r121, %r119;
mov.b32 %f3, %r140;
bra.uni \$L__BB4_42;
\$L__BB4_30:
@%p1 bra \$L__BB4_34;
bra.uni \$L__BB4_31;
\$L__BB4_34:
add.s32 %r116, %r41, 152;
mul.wide.u32 %rd19, %r116, 4;
add.s64 %rd20, %rd7, %rd19;
ld.global.u32 %r140, [%rd20];
bra.uni \$L__BB4_42;
\$L__BB4_31:
setp.eq.s32 %p48, %r28, 0;
@%p48 bra \$L__BB4_33;
cvt.rn.f32.u32 %f19, %r41;
div.rn.f32 %f20, %f19, %f2;
mov.b32 %r140, %f20;
bra.uni \$L__BB4_42;
\$L__BB4_39:
cvt.rn.f32.u32 %f24, %r50;
mul.f32 %f25, %f24, 0f33800000;
mul.f32 %f26, %f24, 0fB3800000;
setp.eq.s32 %p53, %r47, 0;
selp.f32 %f4, %f25, %f26, %p53;
mov.b32 %r140, %f4;
bra.uni \$L__BB4_42;
\$L__BB4_33:
cvt.rn.f32.s32 %f21, %r42;
div.rn.f32 %f22, %f21, %f1;
setp.lt.f32 %p49, %f22, 0fBF800000;
selp.f32 %f23, 0fBF800000, %f22, %p49;
mov.b32 %r140, %f23;
bra.uni \$L__BB4_42;
\$L__BB4_21:
.pragma "nounroll";
mov.u32 %r32, %r138;
mov.u32 %r138, %r137;
mov.u32 %r137, %r140;
setp.lt.u32 %p39, %r135, 2;
selp.b32 %r35, %r132, %r131, %p39;
add.s32 %r135, %r135, 1;
setp.lt.u32 %p40, %r135, 2;
selp.b32 %r37, %r134, %r133, %p40;
or.b32 %r111, %r35, %r37;
setp.lt.s32 %p41, %r111, 0;
@%p41 bra \$L__BB4_41;
cvt.u64.u32 %rd10, %r37;
mul.lo.s64 %rd11, %rd10, %rd5;
add.s64 %rd12, %rd3, %rd11;
mul.lo.s32 %r113, %r35, %r26;
cvt.u64.u32 %rd13, %r113;
add.s64 %rd6, %rd12, %rd13;
mov.u32 %r140, 0;
@%p42 bra \$L__BB4_42;
@%p33 bra \$L__BB4_27;
bra.uni \$L__BB4_24;
\$L__BB4_27:
add.s64 %rd18, %rd6, %rd4;
ld.global.u8 %r41, [%rd18];
bra.uni \$L__BB4_28;
\$L__BB4_41:
ld.global.u32 %r140, [%rd2];
\$L__BB4_42:
setp.ne.s32 %p54, %r135, 3;
@%p54 bra \$L__BB4_21;
st.param.b32 [func_retval0+0], %r32;
st.param.b32 [func_retval0+4], %r138;
st.param.b32 [func_retval0+8], %r137;
st.param.b32 [func_retval0+12], %r140;
ret;
}
.visible .func (.param .align 16 .b8 func_retval0[16]) fa_cube(
.param .b64 fa_cube_param_0,
.param .b32 fa_cube_param_1,
.param .b32 fa_cube_param_2,
.param .b32 fa_cube_param_3,
.param .b32 fa_cube_param_4
)
{
.reg .pred %p<10>;
.reg .f32 %f<33>;
.reg .b32 %r<16>;
.reg .b64 %rd<2>;
ld.param.u64 %rd1, [fa_cube_param_0];
ld.param.u32 %r5, [fa_cube_param_1];
ld.param.f32 %f31, [fa_cube_param_2];
ld.param.f32 %f13, [fa_cube_param_3];
ld.param.f32 %f14, [fa_cube_param_4];
abs.f32 %f1, %f31;
abs.f32 %f30, %f13;
setp.ge.f32 %p1, %f1, %f30;
abs.f32 %f3, %f14;
setp.ge.f32 %p2, %f1, %f3;
and.pred %p3, %p1, %p2;
@%p3 bra \$L__BB5_4;
bra.uni \$L__BB5_1;
\$L__BB5_4:
setp.ltu.f32 %p7, %f31, 0f00000000;
selp.u32 %r15, 1, 0, %p7;
neg.f32 %f17, %f14;
setp.ge.f32 %p8, %f31, 0f00000000;
selp.f32 %f31, %f17, %f14, %p8;
neg.f32 %f32, %f13;
mov.f32 %f30, %f1;
bra.uni \$L__BB5_5;
\$L__BB5_1:
setp.ltu.f32 %p4, %f30, %f3;
@%p4 bra \$L__BB5_3;
bra.uni \$L__BB5_2;
\$L__BB5_3:
setp.ge.f32 %p6, %f14, 0f00000000;
selp.b32 %r15, 4, 5, %p6;
neg.f32 %f16, %f31;
selp.f32 %f31, %f31, %f16, %p6;
neg.f32 %f32, %f13;
mov.f32 %f30, %f3;
bra.uni \$L__BB5_5;
\$L__BB5_2:
setp.ge.f32 %p5, %f13, 0f00000000;
selp.b32 %r15, 2, 3, %p5;
neg.f32 %f15, %f14;
selp.f32 %f32, %f14, %f15, %p5;
\$L__BB5_5:
ld.global.u32 %r6, [%rd1+32];
div.rn.f32 %f18, %f31, %f30;
add.f32 %f19, %f18, 0f3F800000;
mul.f32 %f20, %f19, 0f3F000000;
div.rn.f32 %f21, %f32, %f30;
add.f32 %f22, %f21, 0f3F800000;
mul.f32 %f23, %f22, 0f3F000000;
max.s32 %r7, %r5, 0;
and.b32 %r8, %r6, 1;
setp.eq.b32 %p9, %r8, 1;
ld.global.u32 %r9, [%rd1+8];
cvt.rn.f32.s32 %f24, %r9;
mul.f32 %f25, %f20, %f24;
selp.f32 %f26, %f20, %f25, %p9;
ld.global.u32 %r10, [%rd1+12];
cvt.rn.f32.s32 %f27, %r10;
mul.f32 %f28, %f23, %f27;
selp.f32 %f29, %f23, %f28, %p9;
mov.b32 %r11, %f29;
mov.b32 %r12, %f26;
mad.lo.s32 %r13, %r7, 6, %r15;
mov.u32 %r14, 0;
st.param.b32 [func_retval0+0], %r13;
st.param.b32 [func_retval0+4], %r12;
st.param.b32 [func_retval0+8], %r11;
st.param.b32 [func_retval0+12], %r14;
ret;
}
.visible .func (.param .b64 func_retval0) fa_surf(
.param .b64 fa_surf_param_0,
.param .b32 fa_surf_param_1,
.param .b32 fa_surf_param_2,
.param .b32 fa_surf_param_3,
.param .b32 fa_surf_param_4,
.param .b32 fa_surf_param_5
)
{
.reg .pred %p<14>;
.reg .b32 %r<29>;
.reg .b64 %rd<12>;
ld.param.u64 %rd4, [fa_surf_param_0];
ld.param.u32 %r27, [fa_surf_param_1];
ld.param.u32 %r26, [fa_surf_param_2];
ld.param.u32 %r28, [fa_surf_param_3];
ld.param.u32 %r15, [fa_surf_param_4];
ld.param.u32 %r16, [fa_surf_param_5];
ld.global.u64 %rd1, [%rd4];
ld.global.u32 %r1, [%rd4+12];
ld.global.u32 %r2, [%rd4+16];
ld.global.u32 %r3, [%rd4+20];
ld.global.u32 %r4, [%rd4+24];
ld.global.u32 %r17, [%rd4+28];
shr.u32 %r18, %r17, 20;
ld.global.u32 %r19, [%rd4+8];
mul.lo.s32 %r20, %r18, %r19;
sub.s32 %r5, %r20, %r15;
setp.eq.s32 %p1, %r16, 0;
@%p1 bra \$L__BB6_2;
min.s32 %r21, %r5, %r27;
setp.lt.s32 %p2, %r27, 0;
selp.b32 %r27, 0, %r21, %p2;
add.s32 %r22, %r1, -1;
setp.gt.s32 %p3, %r1, %r26;
selp.b32 %r23, %r26, %r22, %p3;
setp.lt.s32 %p4, %r26, 0;
selp.b32 %r26, 0, %r23, %p4;
add.s32 %r24, %r2, -1;
setp.gt.s32 %p5, %r2, %r28;
selp.b32 %r25, %r28, %r24, %p5;
setp.lt.s32 %p6, %r28, 0;
selp.b32 %r28, 0, %r25, %p6;
bra.uni \$L__BB6_3;
\$L__BB6_2:
setp.lt.s32 %p7, %r5, %r27;
setp.lt.s32 %p8, %r27, 0;
or.pred %p9, %p8, %p7;
setp.le.u32 %p10, %r1, %r26;
or.pred %p11, %p10, %p9;
setp.le.u32 %p12, %r2, %r28;
or.pred %p13, %p12, %p11;
mov.u64 %rd11, 0;
@%p13 bra \$L__BB6_4;
\$L__BB6_3:
mul.wide.u32 %rd6, %r28, %r4;
mul.wide.u32 %rd7, %r26, %r3;
add.s64 %rd8, %rd7, %rd1;
cvt.u64.u32 %rd9, %r27;
add.s64 %rd10, %rd8, %rd9;
add.s64 %rd11, %rd10, %rd6;
\$L__BB6_4:
st.param.b64 [func_retval0+0], %rd11;
ret;
}
.visible .func (.param .align 16 .b8 func_retval0[16]) fa_store(
.param .b64 fa_store_param_0,
.param .b32 fa_store_param_1,
.param .b32 fa_store_param_2,
.param .b32 fa_store_param_3,
.param .b32 fa_store_param_4,
.param .b32 fa_store_param_5,
.param .b32 fa_store_param_6,
.param .b32 fa_store_param_7,
.param .b32 fa_store_param_8
)
{
.reg .pred %p<21>;
.reg .f32 %f<5>;
.reg .b32 %r<67>;
.reg .b64 %rd<21>;
ld.param.u64 %rd12, [fa_store_param_0];
ld.param.u32 %r61, [fa_store_param_1];
ld.param.u32 %r60, [fa_store_param_2];
ld.param.u32 %r59, [fa_store_param_3];
ld.param.u32 %r39, [fa_store_param_4];
ld.param.u32 %r65, [fa_store_param_5];
ld.param.u32 %r64, [fa_store_param_6];
ld.param.u32 %r63, [fa_store_param_7];
ld.param.u32 %r38, [fa_store_param_8];
ld.global.u64 %rd1, [%rd12];
ld.global.u32 %r1, [%rd12+8];
ld.global.u32 %r2, [%rd12+12];
ld.global.u32 %r3, [%rd12+16];
ld.global.u32 %r4, [%rd12+20];
ld.global.u32 %r5, [%rd12+24];
ld.global.u32 %r6, [%rd12+28];
setp.eq.s32 %p1, %r39, 0;
@%p1 bra \$L__BB7_2;
add.s32 %r40, %r1, -1;
min.s32 %r41, %r40, %r61;
setp.lt.s32 %p2, %r61, 0;
selp.b32 %r61, 0, %r41, %p2;
add.s32 %r42, %r2, -1;
min.s32 %r43, %r42, %r60;
setp.lt.s32 %p3, %r60, 0;
selp.b32 %r60, 0, %r43, %p3;
add.s32 %r44, %r3, -1;
min.s32 %r45, %r44, %r59;
setp.lt.s32 %p4, %r59, 0;
selp.b32 %r59, 0, %r45, %p4;
bra.uni \$L__BB7_3;
\$L__BB7_2:
setp.le.u32 %p5, %r1, %r61;
setp.le.u32 %p6, %r2, %r60;
or.pred %p7, %p5, %p6;
setp.le.u32 %p8, %r3, %r59;
or.pred %p9, %p7, %p8;
@%p9 bra \$L__BB7_22;
\$L__BB7_3:
mul.wide.u32 %rd13, %r59, %r5;
add.s64 %rd14, %rd13, %rd1;
mul.wide.u32 %rd15, %r60, %r4;
add.s64 %rd16, %rd14, %rd15;
shr.u32 %r46, %r6, 20;
mul.lo.s32 %r47, %r61, %r46;
cvt.u64.u32 %rd17, %r47;
add.s64 %rd18, %rd16, %rd17;
and.b32 %r13, %r6, 255;
bfe.u32 %r14, %r6, 8, 4;
bfe.u32 %r15, %r6, 16, 4;
setp.eq.s32 %p10, %r14, 0;
@%p10 bra \$L__BB7_22;
setp.eq.s32 %p11, %r13, 8;
selp.b32 %r16, 255, 65535, %p11;
shr.u32 %r17, %r16, 1;
not.b32 %r18, %r17;
mov.u32 %r62, 0;
setp.eq.s32 %p12, %r13, 32;
setp.eq.s32 %p13, %r15, 2;
setp.eq.s32 %p14, %r15, 0;
mov.u64 %rd19, %rd18;
mov.u64 %rd20, %rd18;
\$L__BB7_5:
.pragma "nounroll";
mov.u32 %r20, %r65;
mov.u32 %r65, %r64;
mov.u32 %r64, %r63;
@%p12 bra \$L__BB7_20;
bra.uni \$L__BB7_6;
\$L__BB7_20:
st.global.u32 [%rd18], %r20;
bra.uni \$L__BB7_21;
\$L__BB7_6:
@%p13 bra \$L__BB7_10;
bra.uni \$L__BB7_7;
\$L__BB7_10:
shr.u32 %r50, %r20, 16;
and.b32 %r25, %r50, 32768;
mov.b32 %f2, %r20;
abs.f32 %f1, %f2;
setp.nan.f32 %p16, %f1, %f1;
@%p16 bra \$L__BB7_16;
setp.ltu.f32 %p17, %f1, 0f477FF000;
@%p17 bra \$L__BB7_13;
bra.uni \$L__BB7_12;
\$L__BB7_13:
setp.lt.f32 %p18, %f1, 0f38800000;
@%p18 bra \$L__BB7_15;
bra.uni \$L__BB7_14;
\$L__BB7_15:
mul.f32 %f3, %f1, 0f4B800000;
cvt.rni.f32.f32 %f4, %f3;
cvt.rzi.u32.f32 %r57, %f4;
or.b32 %r66, %r57, %r25;
bra.uni \$L__BB7_17;
\$L__BB7_7:
@%p14 bra \$L__BB7_9;
min.u32 %r66, %r20, %r16;
bra.uni \$L__BB7_17;
\$L__BB7_16:
or.b32 %r66, %r25, 32256;
bra.uni \$L__BB7_17;
\$L__BB7_9:
setp.lt.s32 %p15, %r20, %r18;
min.s32 %r49, %r20, %r17;
selp.b32 %r66, %r18, %r49, %p15;
bra.uni \$L__BB7_17;
\$L__BB7_12:
or.b32 %r66, %r25, 31744;
bra.uni \$L__BB7_17;
\$L__BB7_14:
mov.b32 %r51, %f1;
bfe.u32 %r52, %r51, 13, 1;
add.s32 %r53, %r51, %r52;
add.s32 %r54, %r53, 4095;
shr.u32 %r55, %r54, 13;
add.s32 %r56, %r55, -114688;
or.b32 %r66, %r56, %r25;
\$L__BB7_17:
@%p11 bra \$L__BB7_19;
bra.uni \$L__BB7_18;
\$L__BB7_19:
st.global.u8 [%rd19], %r66;
bra.uni \$L__BB7_21;
\$L__BB7_18:
st.global.u16 [%rd20], %r66;
\$L__BB7_21:
add.s32 %r62, %r62, 1;
add.s64 %rd20, %rd20, 2;
add.s64 %rd19, %rd19, 1;
add.s64 %rd18, %rd18, 4;
setp.lt.u32 %p20, %r62, %r14;
mov.u32 %r63, %r38;
@%p20 bra \$L__BB7_5;
\$L__BB7_22:
mov.u32 %r58, 0;
st.param.b32 [func_retval0+0], %r58;
st.param.b32 [func_retval0+4], %r58;
st.param.b32 [func_retval0+8], %r58;
st.param.b32 [func_retval0+12], %r58;
ret;
}`);
