/* Minimal DirectSound shim (PE32, freestanding) for Wine-on-wasm.
 * Diablo and WinQuake both LoadLibrary("dsound.dll") and call
 * DirectSoundCreate; Wine's dsound needs a unix audio driver
 * (winepulse/winealsa) that unix_min.wasm does not have, so device
 * open fails and no PCM ever flows (HANDOFF 2.166). This shim is
 * placed in the game directory (dsound=native override, like the
 * ddraw shim) and implements the IDirectSound / IDirectSoundBuffer
 * subset 2D-era games use.
 *
 * PCM exit: buffer contents are written as framed records
 * ("WAP1" + rate/channels/bits/length + PCM) to C:\wasm-audio.pcm
 * via NtCreateFile/NtWriteFile. The host (wsrv_host.js) intercepts
 * opens of that basename and routes records to worker_entry's
 * __faPcmSink, which normalizes via pcm_bridge.js to 44100Hz stereo
 * s16le and posts the same cd_audio stream the page audio_host
 * already consumes. No file ever lands on disk.
 *
 * Send policy (capture-verified by RMS, HANDOFF 2.167/2.168):
 *  - Play() of a non-looping buffer sends from the current position
 *    once (one-shot sounds).
 *  - Looping streaming buffers (WinQuake/Diablo paint the whole ring
 *    and Unlock it entire every frame, so the unlock region carries
 *    no delta information): Unlock() emits only the segment the play
 *    cursor has passed since the previous Unlock. That is exactly
 *    the samples real DirectSound would have played in between, in
 *    order, at realtime rate -- no whole-buffer resends.
 * Position advances with GetTickCount so games polling
 * GetCurrentPosition to pace writes see a moving cursor.
 * End records (bytes=0, channels=reason 1 finished/stopped, 2 released)
 * tell the host that no more PCM comes for this buffer: the host lets
 * the queued tail play out, then closes the stream. Without them every
 * sound effect kept one of the page's 16 streams forever, and later
 * buffers, music included, were refused. Bit 30 of the reserved word
 * marks one-shot PCM (complete sound sent at once, not realtime paced).
 * No CRT: imports are kernel32 + ntdll only (see build script).
 */
typedef unsigned long DWORD; typedef unsigned short WORD;
typedef unsigned char BYTE; typedef long LONG; typedef int BOOL;
typedef void *HANDLE; typedef LONG HRESULT; typedef unsigned int UINT;
#define WINAPI __stdcall
#define NULL ((void*)0)
#define DS_OK 0
#define DSERR_INVALIDPARAM ((HRESULT)0x80070057L)
#define DSERR_OUTOFMEMORY ((HRESULT)0x8007000EL)
#define DSBCAPS_PRIMARYBUFFER 0x1
#define DSBLOCK_FROMWRITECURSOR 0x1
#define DSBLOCK_ENTIREBUFFER 0x2
#define DSBPLAY_LOOPING 0x1
#define DSBSTATUS_PLAYING 0x1
#define DSBSTATUS_LOOPING 0x4

__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
__declspec(dllimport) LONG WINAPI NtCreateFile(HANDLE*,DWORD,void*,void*,void*,DWORD,DWORD,DWORD,DWORD,void*,DWORD);
__declspec(dllimport) LONG WINAPI NtWriteFile(HANDLE,void*,void*,void*,void*,const void*,DWORD,void*,void*);
__declspec(dllimport) LONG WINAPI NtClose(HANDLE);

static void *memset_(void *d,int c,DWORD n){BYTE*p=d;while(n--)*p++=(BYTE)c;return d;}
static void *memcpy_(void *d,const void *s,DWORD n){BYTE*p=d;const BYTE*q=s;while(n--)*p++=*q++;return d;}
static void *alloc(DWORD n){return HeapAlloc(GetProcessHeap(),8,n?n:1);} /* HEAP_ZERO_MEMORY */
static void free_(void*p){if(p)HeapFree(GetProcessHeap(),0,p);}

