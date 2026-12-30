const test=require('node:test'); const assert=require('node:assert');
const {searchLocalPlaces}=require('../src/places');
test('2-char and city queries return places',()=>{assert.ok(searchLocalPlaces('ko').length>0); assert.ok(searchLocalPlaces('Kohat').length>0); assert.ok(searchLocalPlaces('Peshawar').length>0);});
test('partial/fuzzy matching',()=>{assert.ok(searchLocalPlaces('university road').length>0); assert.ok(searchLocalPlaces('versity').length>0);});

test('small streets and mohallas are searchable',()=>{
  const streets=searchLocalPlaces('bannu road');
  assert.ok(streets.length>0 && /bannu/i.test(streets[0].name));
  assert.ok(searchLocalPlaces('fazai colony').length>0);
  assert.ok(searchLocalPlaces('mohalla').length>0 || searchLocalPlaces('colony').length>0);
  assert.ok(searchLocalPlaces('street').length>0 || searchLocalPlaces('road kohat').length>0);
});
