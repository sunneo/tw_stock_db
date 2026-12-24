; 替換核心範例：線性搜尋與填色（直接操作呼叫端匯入的記憶體，指標是 32 位元位址）。
; 編法：compileIr(text, { kernel: { exports: ['find8','find32','fill8','fill32'], shared: true, max: 65536 } })
; 呼叫前宿主要先用 opt_registry.rangeCheck 檢查整段範圍。迴圈變數用不取位址的 alloca（會提升成區域變數）。

define i32 @find8(ptr %p, i32 %n, i32 %v) {
entry:
  %i = alloca i32
  %b = trunc i32 %v to i8
  store i32 0, ptr %i
  br label %head
head:
  %k = load i32, ptr %i
  %more = icmp ult i32 %k, %n
  br i1 %more, label %body, label %none
body:
  %q = getelementptr i8, ptr %p, i32 %k
  %x = load i8, ptr %q
  %eq = icmp eq i8 %x, %b
  br i1 %eq, label %found, label %next
next:
  %k1 = add i32 %k, 1
  store i32 %k1, ptr %i
  br label %head
found:
  ret i32 %k
none:
  ret i32 -1
}

define i32 @find32(ptr %p, i32 %n, i32 %v) {
entry:
  %i = alloca i32
  store i32 0, ptr %i
  br label %head
head:
  %k = load i32, ptr %i
  %more = icmp ult i32 %k, %n
  br i1 %more, label %body, label %none
body:
  %q = getelementptr i32, ptr %p, i32 %k
  %x = load i32, ptr %q
  %eq = icmp eq i32 %x, %v
  br i1 %eq, label %found, label %next
next:
  %k1 = add i32 %k, 1
  store i32 %k1, ptr %i
  br label %head
found:
  ret i32 %k
none:
  ret i32 -1
}

define void @fill8(ptr %p, i32 %n, i32 %v) {
entry:
  %i = alloca i32
  %b = trunc i32 %v to i8
  store i32 0, ptr %i
  br label %head
head:
  %k = load i32, ptr %i
  %more = icmp ult i32 %k, %n
  br i1 %more, label %body, label %done
body:
  %q = getelementptr i8, ptr %p, i32 %k
  store i8 %b, ptr %q
  %k1 = add i32 %k, 1
  store i32 %k1, ptr %i
  br label %head
done:
  ret void
}

define void @fill32(ptr %p, i32 %n, i32 %v) {
entry:
  %i = alloca i32
  store i32 0, ptr %i
  br label %head
head:
  %k = load i32, ptr %i
  %more = icmp ult i32 %k, %n
  br i1 %more, label %body, label %done
body:
  %q = getelementptr i32, ptr %p, i32 %k
  store i32 %v, ptr %q
  %k1 = add i32 %k, 1
  store i32 %k1, ptr %i
  br label %head
done:
  ret void
}