/* ---- PCM record exit ---- */
static HANDLE g_pcmFile = NULL;
static int g_pcmTried = 0;
static HANDLE pcm_open(void){
  if(g_pcmFile) return g_pcmFile;
  if(g_pcmTried > 8) return NULL;
  g_pcmTried++;
  static const char path[] = "\\??\\C:\\wasm-audio.pcm";
  static WORD wpath[32];
  DWORD i; for(i=0; path[i]; i++) wpath[i]=(WORD)(BYTE)path[i];
  struct { WORD Length, MaximumLength; WORD *Buffer; } us;
  us.Length=(WORD)(i*2); us.MaximumLength=(WORD)((i+1)*2); us.Buffer=wpath;
  struct { DWORD Length; HANDLE Root; void *Name; DWORD Attr; void *Sd; void *Qos; } oa;
  oa.Length=sizeof(oa); oa.Root=NULL; oa.Name=&us; oa.Attr=0x40; /* OBJ_CASE_INSENSITIVE */
  oa.Sd=NULL; oa.Qos=NULL;
  struct { LONG Status; DWORD Information; } iosb;
  HANDLE h=NULL;
  LONG st=NtCreateFile(&h,0x40100000 /*GENERIC_WRITE|SYNCHRONIZE*/,&oa,&iosb,
    NULL,0x80 /*FILE_ATTRIBUTE_NORMAL*/,3 /*SHARE_READ|WRITE*/,
    3 /*FILE_OPEN_IF*/,0x20 /*FILE_SYNCHRONOUS_IO_NONALERT*/,NULL,0);
  if(st>=0 && h) g_pcmFile=h;
  return g_pcmFile;
}
#define PCM_CHUNK 8192
static void pcm_send(DWORD stream,DWORD rate,WORD channels,WORD bits,const BYTE*pcm,DWORD bytes){ /* stream arg = reserved word */
  if(!bytes || !pcm) return;
  HANDLE h=pcm_open(); if(!h) return;
  /* One write per record (header+PCM contiguous): cooperative guest
   * threads switch at host calls, so a header write followed by a PCM
   * write let another buffer's record land in between and desync the
   * host parser. Claiming the emit range before sending (emit_lead,
   * advance_emit) makes a re-entrant poll/refill send the next span,
   * never the same one twice -- no critical section, whose wait in
   * cooperative threading starved the refill thread (v852 repeat). */
  /* 堆積配置：堆疊框超過 4KB 要 __chkstk（獨立連結沒有）；共用的靜態區會被另一條執行緒蓋掉。
   * 22kHz 立體聲一秒 88KB，上限 2KB 時每條聲音每秒 43 次系統呼叫。 */
  BYTE *rec=alloc(20+PCM_CHUNK); if(!rec) return;
  while(bytes){
    DWORD chunk=bytes>PCM_CHUNK?PCM_CHUNK:bytes;
    struct { char magic[4]; DWORD rate; WORD channels; WORD bits; DWORD bytes; DWORD reserved; } hdr;
    hdr.magic[0]='W'; hdr.magic[1]='A'; hdr.magic[2]='P'; hdr.magic[3]='1';
    hdr.rate=rate; hdr.channels=channels; hdr.bits=bits; hdr.bytes=chunk; hdr.reserved=stream;
    memcpy_(rec,&hdr,sizeof(hdr)); memcpy_(rec+sizeof(hdr),pcm,chunk);
    struct { LONG Status; DWORD Information; } iosb;
    if(NtWriteFile(h,NULL,NULL,NULL,&iosb,rec,sizeof(hdr)+chunk,NULL,NULL)<0) break;
    pcm+=chunk; bytes-=chunk;
  }
  free_(rec);
}

static void pcm_end(DWORD stream,WORD reason){
  HANDLE h=pcm_open(); if(!h) return;
  struct { char magic[4]; DWORD rate; WORD channels; WORD bits; DWORD bytes; DWORD reserved; } hdr;
  hdr.magic[0]='W'; hdr.magic[1]='A'; hdr.magic[2]='P'; hdr.magic[3]='1';
  hdr.rate=0; hdr.channels=reason; hdr.bits=0; hdr.bytes=0; hdr.reserved=stream;
  struct { LONG Status; DWORD Information; } iosb;
  NtWriteFile(h,NULL,NULL,NULL,&iosb,&hdr,sizeof(hdr),NULL,NULL);
}

/* ---- objects ---- */
typedef struct Buffer {
  void **vt; LONG ref;
  BYTE *data; DWORD size; int primary;
  DWORD rate; WORD channels; WORD bits;
  LONG volume; LONG pan; DWORD freq;
  int playing; int looping; DWORD startTick; DWORD startPos; DWORD pos;
  DWORD lastEmit; int hasEmit; DWORD lastEmitTick; DWORD emitOverruns; DWORD id;
  int sent; /* PCM went out since the last end record */
  int cursorMode; /* refill-behind streaming: emit by play cursor, LEAD_MS ahead of it */
  int prefilled;  /* whole ring written while stopped */
  int written;    /* anything written at all: a ring that is not has nothing worth sending */
  int guessed;    /* cursorMode assumed at Play, not yet confirmed by a refill */
  DWORD emitAbs, fillAbs; /* cursorMode: next byte to emit, end of the sound written so far (both same base as abs_pos) */
  int refills;    /* cursorMode: writes seen since Play */
  int kind;       /* cursorMode: 0 not known yet, 1 stream (the guest polls the cursor or refills), 2 plain loop: the whole ring stays valid for ever */
  int painted; DWORD paintAbs; /* paint order: end of the last painted (and sent) span, same base as abs_pos */
  DWORD heldMs;   /* time the clock was stopped since the last refill, see hold_clock */
  DWORD seenAbs;  /* furthest position the guest was told: the clock never goes back before it */
} Buffer;
typedef struct DS { void **vt; LONG ref; } DS;

static DWORD eff_rate(Buffer*b){ return b->freq?b->freq:(b->rate?b->rate:44100); }
static DWORD byte_rate(Buffer*b){
  DWORD r=eff_rate(b); DWORD ch=b->channels?b->channels:2;
  DWORD bits=b->bits?b->bits:16;
  return r*ch*(bits/8);
}
static DWORD frame_bytes(Buffer*b){
  DWORD ch=b->channels?b->channels:2; DWORD bits=b->bits?b->bits:16;
  return ch*(bits/8);
}
static DWORD align_down(Buffer*b,DWORD v){ DWORD f=frame_bytes(b); return f?(v/f)*f:v; }
/* Bytes played since the last Play/SetCurrentPosition, plus the start offset; not wrapped to the ring. */
static DWORD abs_pos(Buffer*b){
  DWORD elapsed=GetTickCount()-b->startTick;
  /* 32-bit only (freestanding, no __udivdi3): split sec/ms */
  DWORD br=byte_rate(b);
  return b->startPos+(elapsed/1000)*br + ((elapsed%1000)*br)/1000;
}
static DWORD cur_pos(Buffer*b){
  if(!b->playing) return b->pos;
  DWORD p=abs_pos(b);
  if(b->looping) return b->size?align_down(b,p%b->size):0;
  if(p>=b->size){ b->playing=0; b->pos=align_down(b,b->size); return b->pos; }
  return align_down(b,p);
}
static void send_scaled(Buffer*b,const BYTE*pcm,DWORD bytes);
static void send_range(Buffer*b,DWORD off,DWORD bytes){
  off=align_down(b,off); bytes=align_down(b,bytes);
  if(off>=b->size||!bytes) return;
  if(bytes>b->size-off) bytes=align_down(b,b->size-off);
  if(!bytes) return;
  send_scaled(b,b->data+off,bytes);
}

