#!/usr/bin/env node
// 終端機 clang 的 C++ 例外函式庫：用同一份 wasm 版 clang 把 libc++abi＋libunwind（支援 wasm 例外）編成
// libcxxabi-eh.a，切片打包成 vendor-assets 分支的 vendor/clang-eh/<版本>/。不下載任何東西、不 push。
//
// 用法：node scripts/clang-eh-build.js [--src <llvm 原始碼>] [--bundle <clang 套件的 bundle.js>] [--out <輸出根資料夾>]
// <llvm 原始碼> 要有 llvm-project（標籤 llvmorg-22.1.6，與套件裡的 clang 同版）的這些資料夾：
//   libcxxabi/src（含 demangle）、libcxxabi/include、libunwind/src、libunwind/include、libcxx/src/include
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildEntry, FORMAT, VERSION } = require('./clang-slice.js');

const ROOT = path.resolve(__dirname, '..', '..');
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? path.resolve(process.argv[i + 1]) : def; };
const SRC = arg('--src', path.join(ROOT, 'ai-temp', 'llvm-eh-src'));
const BUNDLE = arg('--bundle', path.join(ROOT, 'ai-temp', 'clang-toolchain', 'yowasp-clang', 'x', 'package', 'gen', 'bundle.js'));
const OUT = arg('--out', path.join(ROOT, 'ai-temp', 'clang-pack'));
const PACK_VERSION = '22.1.6-1';
const ABI = ['abort_message', 'cxa_aux_runtime', 'cxa_default_handlers', 'cxa_demangle', 'cxa_exception', 'cxa_exception_storage', 'cxa_guard',
    'cxa_handlers', 'cxa_personality', 'cxa_vector', 'cxa_virtual', 'fallback_malloc', 'private_typeinfo', 'stdlib_exception', 'stdlib_new_delete',
    'stdlib_stdexcept', 'stdlib_typeinfo'];

const load = (d) => Object.fromEntries(fs.readdirSync(d, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((e) => [e.name, e.isDirectory() ? load(path.join(d, e.name)) : new Uint8Array(fs.readFileSync(path.join(d, e.name)))]));

(async () => {
    const { runClang, runLLVM } = await import(pathToFileURL(BUNDLE).href);
    const run = async (fn, args, files) => {
        const diag = [];
        const sink = (c) => { if (c) diag.push(new TextDecoder().decode(c)); };
        try { return await fn(args, files, { stdout: sink, stderr: sink }); }
        catch (e) { throw new Error(args.join(' ') + '\n' + (diag.join('') || e.message)); }
    };
    const tree = load(SRC);
    // __cpp_exception 這個 wasm 例外標籤要有一個目的檔定義它
    tree['cpp_exception.s'] = '\t.globl\t__cpp_exception\n\t.tagtype\t__cpp_exception i32\n__cpp_exception:\n';
    // 未修補的虛擬檔案系統不認得 ".."：只在記憶體裡改這一行引用
    const demangle = tree.libcxxabi.src.demangle;
    demangle['DemangleConfig.h'] = new TextDecoder().decode(demangle['DemangleConfig.h']).replace('"../abort_message.h"', '"abort_message.h"');

    const T = '--target=wasm32-wasip1';
    const cxx = [T, '-c', '-O2', '-DNDEBUG', '-std=c++23', '-fwasm-exceptions', '-fstrict-aliasing', '-D_LIBCXXABI_BUILDING_LIBRARY',
        '-D_LIBCPP_BUILDING_LIBRARY', '-D_LIBCXXABI_HAS_NO_THREADS', '-Ilibcxxabi/include', '-Ilibcxx/src', '-Ilibunwind/include', '-Ilibcxxabi/src'];
    const objs = {};
    for (const n of ABI) objs[n + '.o'] = (await run(runClang, ['clang++', ...cxx, 'libcxxabi/src/' + n + '.cpp', '-o', n + '.o'], tree))[n + '.o'];
    objs['Unwind-wasm.o'] = (await run(runClang, ['clang', T, '-c', '-O2', '-DNDEBUG', '-fwasm-exceptions', '-D_LIBUNWIND_HIDE_SYMBOLS',
        '-Ilibunwind/include', 'libunwind/src/Unwind-wasm.c', '-o', 'Unwind-wasm.o'], tree))['Unwind-wasm.o'];
    objs['cpp_exception.o'] = (await run(runClang, ['clang', T, '-c', '-mexception-handling', 'cpp_exception.s', '-o', 'cpp_exception.o'], tree))['cpp_exception.o'];
    const lib = Buffer.from((await run(runLLVM, ['llvm-ar', 'rcsD', 'libcxxabi-eh.a', ...Object.keys(objs)], objs))['libcxxabi-eh.a']);

    const dir = path.join(OUT, 'vendor', 'clang-eh', PACK_VERSION);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const { entry, partBufs } = buildEntry({ id: 'libcxxabi-eh.a', raw: lib });
    for (const p of partBufs) fs.writeFileSync(path.join(dir, p.file), p.buf);
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: FORMAT, version: VERSION, items: [entry] }, null, 2) + '\n');
    fs.copyFileSync(path.join(__dirname, 'clang-overlay', 'share', 'doc', 'fa-clang', 'licenses', 'llvm-LICENSE.TXT'), path.join(dir, 'LICENSE.TXT'));
    fs.writeFileSync(path.join(dir, 'NOTICE.txt'), [
        'libcxxabi-eh.a: libc++abi and libunwind from llvm-project, tag llvmorg-22.1.6, built for wasm32-wasip1 with -fwasm-exceptions.',
        'License: Apache License 2.0 with LLVM Exceptions (LICENSE.TXT).',
        'Build script: desktop-app/scripts/clang-eh-build.js (branch desktop-app). One include path in demangle/DemangleConfig.h is rewritten in memory during the build.',
        ''].join('\n'));
    console.log('完成：' + dir);
    console.log('  libcxxabi-eh.a ' + lib.length + ' 位元組，gzip ' + entry.archive.size + ' 位元組，' + Object.keys(objs).length + ' 個目的檔');
})().catch((e) => { console.error(e.message); process.exit(1); });
