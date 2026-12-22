/* XInput shim: no gamepad backend yet, report honestly.
   Games poll XInputGetState; returning ERROR_DEVICE_NOT_CONNECTED is the
   documented "no controller" answer and keeps keyboard/mouse paths alive.
   A real backend would map host Gamepad API state here. */
typedef unsigned long DWORD; typedef unsigned short WORD; typedef unsigned char BYTE;
#define ERROR_SUCCESS 0
#define ERROR_INVALID_PARAMETER 87
#define ERROR_BAD_ARGUMENTS 160
#define ERROR_DEVICE_NOT_CONNECTED 1167
static int g_enabled = 1;
int __stdcall DllMain(void *h, DWORD reason, void *r){(void)h;(void)reason;(void)r;return 1;}
static DWORD check(DWORD idx, const void *p){
  if(idx >= 4) return ERROR_BAD_ARGUMENTS;
  if(!p) return ERROR_INVALID_PARAMETER;
  return ERROR_DEVICE_NOT_CONNECTED;
}
DWORD __stdcall XInputGetState(DWORD idx, void *state){ return check(idx,state); }
DWORD __stdcall XInputGetStateEx(DWORD idx, void *state){ return check(idx,state); }
DWORD __stdcall XInputSetState(DWORD idx, void *vib){ return check(idx,vib); }
DWORD __stdcall XInputGetCapabilities(DWORD idx, DWORD flags, void *caps){(void)flags;return check(idx,caps);}
DWORD __stdcall XInputGetBatteryInformation(DWORD idx, BYTE type, void *info){(void)type;return check(idx,info);}
DWORD __stdcall XInputGetKeystroke(DWORD idx, DWORD reserved, void *ks){(void)reserved;return check(idx,ks);}
DWORD __stdcall XInputGetDSoundAudioDeviceGuids(DWORD idx, void *render, void *capture){
  DWORD *r=(DWORD*)render,*c=(DWORD*)capture; int i;
  if(r) for(i=0;i<4;i++) r[i]=0;
  if(c) for(i=0;i<4;i++) c[i]=0;
  if(idx>=4) return ERROR_BAD_ARGUMENTS;
  return ERROR_DEVICE_NOT_CONNECTED;
}
void __stdcall XInputEnable(int enable){ g_enabled = enable; (void)g_enabled; }