/* Volume/pan are hundredths of a dB (0 = full, -10000 = silence).
 * They were stored but never applied (HANDOFF 2.192): every buffer
 * played at full volume, so Diablo distance-attenuated sfx clipped
 * over the music. Apply per-channel gain on the PCM exit; pan
 * attenuates the opposite channel by |pan| hundredths dB.
 * Table: Q16 gain per whole dB of attenuation, 0..100 dB. */
static const DWORD g_gainDb[101]={65536,58409,52057,46396,41350,36854,32846,29274,26090,23253,20724,18471,16462,14672,13076,11654,10387,9257,8250,7353,6554,5841,5206,4640,4135,3685,3285,2927,2609,2325,2072,1847,1646,1467,1308,1165,1039,926,825,735,655,584,521,464,414,369,328,293,261,233,207,185,165,147,131,117,104,93,83,74,66,58,52,46,41,37,33,29,26,23,21,18,16,15,13,12,10,9,8,7,7,6,5,5,4,4,3,3,3,2,2,2,2,1,1,1,1,1,1,1,1};
static DWORD gain_q16(LONG hundredthsDb){
  if(hundredthsDb>=0) return 65536;
  if(hundredthsDb<=-10000) return 0;
  DWORD db=(DWORD)(-hundredthsDb)/100;
  DWORD frac=(DWORD)(-hundredthsDb)%100;
  DWORD g0=g_gainDb[db], g1=db<100?g_gainDb[db+1]:0;
  return g0-((g0-g1)*frac)/100;
}
static void send_scaled(Buffer*b,const BYTE*pcm,DWORD bytes){
  bytes=align_down(b,bytes); if(!bytes) return;
  DWORD rate=eff_rate(b); WORD ch=b->channels?b->channels:2; WORD bits=b->bits?b->bits:16;
  DWORD reserved=0x80000000u|(b->looping?0:0x40000000u)|((DWORD)(b->volume+10000)<<16)|(b->id&0xFFFF);
  if(b->volume==0 && b->pan==0){ b->sent=1; pcm_send(reserved,rate,ch,bits,pcm,bytes); return; }
  DWORD gl=gain_q16(b->volume), gr=gl;
  if(b->pan<0) gr=(DWORD)(((unsigned long long)gr*gain_q16(b->pan))>>16);
  else if(b->pan>0) gl=(DWORD)(((unsigned long long)gl*gain_q16(-b->pan))>>16);
  if(!gl && !gr) return; /* silent: send nothing, host gap = silence */
  b->sent=1;
  static BYTE tmp[8192];
  DWORD frame=frame_bytes(b); if(!frame) return;
  while(bytes){
    DWORD chunk=bytes>sizeof(tmp)?sizeof(tmp):bytes;
    chunk=(chunk/frame)*frame; if(!chunk) break;
    DWORD i;
    /* This runs under emulation for every buffer with a volume set
     * (Diablo II spent ~45% of all time here): word access, 32-bit
     * multiply (Q15), no clamp needed since gain <= 1. */
    if(bits==16){
      const short *in=(const short*)pcm; short *out=(short*)tmp;
      LONG a0=(LONG)(gl>>1), a1=(LONG)((ch==2?gr:gl)>>1);
      DWORD n=chunk/2;
      for(i=0;i+4<=n;i+=4){
        out[i]=(short)((in[i]*a0)>>15);     out[i+1]=(short)((in[i+1]*a1)>>15);
        out[i+2]=(short)((in[i+2]*a0)>>15); out[i+3]=(short)((in[i+3]*a1)>>15);
      }
      for(;i<n;i++) out[i]=(short)((in[i]*((i&1)?a1:a0))>>15);
    }else if(bits==8){
      LONG a0=(LONG)gl, a1=(LONG)(ch==2?gr:gl);
      for(i=0;i<chunk;i++) tmp[i]=(BYTE)(128+((((LONG)pcm[i]-128)*((i&1)?a1:a0))>>16));
    }else{ memcpy_(tmp,pcm,chunk); }
    pcm_send(reserved,rate,ch,bits,tmp,chunk);
    pcm+=chunk; bytes-=chunk;
  }
}

/* 客體自己要聲音停下（停止、換播放位置、播放中靜音、播放中釋放）：原因 3，頁面立刻切掉已排好的聲音。
 * 換曲目時前一首不能再響。一次送完的音效在送完時就送過結束紀錄，這裡一樣要送（尾音可能還在響）。 */
static void send_cut(Buffer*b){ b->sent=0; pcm_end(0x80000000u|(b->id&0xFFFF),3); }

static void send_end(Buffer*b,WORD reason){
  if(!b->sent) return;
  b->sent=0; pcm_end(0x80000000u|(b->id&0xFFFF),reason);
}

/* Emit the ring segment the play cursor passed since the last emit,
 * i.e. what real hardware has just played. Must run before the guest
 * can overwrite that segment (Lock entry), so nothing is lost -- the
 * prefill lap included. */
static void send_ring(Buffer*b,DWORD off,DWORD remain){
  while(remain){
    DWORD chunk=b->size-off; if(chunk>remain) chunk=remain;
    send_range(b,off,chunk);
    off=(off+chunk)%b->size; remain-=chunk;
  }
}
/* Refill-behind streams: everything from the play cursor up to the end
 * of the last refill is already final, so send it LEAD_MS early.
 * Sending only what had been played made the whole track late by the
 * first poll interval (Elemental Arts intro music: 0.22-0.28 s), for
 * good. If the guest stalled longer than the lead the page has already
 * played silence for that time: skip the same amount, stay in sync. */
