const test=require('node:test'); const assert=require('node:assert');
const {searchLocalPlaces}=require('../src/places');
test('2-char and city queries return places',()=>{assert.ok(searchLocalPlaces('ko').length>0); assert.ok(searchLocalPlaces('Kohat').length>0); assert.ok(searchLocalPlaces('Peshawar').length>0);});
test('partial/fuzzy matching',()=>{assert.ok(searchLocalPlaces('university road').length>0); assert.ok(searchLocalPlaces('versity').length>0);});
