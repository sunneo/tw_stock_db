/* 永久保存探測（主控台）：persist_probe w <字> 寫 C 槽檔案、子資料夾與登錄檔；s <字> 寫完後一直忙（測強制終止）；r 印出全部；d 刪一部分。
 * 建置：python build.py <輸出資料夾>（MinGW gcc -m32；不需要 32 位元匯入庫） */
#include <windows.h>
#define K "Software\\FaPersist"
static char *cat(char *d, const char *s) { while (*s) *d++ = *s++; *d = 0; return d; }
static DWORD len(const char *s) { DWORD n = 0; while (s[n]) n++; return n; }
static void say(const char *a, const char *b, DWORD v) { char t[400], *p = cat(t, a); DWORD w; p = cat(p, b); *p++ = ' '; { char d[12]; int i = 0; do { d[i++] = '0' + v % 10; v /= 10; } while (v); while (i) *p++ = d[--i]; } *p++ = '\n'; WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), t, p - t, &w, 0); }
static void put(const char *f, const char *s) { DWORD w; HANDLE h = CreateFileA(f, GENERIC_WRITE, 0, 0, CREATE_ALWAYS, 0, 0); if (h == INVALID_HANDLE_VALUE) { say("err ", f, GetLastError()); return; } WriteFile(h, s, len(s), &w, 0); CloseHandle(h); }
static void get(const char *f) { char b[200]; DWORD n = 0; HANDLE h = CreateFileA(f, GENERIC_READ, 0, 0, OPEN_EXISTING, 0, 0); if (h == INVALID_HANDLE_VALUE) { say("none ", f, GetLastError()); return; } ReadFile(h, b, 199, &n, 0); b[n] = 0; CloseHandle(h); say(b, " <- ", n); }
static void rput(HKEY r, const char *n, const char *s) { HKEY k; LONG e = RegCreateKeyExA(r, K, 0, 0, 0, KEY_ALL_ACCESS, 0, &k, 0); if (e) { say("regerr ", n, e); return; } RegSetValueExA(k, n, 0, REG_SZ, (const BYTE *)s, len(s) + 1); RegCloseKey(k); }
static void rget(HKEY r, const char *n) { HKEY k; char b[200] = ""; DWORD t = 0, z = 199; LONG e = RegOpenKeyExA(r, K, 0, KEY_READ, &k); if (!e) { e = RegQueryValueExA(k, n, 0, &t, (BYTE *)b, &z); RegCloseKey(k); } say(e ? "regnone" : b, n, e ? e : t); }
void start(void) {
  char *c = GetCommandLineA(), op = 0, *a; while (*c && *c != ' ') c++; while (*c == ' ') c++; op = *c; if (op) c++; while (*c == ' ') c++; a = c;
  if (op == 'w' || op == 's') { CreateDirectoryA("C:\\persist", 0); CreateDirectoryA("C:\\persist\\sub", 0); put("C:\\persist\\a.txt", a); put("C:\\persist\\sub\\b.txt", a); put("C:\\persist\\gone.txt", "x"); CreateDirectoryA("C:\\persist\\rd", 0); put("C:\\persist\\rd\\c.txt", a); CreateDirectoryA("C:\\persist\\old", 0); CreateDirectoryA("C:\\persist\\old\\in", 0); put("C:\\persist\\old\\in\\d.txt", a); rput(HKEY_CURRENT_USER, "User", a); rput(HKEY_LOCAL_MACHINE, "Machine", a); rput(HKEY_CURRENT_USER, "Gone", "x"); say("wrote ", a, 0); }
  if (op == 'd') { HKEY k; if (!DeleteFileA("C:\\persist\\gone.txt")) say("delerr", "", GetLastError()); if (!RegOpenKeyExA(HKEY_CURRENT_USER, K, 0, KEY_ALL_ACCESS, &k)) { RegDeleteValueA(k, "Gone"); RegCloseKey(k); } if (!MoveFileA("C:\\persist\\sub\\b.txt", "C:\\persist\\moved.txt")) say("moveerr", "", GetLastError()); if (RemoveDirectoryA("C:\\persist\\rd")) say("rdbad", "", 0); DeleteFileA("C:\\persist\\rd\\c.txt"); if (!RemoveDirectoryA("C:\\persist\\rd")) say("rderr", "", GetLastError());
    if (!MoveFileA("C:\\persist\\old", "C:\\persist\\new")) say("mvdirerr", "", GetLastError()); say("deleted", "", 0); }
  if (op == 'r') { get("C:\\persist\\a.txt"); get("C:\\persist\\sub\\b.txt"); get("C:\\persist\\moved.txt"); get("C:\\persist\\gone.txt"); get("C:\\persist\\old\\in\\d.txt"); get("C:\\persist\\new\\in\\d.txt"); say("rdattr ", "", GetFileAttributesA("C:\\persist\\rd")); say("oldattr ", "", GetFileAttributesA("C:\\persist\\old")); rget(HKEY_CURRENT_USER, "User"); rget(HKEY_LOCAL_MACHINE, "Machine"); rget(HKEY_CURRENT_USER, "Gone"); }
  if (op == 's') for (;;) { put("C:\\persist\\tick.txt", "t"); Sleep(20); }
  ExitProcess(0);
}