#define LEAD_MS 400
#define HOLD_MS 2000
/* 遊戲每查一次播放位置游標就前進一點點；每次都送，一秒要上百個小封包（各一次系統呼叫
 * ＋宿主端轉換）。已經預先送了 LEAD_MS，累積到 EMIT_MIN_MS 再送不影響出聲時間。 */
#define EMIT_MIN_MS 80
/* A stalled guest stops refilling while the tick count goes on. Once the
 * cursor passes the end of the written sound, the ring ahead of it is the
 * previous lap: a real card replays it, and so did we (Diablo II title: a
 * hitch, then the last moment of music again). Stop the clock at that end
 * instead: the guest sees the cursor wait for it, refills, and the music
 * goes on where it broke off. A guest that polls but never writes again
 * is waiting for its last sound to end: let the clock go after HOLD_MS
 * (silence, nothing stale is sent), or loop if it never refilled at all. */
static void hold_clock(Buffer*b){
  DWORD br,over,ms,to,el;
  if(!b->playing || !b->cursorMode || b->kind!=1) return;
  /* 10 ms short of the end: at the end itself "cursor == write position"
   * reads as a full ring and the guest would write nothing */
  br=byte_rate(b); if(!br) return;
  /* never back: a guest writes "cursor minus last cursor" bytes, so one step
   * backwards reads as almost a whole ring (and it writes past its own data) */
  to=b->fillAbs-br/100; if((LONG)(b->seenAbs-to)>0) to=b->seenAbs;
  over=abs_pos(b)-to; if((LONG)over<=0) return;
  ms=(over/br)*1000+((over%br)*1000)/br;
  el=GetTickCount()-b->startTick; if(ms>el) ms=el; /* never before the start */
  b->startTick+=ms;
  while(ms && (LONG)(abs_pos(b)-b->seenAbs)<0){ b->startTick--; ms--; } /* rounding */
  b->startTick-=ms;
  if(!ms) return;
  if(b->heldMs && b->heldMs+ms>HOLD_MS){ if(!b->refills) b->kind=2; return; }
  b->startTick+=ms; b->heldMs+=ms;
}
/* The guest wrote a part of the ring that ends at offset end. */
static void refilled(Buffer*b,DWORD end){
  DWORD p,d;
  b->kind=1; hold_clock(b);
  d=(end+b->size-b->fillAbs%b->size)%b->size;
  b->fillAbs+=d; p=align_down(b,abs_pos(b));
  if((LONG)(b->fillAbs-p)<=0 || (LONG)(b->fillAbs-p)>(LONG)b->size) b->fillAbs=p+(end+b->size-p%b->size)%b->size;
  b->refills++; b->heldMs=0;
}
static void emit_lead(Buffer*b){
  DWORD p,lead=align_down(b,byte_rate(b)/1000*LEAD_MS), valid, n;
  hold_clock(b); p=align_down(b,abs_pos(b));
  valid=b->kind==1?b->fillAbs-p:b->size; if((LONG)valid<=0) return;
  if((LONG)(b->emitAbs-p)<0){ b->emitOverruns++; b->emitAbs=p; }
  if(lead>valid) lead=valid;
  if((LONG)(p+lead-b->emitAbs)<=0) return;
  n=p+lead-b->emitAbs;
  /* 後面還有資料才等；送到已寫入的尾端就立刻送，聲音結尾不會少一截 */
  if(n<byte_rate(b)/1000*EMIT_MIN_MS && !(b->kind==1 && p+lead==b->fillAbs)) return;
  { DWORD at=b->emitAbs; b->emitAbs+=n; send_ring(b,at%b->size,n); } /* claim first: re-entrant emit sends the next span */
}
static int ring_has_sound(Buffer*b){
  const DWORD*w=(const DWORD*)b->data; DWORD i,n=b->size/4;
  if(b->bits==8) return 0; /* 8-bit silence is 0x80: keep the old path */
  for(i=0;i<n;i++) if(w[i]) return 1;
  return 0;
}
static void advance_emit(Buffer*b){
  if(!b->playing || !b->looping || b->primary || !b->size) return;
  if(b->cursorMode){ emit_lead(b); return; }
  DWORD p=align_down(b,cur_pos(b)%b->size);
  DWORD now=GetTickCount();
  if(!b->hasEmit){ b->lastEmit=p; b->hasEmit=1; b->lastEmitTick=now; return; }
  DWORD delta=(p + b->size - b->lastEmit) % b->size;
  /* Slow frames: if wall time since the last emit covers a whole ring
   * or more, the modulo delta has silently lost whole laps; emit at
   * most one lap and count the overrun. */
  DWORD elapsed=now-b->lastEmitTick; DWORD br=byte_rate(b);
  DWORD advanced=(elapsed/1000)*br + ((elapsed%1000)*br)/1000;
  if(advanced>=b->size){ b->emitOverruns++; delta=align_down(b,b->size); }
  b->lastEmitTick=now;
  { DWORD at=b->lastEmit; b->lastEmit=p; send_ring(b,at,delta); } /* claim first, as emit_lead */
}

/* ---- IDirectSoundBuffer ---- */
/* GUIDs are stored little-endian in the first three fields. Only
 * claim interfaces we really implement: returning this object for
 * e.g. IID_IDirectSoundNotify makes the game call
 * SetNotificationPositions through the buffer vtable (wrong slot,
 * wrong args) and then wait forever for notifications that never
 * come -- Diablo intro hang, HANDOFF 2.168. E_NOINTERFACE makes
 * games fall back to polling GetCurrentPosition. */
