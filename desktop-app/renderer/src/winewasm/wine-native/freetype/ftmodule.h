/*
 * ftmodule.h：wasm32 版 Wine 用的 FreeType 模組清單（FreeType 2.13.3 的 include/freetype/config/ftmodule.h 的替代）。
 * 只列 Wine 字型後端需要的模組：TrueType（tt）、CFF（OpenType/CFF）、sfnt、WinFNT、psaux／psnames／pshinter（CFF 相依）、
 * 點陣與平滑光柵化器（smooth、raster1）。不含 type1、cid、pfr、bdf、pcf、gzip、lzw、bzip2、autofit、svg、sdf。
 * 缺少的模組不影響 Wine 的常用字型（TrueType／OpenType）；要加字型格式時在這裡加一行並重新建置。
 * 授權：FreeType License（FTL）。
 */
FT_USE_MODULE( FT_Driver_ClassRec, tt_driver_class )
FT_USE_MODULE( FT_Driver_ClassRec, cff_driver_class )
FT_USE_MODULE( FT_Driver_ClassRec, winfnt_driver_class )
FT_USE_MODULE( FT_Module_Class, sfnt_module_class )
FT_USE_MODULE( FT_Module_Class, psnames_module_class )
FT_USE_MODULE( FT_Module_Class, psaux_module_class )
FT_USE_MODULE( FT_Module_Class, pshinter_module_class )
FT_USE_MODULE( FT_Renderer_Class, ft_smooth_renderer_class )
FT_USE_MODULE( FT_Renderer_Class, ft_raster1_renderer_class )
