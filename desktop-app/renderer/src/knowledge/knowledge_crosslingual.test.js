const assert=require('assert');const C=require('./knowledge_crosslingual.js');
assert.ok(C.needsEnglish('怎麼安裝',[],5));assert.ok(!C.needsEnglish('how to install',[],5));
assert.ok(!C.needsEnglish('怎麼安裝',[1,2,3],5));
const m=C.mergeHits([{source_id:1,line_start:1,quote:'a'}],[{source_id:1,line_start:1,quote:'a'},{source_id:2,line_start:3,quote:'b',found_by:'語意向量'}],5);
assert.strictEqual(m.length,2);assert.ok(m[1].found_by.includes('英文查詢'));
assert.ok(C.ASK_DESC.includes('下載一下模型'));
console.log('knowledge_crosslingual ok');