static int guid_eq(const void*iid,const BYTE*g){
  const BYTE*p=iid; DWORD i; if(!p) return 0;
  for(i=0;i<16;i++) if(p[i]!=g[i]) return 0;
  return 1;
}
static const BYTE IID_IUnknown_[16]=
  {0,0,0,0,0,0,0,0,0xC0,0,0,0,0,0,0,0x46};
static const BYTE IID_IDirectSound_[16]=
  {0x84,0xFA,0x9A,0x27,0x81,0x49,0xCE,0x11,0xA5,0x21,0x00,0x20,0xAF,0x0B,0xE5,0x60};
static const BYTE IID_IDirectSound8_[16]=
  {0x93,0x7E,0x0A,0xC5,0x95,0xF3,0x34,0x48,0x9E,0xF6,0x7F,0xAA,0x9E,0x0D,0x9C,0x66};
static const BYTE IID_IDirectSoundBuffer_[16]=
  {0x85,0xFA,0x9A,0x27,0x81,0x49,0xCE,0x11,0xA5,0x21,0x00,0x20,0xAF,0x0B,0xE5,0x60};
static const BYTE IID_IDirectSoundBuffer8_[16]=
  {0x49,0xA4,0x25,0x68,0x24,0x75,0x82,0x4D,0x92,0xF8,0x50,0xE3,0xB3,0xAB,0x4B,0x1E};
