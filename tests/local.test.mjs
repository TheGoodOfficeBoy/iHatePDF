import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parsePages} from '../assets/local.js';
import {tools} from '../assets/tools.js';
test('page selection and ordering',()=>{assert.deepEqual(parsePages('3,1-2,2',4),[2,0,1,1]);assert.deepEqual(parsePages('',3),[0,1,2])});
test('reject invalid page selections',()=>{for(const x of ['0','4','2-1','a','1,',''])assert.throws(()=>parsePages(x,3,false))});
test('unique tool IDs and modes',()=>{assert.equal(new Set(tools.map(t=>t.id)).size,tools.length);assert.ok(tools.every(t=>['local','server'].includes(t.mode)));assert.equal(tools.length,48)});
