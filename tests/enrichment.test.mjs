import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {taxonomyFrom,validateCategories} from '../enricher/rules.mjs';
const dictionary=taxonomyFrom(await readFile(new URL('../prompts/taxonomy.md',import.meta.url),'utf8'));
const make=thirds=>{const p=thirds.map(t=>dictionary.get(t));return Object.fromEntries(['category_lvl1','category_lvl2','category_lvl3'].map((k,i)=>[k,[...new Set(p.map(v=>v[i]))].join('\n')]));};
test('every current dictionary path validates',()=>{for(const t of dictionary.keys())assert.deepEqual(validateCategories(make([t]),dictionary),make([t]));});
test('two themes preserve deduplicated shared parents',()=>{const v=make(['语法修正','口述冗余清理']);assert.equal(v.category_lvl1.split('\n').length,1);assert.deepEqual(validateCategories(v,dictionary),v);});
test('cross-parent themes and other',()=>{validateCategories(make(['语法修正','应用跳转']),dictionary);validateCategories({category_lvl1:'其他',category_lvl2:'',category_lvl3:''},dictionary);});
test('reject wrong parents, duplicate themes, over two themes and old labels',()=>{
 const v=make(['语法修正']);assert.throws(()=>validateCategories({...v,category_lvl1:'其他'},dictionary));
 assert.throws(()=>validateCategories({...v,category_lvl3:'语法修正\n语法修正'},dictionary));
 assert.throws(()=>validateCategories(make(['语法修正','应用跳转','口述冗余清理']),dictionary));
 assert.throws(()=>validateCategories({...v,category_lvl3:'2.1.1 语气词与废话消除'},dictionary));
});