static HRESULT WINAPI buf_QI(Buffer*b,const void*iid,void**out){
  if(!out) return DSERR_INVALIDPARAM;
  *out=NULL;
  if(!guid_eq(iid,IID_IUnknown_) && !guid_eq(iid,IID_IDirectSoundBuffer_)
     && !guid_eq(iid,IID_IDirectSoundBuffer8_))
    return (HRESULT)0x80004002L; /* E_NOINTERFACE */
  b->ref++; *out=b; return DS_OK;
}
static DWORD WINAPI buf_AddRef(Buffer*b){ return ++b->ref; }
static DWORD WINAPI buf_Release(Buffer*b){
  if(--b->ref>0) return b->ref;
  if(b->cursorMode) advance_emit(b); /* what was heard up to now */
  send_end(b,2);
  free_(b->data); free_(b); return 0;
}
static HRESULT WINAPI buf_GetCaps(Buffer*b,DWORD*caps){
  if(!caps) return DSERR_INVALIDPARAM;
  DWORD sz=caps[0]; DWORD i;
  for(i=1;i<sz/4;i++) caps[i]=0;
  if(sz>=8) caps[1]=b->primary?DSBCAPS_PRIMARYBUFFER:0;
  if(sz>=12) caps[2]=b->size;
  return DS_OK;
}
static HRESULT WINAPI buf_GetCurrentPosition(Buffer*b,DWORD*play,DWORD*write){
  if(b->cursorMode){ if(!b->kind) b->kind=1; advance_emit(b); }
  DWORD p=cur_pos(b);
  if(b->playing){ DWORD a=abs_pos(b); if((LONG)(a-b->seenAbs)<0){ a=b->seenAbs; p=b->size?a%b->size:0; } b->seenAbs=a; } /* v861 cursor never goes back */
  if(play) *play=p;
  if(write){
    DWORD w=align_down(b,p+byte_rate(b)/10); /* write cursor ~100ms ahead */
    if(b->looping && b->size) w%=b->size;
    else if(w>b->size) w=b->size;
    *write=w;
  }
  return DS_OK;
}
static HRESULT WINAPI buf_GetFormat(Buffer*b,BYTE*fmt,DWORD size,DWORD*written){
  if(fmt && size>=18){
    WORD* w=(WORD*)fmt; DWORD* d=(DWORD*)fmt;
    w[0]=1; w[1]=b->channels?b->channels:2;
    d[1]=b->rate?b->rate:44100;
    d[2]=byte_rate(b);
    w[6]=(WORD)((b->channels?b->channels:2)*((b->bits?b->bits:16)/8));
    w[7]=b->bits?b->bits:16; w[8]=0;
  }
  if(written) *written=18;
  return DS_OK;
}
static HRESULT WINAPI buf_GetVolume(Buffer*b,LONG*v){ if(v)*v=b->volume; return DS_OK; }
static HRESULT WINAPI buf_GetPan(Buffer*b,LONG*v){ if(v)*v=b->pan; return DS_OK; }
static HRESULT WINAPI buf_GetFrequency(Buffer*b,DWORD*v){ if(v)*v=b->freq?b->freq:b->rate; return DS_OK; }
static HRESULT WINAPI buf_GetStatus(Buffer*b,DWORD*v){
  cur_pos(b);
  if(v) *v=(b->playing?DSBSTATUS_PLAYING:0)|((b->playing&&b->looping)?DSBSTATUS_LOOPING:0);
  return DS_OK;
}
static HRESULT WINAPI buf_Initialize(Buffer*b,void*ds,const void*desc){
  (void)b;(void)ds;(void)desc; return DS_OK;
}
static HRESULT WINAPI buf_Lock(Buffer*b,DWORD off,DWORD bytes,void**p1,DWORD*b1,void**p2,DWORD*b2,DWORD flags){
  if(!p1||!b1) return DSERR_INVALIDPARAM;
  if(flags&DSBLOCK_ENTIREBUFFER){ off=0; bytes=b->size; }
  else if(flags&DSBLOCK_FROMWRITECURSOR){
    DWORD play=0,write=0; buf_GetCurrentPosition(b,&play,&write); off=write;
  }
  if(b->size) off%=b->size;
  off=align_down(b,off); bytes=align_down(b,bytes);
  /* Wrap split (README contract): a lock span crossing the ring end
   * returns the tail as segment 1 and the head as segment 2. The old
   * clamp to size-off silently dropped the wrapped part, so a
   * streaming guest painting across the lap boundary lost that PCM
   * every lap (WinQuake audio cover ~78% of wall span, HANDOFF
   * 2.217). Locking more than the whole ring clamps to one lap. */
  if(bytes>b->size) bytes=align_down(b,b->size);
  /* A partial lock far "ahead" of the play cursor (more than 3/4 of
   * the ring) is really a refill of the part just played. Such
   * streams (Elemental Arts BGM) must be sent by play cursor, not by
   * paint order: paint order is one ring early and drops the prefill.
   * Paint-ahead mixers (WinQuake) lock close to the cursor and keep
   * the paint-order path. */
  if(b->playing && b->looping && !b->primary && b->size && bytes && bytes<b->size/2){
    DWORD p=align_down(b,cur_pos(b)%b->size);
    DWORD dist=(off+b->size-p)%b->size;
    if(!b->cursorMode && dist > b->size-b->size/4){
      /* not seen at Play: send what was already played, then lead. A guest
       * that first painted ahead until the ring was full (Diablo II title
       * music, 2.5 s) got all of that sent in paint order: go on from its
       * end, not from the cursor, or those seconds are heard twice. */
      DWORD a=align_down(b,abs_pos(b));
      DWORD played=(p+b->size-b->lastEmit)%b->size, at=b->lastEmit;
      b->cursorMode=1; b->emitAbs=(b->painted && (LONG)(b->paintAbs-a)>0)?b->paintAbs:a; b->refills=0; b->kind=0; b->fillAbs=b->written?a+(off+b->size-p)%b->size:a;
      if(!b->painted && b->written) send_ring(b,at,played);
    }else if(b->guessed && dist < b->size/2){ /* paints ahead after all */
      b->cursorMode=0; b->lastEmit=p; b->hasEmit=1; b->lastEmitTick=GetTickCount();
    }
    b->guessed=0;
  }
  if(b->cursorMode){ if(!b->kind) b->kind=1; advance_emit(b); }
  DWORD first=b->size-off; if(first>bytes) first=bytes;
  *p1=b->data+off; *b1=first;
  if(p2&&b2){
    if(bytes>first){ *p2=b->data; *b2=bytes-first; }
    else { *p2=NULL; *b2=0; }
  }
  return DS_OK;
}
static HRESULT WINAPI buf_Play(Buffer*b,DWORD r1,DWORD r2,DWORD flags){
  (void)r1;(void)r2;
  DWORD p=cur_pos(b); /* clears playing when a one-shot sound has ended */
  int wasPlaying=b->playing;
  if(wasPlaying && b->looping && (flags&DSBPLAY_LOOPING)) return DS_OK; /* goes on; a new clock would not fit emitAbs */
  if(p>=b->size) p=0;
  b->playing=1; b->looping=(flags&DSBPLAY_LOOPING)!=0;
  b->startTick=GetTickCount(); b->startPos=p; b->pos=p; b->seenAbs=p;
  if(!wasPlaying && !b->primary && !b->looping)
    { send_range(b,p,b->size-p); send_end(b,1); }
  if(b->looping && !wasPlaying){
    /* streaming: emit from where playback starts */
    b->lastEmit=align_down(b,p); b->hasEmit=1; b->lastEmitTick=b->startTick; b->painted=0;
    /* A ring filled with sound before Play is a refill-behind stream:
     * start it now instead of at the first refill. */
    if(!b->cursorMode && !b->primary && b->prefilled && ring_has_sound(b)) b->cursorMode=b->guessed=1;
    if(b->cursorMode){ b->emitAbs=b->lastEmit; b->fillAbs=b->lastEmit+b->size; b->refills=0; b->kind=0; b->heldMs=0; emit_lead(b); }
  }
  return DS_OK;
}
static HRESULT WINAPI buf_SetCurrentPosition(Buffer*b,DWORD p){
  cur_pos(b); /* clears playing when a one-shot sound has ended */
  if(b->size) p%=b->size;
  p=align_down(b,p);
  b->pos=p; b->startPos=p; b->seenAbs=p; b->startTick=GetTickCount(); b->lastEmit=p; b->lastEmitTick=b->startTick; b->painted=0;
  if(b->cursorMode && b->playing){ send_cut(b); b->emitAbs=p; b->fillAbs=p+b->size; b->refills=0; b->kind=0; b->heldMs=0; emit_lead(b); }
  else if(b->playing && !b->looping && !b->primary){ send_cut(b); send_range(b,p,b->size-p); send_end(b,1); } /* one-shot restarted while it sounds */
  return DS_OK;
}
static HRESULT WINAPI buf_SetFormat(Buffer*b,const BYTE*fmt){
  if(!fmt) return DSERR_INVALIDPARAM;
  const WORD*w=(const WORD*)fmt; const DWORD*d=(const DWORD*)fmt;
  b->channels=w[1]; b->rate=d[1]; b->bits=w[7];
  return DS_OK;
}
static HRESULT WINAPI buf_SetVolume(Buffer*b,LONG v){ if(v>0)v=0; if(v<-10000)v=-10000; { int mute=v==-10000 && b->volume>-10000 && b->playing && !b->primary; b->volume=v; if(mute) send_cut(b); } return DS_OK; }
static HRESULT WINAPI buf_SetPan(Buffer*b,LONG v){ if(v>10000)v=10000; if(v<-10000)v=-10000; b->pan=v; return DS_OK; }
static HRESULT WINAPI buf_SetFrequency(Buffer*b,DWORD v){ b->freq=v; return DS_OK; }
static HRESULT WINAPI buf_Stop(Buffer*b){
  b->pos=cur_pos(b);   /* 自然播完的一次性音效在這裡已經變成沒在播，不切 */
  if(b->playing && !b->primary) send_cut(b); else send_end(b,1);
  b->playing=0; return DS_OK;
}
static HRESULT WINAPI buf_Unlock(Buffer*b,void*p1,DWORD b1,void*p2,DWORD b2){
  if(b1+b2) b->written=1;
  if(b->playing && b->looping && !b->primary && b->size){
    /* Partial unlock = exactly the region the guest just painted
     * (WinQuake S_Update locks the painted span): emit it in order.
     * The play-cursor delta instead emits whatever the realtime
     * cursor passed, which under slow emulation is mostly stale /
     * unpainted ring (active 1.05s/25s, HANDOFF 2.191). Entire-buffer
     * unlock carries no paint span, so keep cursor-delta there. */
    DWORD painted=b1+b2;
    if(b->cursorMode){ /* sent by play cursor */
      if(painted) refilled(b,((p2&&b2)?b2:(DWORD)((BYTE*)p1-b->data)+b1)%b->size);
      emit_lead(b); return DS_OK;
    }
    if(painted && painted<b->size){
      DWORD a=align_down(b,abs_pos(b)), p=a%b->size, end=((p2&&b2)?b2:(DWORD)((BYTE*)p1-b->data)+b1)%b->size;
      DWORD startOff=(DWORD)((BYTE*)p1-b->data)%b->size;
      DWORD spanStart=a+(startOff+b->size-p)%b->size;
      while((LONG)(spanStart-b->emitAbs)>(LONG)(b->size/2)&&spanStart>=b->size)spanStart-=b->size; /* v862 nearest lap to watermark */
      while((LONG)(b->emitAbs-spanStart)>(LONG)(b->size/2))spanStart+=b->size;
      b->painted=1; b->paintAbs=a+(end+b->size-p)%b->size;
      b->lastEmit=p; b->hasEmit=1; b->lastEmitTick=GetTickCount();
      /* v860 FT 首次聲音重複：Play 時 guessed cursorMode 已用 emit_lead 提前送出 LEAD_MS，
         之後判定其實是 paint-ahead 改走 paint 路徑時，同一段會再送一次（第一次聲音不停重複，
         重載存檔重建 buffer 才正常）。已送到的 emitAbs 之前的部分修剪掉，不重送。 */
      { DWORD skip=0;
        if((LONG)(b->emitAbs-spanStart)>0){ skip=b->emitAbs-spanStart; if(skip>painted) skip=painted; }
        if(p1&&b1){ DWORD n=b1>skip?b1-skip:0; if(n) send_scaled(b,(const BYTE*)p1+skip,n); skip=skip>b1?skip-b1:0; }
        if(p2&&b2){ DWORD n=b2>skip?b2-skip:0; if(n) send_scaled(b,(const BYTE*)p2+skip,n); }
        if((LONG)(spanStart+painted-b->emitAbs)>0)b->emitAbs=spanStart+painted; }
      return DS_OK;
    }
    advance_emit(b);
  }
  if(!b->playing && b1+b2>=b->size-b->size/4) b->prefilled=1;
  return DS_OK;
}
static HRESULT WINAPI buf_Restore(Buffer*b){ (void)b; return DS_OK; }
static HRESULT WINAPI buf_SetFX(Buffer*b,DWORD n,void*desc,DWORD*res){
  (void)b;(void)desc; if(res){DWORD i;for(i=0;i<n;i++)res[i]=0;} return DS_OK;
}
static HRESULT WINAPI buf_AcquireResources(Buffer*b,DWORD flags,DWORD n,DWORD*res){
  (void)b;(void)flags; if(res){DWORD i;for(i=0;i<n;i++)res[i]=0;} return DS_OK;
}
static HRESULT WINAPI buf_GetObjectInPath(Buffer*b,const void*a,DWORD c,const void*d,void**out){
  (void)b;(void)a;(void)c;(void)d; if(out)*out=NULL;
  return (HRESULT)0x80004002L; /* E_NOINTERFACE */
}
static void *g_bufVt[] = {
  (void*)buf_QI,(void*)buf_AddRef,(void*)buf_Release,
  (void*)buf_GetCaps,(void*)buf_GetCurrentPosition,(void*)buf_GetFormat,
  (void*)buf_GetVolume,(void*)buf_GetPan,(void*)buf_GetFrequency,
  (void*)buf_GetStatus,(void*)buf_Initialize,(void*)buf_Lock,
  (void*)buf_Play,(void*)buf_SetCurrentPosition,(void*)buf_SetFormat,
  (void*)buf_SetVolume,(void*)buf_SetPan,(void*)buf_SetFrequency,
  (void*)buf_Stop,(void*)buf_Unlock,(void*)buf_Restore,
  (void*)buf_SetFX,(void*)buf_AcquireResources,(void*)buf_GetObjectInPath,
};
static DWORD g_nextBufferId=1;
static Buffer *new_buffer(DWORD size,int primary,const BYTE*fmt){
  Buffer*b=alloc(sizeof(Buffer)); if(!b) return NULL;
  b->vt=g_bufVt; b->ref=1; b->primary=primary; b->id=g_nextBufferId++;
  b->size=size?size:176400*2;
  b->data=alloc(b->size);
  if(!b->data){ free_(b); return NULL; }
  b->rate=44100; b->channels=2; b->bits=16;
  if(fmt) buf_SetFormat(b,fmt);
  return b;
}

