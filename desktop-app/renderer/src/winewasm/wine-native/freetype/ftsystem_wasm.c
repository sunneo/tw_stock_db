/*
 * ftsystem_wasm.c：FreeType 2.13.3 的系統層，給 wasm32 版 Wine 用（取代 builds/ansi、builds/unix 的版本）。
 *
 * 介面與 src/base/ftsystem.c 相同（FT_New_Memory／FT_Done_Memory／FT_Stream_Open）。差別只有兩點：
 *   - 記憶體：malloc／realloc／free（wasm 的 libc 墊片）。
 *   - 檔案：POSIX open／lseek／read（Unix 側墊片，與 Wine 本身讀檔用的是同一組），整個檔案讀進記憶體後以
 *     stream->base 供應（FreeType 原生支援的記憶體串流；不走 stream->read，也不用 mmap）。
 * 授權：FreeType License（FTL）。本檔是 FreeType 的系統層替換，行為與原版一致（開檔失敗回傳同樣的錯誤碼）。
 */
#include <ft2build.h>
#include FT_CONFIG_CONFIG_H
#include <freetype/internal/ftdebug.h>
#include <freetype/internal/ftstream.h>
#include <freetype/ftsystem.h>
#include <freetype/fterrors.h>
#include <freetype/fttypes.h>

#include <fcntl.h>
#include <stdlib.h>
#include <unistd.h>

  FT_CALLBACK_DEF( void* )
  ft_alloc( FT_Memory  memory,
            long       size )
  {
    FT_UNUSED( memory );
    return malloc( (size_t)size );
  }

  FT_CALLBACK_DEF( void* )
  ft_realloc( FT_Memory  memory,
              long       cur_size,
              long       new_size,
              void*      block )
  {
    FT_UNUSED( memory );
    FT_UNUSED( cur_size );
    return realloc( block, (size_t)new_size );
  }

  FT_CALLBACK_DEF( void )
  ft_free( FT_Memory  memory,
           void*      block )
  {
    FT_UNUSED( memory );
    free( block );
  }

  FT_BASE_DEF( FT_Memory )
  FT_New_Memory( void )
  {
    FT_Memory  memory = (FT_Memory)malloc( sizeof ( *memory ) );

    if ( memory )
    {
      memory->user    = NULL;
      memory->alloc   = ft_alloc;
      memory->realloc = ft_realloc;
      memory->free    = ft_free;
    }
    return memory;
  }

  FT_BASE_DEF( void )
  FT_Done_Memory( FT_Memory  memory )
  {
    free( memory );
  }

#ifndef FT_CONFIG_OPTION_DISABLE_STREAM_SUPPORT

  FT_CALLBACK_DEF( void )
  ft_posix_stream_close( FT_Stream  stream )
  {
    free( stream->base );
    stream->base  = NULL;
    stream->size  = 0;
    stream->close = NULL;
  }

  /* 與 src/base/ftsystem.c 的 FT_Stream_Open 相同的錯誤碼：開不了 → Cannot_Open_Resource；零長度 → Cannot_Open_Stream */
  FT_BASE_DEF( FT_Error )
  FT_Stream_Open( FT_Stream    stream,
                  const char*  filepathname )
  {
    int            fd;
    off_t          size;
    unsigned char* buf;
    unsigned char* p;
    size_t         left;

    if ( !stream )
      return FT_THROW( Invalid_Stream_Handle );

    stream->descriptor.pointer = NULL;
    stream->pathname.pointer   = (char*)filepathname;
    stream->base               = NULL;
    stream->pos                = 0;
    stream->read               = NULL;
    stream->close              = NULL;

    fd = open( filepathname, O_RDONLY );
    if ( fd < 0 )
    {
      FT_ERROR(( "FT_Stream_Open: could not open `%s'\n", filepathname ));
      return FT_THROW( Cannot_Open_Resource );
    }

    size = lseek( fd, 0, SEEK_END );
    if ( size <= 0 )
    {
      FT_ERROR(( "FT_Stream_Open: opened `%s' but zero-sized\n", filepathname ));
      close( fd );
      return FT_THROW( Cannot_Open_Stream );
    }
    lseek( fd, 0, SEEK_SET );

    buf = (unsigned char*)malloc( (size_t)size );
    if ( !buf )
    {
      close( fd );
      return FT_THROW( Out_Of_Memory );
    }

    for ( p = buf, left = (size_t)size; left > 0; )
    {
      ssize_t  got = read( fd, p, left );

      if ( got <= 0 )
      {
        free( buf );
        close( fd );
        return FT_THROW( Cannot_Open_Stream );
      }
      p    += got;
      left -= (size_t)got;
    }
    close( fd );

    stream->base  = buf;
    stream->size  = (unsigned long)size;
    stream->close = ft_posix_stream_close;

    FT_TRACE1(( "FT_Stream_Open: opened `%s' (%ld bytes) successfully\n",
                filepathname, (long)size ));
    return FT_Err_Ok;
  }

#endif /* !FT_CONFIG_OPTION_DISABLE_STREAM_SUPPORT */
