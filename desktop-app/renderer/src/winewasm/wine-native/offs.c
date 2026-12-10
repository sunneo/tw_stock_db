/* OFFS=1 量測用：wasm32 版的 struct stat64 與其他 libc 結構的 offsetof（由 unix_probe.js 讀回） */
#include <sys/stat.h>
#include <stddef.h>
unsigned long o_stat_sz(void)      { return sizeof(struct stat64); }
unsigned long o_stat_dev(void)     { return offsetof(struct stat64, st_dev); }
unsigned long o_stat_ino(void)     { return offsetof(struct stat64, st_ino); }
unsigned long o_stat_mode(void)    { return offsetof(struct stat64, st_mode); }
unsigned long o_stat_nlink(void)   { return offsetof(struct stat64, st_nlink); }
unsigned long o_stat_uid(void)     { return offsetof(struct stat64, st_uid); }
unsigned long o_stat_gid(void)     { return offsetof(struct stat64, st_gid); }
unsigned long o_stat_rdev(void)    { return offsetof(struct stat64, st_rdev); }
unsigned long o_stat_size(void)    { return offsetof(struct stat64, st_size); }
unsigned long o_stat_blksize(void) { return offsetof(struct stat64, st_blksize); }
unsigned long o_stat_blocks(void)  { return offsetof(struct stat64, st_blocks); }
unsigned long o_stat_atim(void)    { return offsetof(struct stat64, st_atim); }
unsigned long o_stat_mtim(void)    { return offsetof(struct stat64, st_mtim); }
unsigned long o_stat_ctim(void)    { return offsetof(struct stat64, st_ctim); }
unsigned long o_timespec_sz(void)  { return sizeof(struct timespec); }
unsigned long o_i64_align(void)    { return __alignof__(long long); }