/* ---- IDirectSound ---- */
static HRESULT WINAPI ds_QI(DS*ds,const void*iid,void**out){
  if(!out) return DSERR_INVALIDPARAM;
  *out=NULL;
  if(!guid_eq(iid,IID_IUnknown_) && !guid_eq(iid,IID_IDirectSound_)
     && !guid_eq(iid,IID_IDirectSound8_))
    return (HRESULT)0x80004002L; /* E_NOINTERFACE */
  ds->ref++; *out=ds; return DS_OK;
}
static DWORD WINAPI ds_AddRef(DS*ds){ return ++ds->ref; }
static DWORD WINAPI ds_Release(DS*ds){
  if(--ds->ref>0) return ds->ref;
  free_(ds); return 0;
}
static HRESULT WINAPI ds_CreateSoundBuffer(DS*ds,const DWORD*desc,Buffer**out,void*outer){
  (void)ds;(void)outer;
  if(!desc||!out) return DSERR_INVALIDPARAM;
  DWORD flags=desc[1], bytes=desc[2];
  const BYTE*fmt=(const BYTE*)desc[4];
  Buffer*b=new_buffer(bytes,(flags&DSBCAPS_PRIMARYBUFFER)!=0,fmt);
  if(!b) return DSERR_OUTOFMEMORY;
  *out=b; return DS_OK;
}
static HRESULT WINAPI ds_GetCaps(DS*ds,DWORD*caps){
  (void)ds; if(!caps) return DSERR_INVALIDPARAM;
  DWORD sz=caps[0]; DWORD i;
  for(i=1;i<sz/4;i++) caps[i]=0;
  if(sz>=12) caps[2]=100;          /* dwMinSecondarySampleRate */
  if(sz>=16) caps[3]=200000;       /* dwMaxSecondarySampleRate */
  if(sz>=20) caps[4]=1;            /* dwPrimaryBuffers */
  if(sz>=24) caps[5]=64;           /* dwMaxHwMixingAllBuffers */
  return DS_OK;
}
static HRESULT WINAPI ds_DuplicateSoundBuffer(DS*ds,Buffer*src,Buffer**out){
  (void)ds; if(!src||!out) return DSERR_INVALIDPARAM;
  Buffer*b=new_buffer(src->size,src->primary,NULL);
  if(!b) return DSERR_OUTOFMEMORY;
  memcpy_(b->data,src->data,src->size);
  b->rate=src->rate; b->channels=src->channels; b->bits=src->bits;
  *out=b; return DS_OK;
}
static HRESULT WINAPI ds_SetCooperativeLevel(DS*ds,void*hwnd,DWORD level){
  (void)ds;(void)hwnd;(void)level; return DS_OK;
}
static HRESULT WINAPI ds_Compact(DS*ds){ (void)ds; return DS_OK; }
static HRESULT WINAPI ds_GetSpeakerConfig(DS*ds,DWORD*cfg){
  (void)ds; if(cfg)*cfg=4; /* DSSPEAKER_STEREO */ return DS_OK;
}
static HRESULT WINAPI ds_SetSpeakerConfig(DS*ds,DWORD cfg){
  (void)ds;(void)cfg; return DS_OK;
}
static HRESULT WINAPI ds_Initialize(DS*ds,const void*guid){
  (void)ds;(void)guid; return DS_OK;
}
static HRESULT WINAPI ds_VerifyCertification(DS*ds,DWORD*cert){
  (void)ds; if(cert)*cert=1; return DS_OK;
}
static void *g_dsVt[] = {
  (void*)ds_QI,(void*)ds_AddRef,(void*)ds_Release,
  (void*)ds_CreateSoundBuffer,(void*)ds_GetCaps,(void*)ds_DuplicateSoundBuffer,
  (void*)ds_SetCooperativeLevel,(void*)ds_Compact,(void*)ds_GetSpeakerConfig,
  (void*)ds_SetSpeakerConfig,(void*)ds_Initialize,(void*)ds_VerifyCertification,
};

/* ---- exports ---- */
HRESULT WINAPI DirectSoundCreate(const void*guid,DS**out,void*outer){
  (void)guid;(void)outer;
  if(!out) return DSERR_INVALIDPARAM;
  DS*ds=alloc(sizeof(DS)); if(!ds) return DSERR_OUTOFMEMORY;
  ds->vt=g_dsVt; ds->ref=1; *out=ds; return DS_OK;
}
HRESULT WINAPI DirectSoundCreate8(const void*guid,DS**out,void*outer){
  return DirectSoundCreate(guid,out,outer);
}
typedef BOOL (WINAPI *DSEnumCbA)(void*,const char*,const char*,void*);
typedef BOOL (WINAPI *DSEnumCbW)(void*,const WORD*,const WORD*,void*);
HRESULT WINAPI DirectSoundEnumerateA(DSEnumCbA cb,void*ctx){
  if(cb) cb(NULL,"Wasm Audio","wasm-audio",ctx);
  return DS_OK;
}
HRESULT WINAPI DirectSoundEnumerateW(DSEnumCbW cb,void*ctx){
  static const WORD desc[]={'W','a','s','m',' ','A','u','d','i','o',0};
  static const WORD mod[]={'w','a','s','m','-','a','u','d','i','o',0};
  if(cb) cb(NULL,desc,mod,ctx);
  return DS_OK;
}
HRESULT WINAPI DllCanUnloadNow(void){ return 1; /* S_FALSE */ }
HRESULT WINAPI DllGetClassObject(const void*a,const void*b,void**out){
  (void)a;(void)b; if(out)*out=NULL;
  return (HRESULT)0x80040111L; /* CLASS_E_CLASSNOTAVAILABLE */
}
HRESULT WINAPI GetDeviceID(const void*guidIn,void*guidOut){
  (void)guidIn; if(guidOut) memset_(guidOut,0,16);
  return DS_OK;
}
BOOL WINAPI DllMain(HANDLE inst,DWORD reason,void*reserved){
  (void)inst;(void)reason;(void)reserved; return 1;
}
